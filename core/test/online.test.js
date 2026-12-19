// 段階3: 端末の秘密・署名・ログ
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDevice, derive, roundSecret, sign, verify, canon, fingerprint, playerId } from '../src/online/device.js';
import { LogView, LogError, seal } from '../src/online/log.js';
import { memoryStore, loadDevice } from '../src/online/store.js';
import { q } from '../src/crypto.js';

test('端末の秘密: 取り出せず、同じ材料からは同じ値', async () => {
  const d = await createDevice();
  await assert.rejects(globalThis.crypto.subtle.exportKey('raw', d.secret));
  await assert.rejects(globalThis.crypto.subtle.exportKey('pkcs8', d.signKey));
  const a = await derive(d, ['seal', 'm1', 3, 7]), b = await derive(d, ['seal', 'm1', 3, 7]), c = await derive(d, ['seal', 'm1', 3, 8]);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
  const x = await roundSecret(d, 'm1', 0);
  assert.equal(x, await roundSecret(d, 'm1', 0));
  assert.notEqual(x, await roundSecret(d, 'm1', 1));
  assert.ok(x > 0n && x < q);
  // 別の端末なら別の値
  const d2 = await createDevice();
  assert.notEqual(x, await roundSecret(d2, 'm1', 0));
});

test('保存した端末の秘密を読み直せる', async () => {
  const st = memoryStore();
  const d1 = await loadDevice(st), d2 = await loadDevice(st);
  assert.equal(d1.pub, d2.pub);
  assert.equal(await roundSecret(d1, 'm', 1), await roundSecret(d2, 'm', 1));
});

test('署名: 中身を1文字でも変えると通らない', async () => {
  const d = await createDevice(), other = await createDevice();
  const msg = { room: 'r', n: 1, kind: 'discard', body: { pos: 12 } };
  const sig = await sign(d, msg);
  assert.ok(await verify(d.pub, msg, sig));
  assert.ok(await verify(d.pub, { body: { pos: 12 }, kind: 'discard', n: 1, room: 'r' }, sig)); // キーの順は関係ない
  assert.ok(!(await verify(d.pub, { ...msg, body: { pos: 13 } }, sig)));
  assert.ok(!(await verify(other.pub, msg, sig)));
  assert.ok(!(await verify(d.pub, msg, 'AAAA')));
  assert.equal(canon({ b: 1, a: [true, null, 's'] }), '{"a":[true,null,"s"],"b":1}');
  assert.throws(() => canon({ x: 0.5 }));
  assert.match(fingerprint(d.pub), /^[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}$/);
  assert.equal(playerId(d.pub).length, 22);
});

// 中継するだけのサーバーの代わり。各端末の見ているログに、同じ1件を配る
function relay(room) {
  const entries = [];
  return {
    entries,
    post(by, { msg, sig }) { const e = { seq: entries.length, t: 0, by, msg, sig }; entries.push(e); return e; },
    notice(body) { const e = { seq: entries.length, t: 0, by: null, msg: { room, kind: 'notice', body } }; entries.push(e); return e; },
  };
}

test('ログ: 署名・通し番号・要約を確かめて積む', async () => {
  const room = 'room-1';
  const A = await createDevice(), B = await createDevice();
  const va = new LogView(room), vb = new LogView(room), srv = relay(room);
  const deliver = async (e) => { await va.append(e); await vb.append(e); };
  await deliver(srv.post(A.pub, await seal(A, va, 'hello', { name: 'A' })));
  await deliver(srv.post(B.pub, await seal(B, vb, 'hello', { name: 'B' })));
  await deliver(srv.notice({ type: 'presence' }));
  await deliver(srv.post(A.pub, await seal(A, va, 'discard', { pos: 3 })));
  assert.equal(va.length, 4);
  assert.equal(va.head, vb.head);

  // 中身の書き換え
  const bad = await seal(B, vb, 'discard', { pos: 5 });
  const forged = { seq: 4, t: 0, by: B.pub, msg: { ...bad.msg, body: { pos: 6 } }, sig: bad.sig };
  await assert.rejects(new LogView(room).append({ ...forged, seq: 0 }), LogError);
  await assert.rejects(va.append(forged), /署名/);
  // 同じ通信をもう一度載せる(使い回し)
  const ok = { seq: 4, t: 0, by: B.pub, msg: bad.msg, sig: bad.sig };
  await va.append(ok);
  await assert.rejects(va.append({ ...ok, seq: 5 }), /通し番号/);
  // サーバーの知らせに署名を付けてなりすます
  await assert.rejects(vb.append({ seq: 4, t: 0, by: null, msg: { room, kind: 'x' }, sig: 'AA' }), LogError);
});

test('ログ: サーバーが人によって違うログを見せると、次の通信で分かる', async () => {
  const room = 'room-2';
  const A = await createDevice(), B = await createDevice();
  const va = new LogView(room), vb = new LogView(room);
  // 0件目: A には「打牌 3」、B には「打牌 4」を見せる(同じ A の署名は作れないので、A が2通送ったことにはできない。
  // ここではサーバーの知らせを人によって変える)
  await va.append({ seq: 0, t: 0, by: null, msg: { room, kind: 'notice', body: { v: 1 } } });
  await vb.append({ seq: 0, t: 0, by: null, msg: { room, kind: 'notice', body: { v: 2 } } });
  // A が次に送る通信には、A の見たログの要約が入る。B の側で食い違いが分かる
  const m = await seal(A, va, 'pass', {});
  await assert.rejects(vb.append({ seq: 1, t: 0, by: A.pub, ...m }), /食い違う/);
});
