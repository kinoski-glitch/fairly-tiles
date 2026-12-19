// サーバー(部屋)を手元で動かし、4台の端末が WebSocket の形でつながって打てることを確かめる
import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomCore, memoryRoomStore, newRoomId, ROOM_ID } from '../src/room.js';
import { createDevice, sign } from '../../core/src/online/device.js';
import { Session } from '../../core/src/online/session.js';
import { connectRoom } from '../../core/src/online/socket.js';
import { seal } from '../../core/src/online/log.js';
import { playOnlineMatch } from '../../core/src/online/table.js';
import { createLocalLink } from '../../core/src/game/link.js';
import { attachCpu } from '../../core/src/game/cpu.js';
import { DEFAULT_GAME_RULES } from '../../core/src/game/match.js';

// メモリの中の WebSocket の組(端末の側の口を返す)。サーバーへの通信は文字列で渡す
function fakeServer(core) {
  const sockets = [];
  class FakeSocket {
    constructor() {
      this.readyState = 0; sockets.push(this);
      const conn = { send: (t) => queueMicrotask(() => this.readyState === 1 && this.onmessage?.({ data: t })), close: () => this.close(), state: null };
      this.conn = conn;
      queueMicrotask(() => { this.readyState = 1; core.open(conn); });
    }
    send(text) { if (this.readyState === 1) core.message(this.conn, text); }
    close() { if (this.readyState === 3) return; this.readyState = 3; core.close(this.conn); queueMicrotask(() => this.onclose?.()); }
  }
  return { FakeSocket, sockets };
}

test('部屋の番号は推測できない長さ', () => {
  const a = newRoomId(), b = newRoomId();
  assert.match(a, ROOM_ID);
  assert.notEqual(a, b);
});

test('サーバー: 署名・通し番号・要約の合わない通信は載せない', async () => {
  const room = newRoomId(), store = memoryRoomStore();
  const core = new RoomCore({ room, store });
  const { FakeSocket } = fakeServer(core);
  const dev = await createDevice(), other = await createDevice();
  const got = [];
  const ws = new FakeSocket();
  ws.onmessage = (ev) => got.push(JSON.parse(ev.data));
  await new Promise((r) => setTimeout(r, 10));
  const nonce = got.find((m) => m.t === 'challenge').nonce;
  // 本人確認の前は載せない
  ws.send(JSON.stringify({ t: 'post', by: dev.pub, msg: {}, sig: '' }));
  ws.send(JSON.stringify({ t: 'hello', pub: dev.pub, sig: await sign(dev, { kind: 'hello-auth', room, nonce }), since: 0 }));
  const view = { room, length: 0, head: core.hashes?.[0], nextN: () => 1 };
  await core.init(); view.head = core.hashes[0];
  const good = await seal(dev, view, 'chat', { x: 1 });
  ws.send(JSON.stringify({ t: 'post', by: other.pub, ...good })); // 署名した人と違う
  ws.send(JSON.stringify({ t: 'post', by: dev.pub, ...good }));
  ws.send(JSON.stringify({ t: 'post', by: dev.pub, ...good })); // 同じ通信をもう一度
  await core.queue; await new Promise((r) => setTimeout(r, 10));
  assert.equal(store.rows.length, 1);
  const rejects = got.filter((m) => m.t === 'reject').map((m) => m.reason);
  assert.deepEqual(rejects, ['本人確認の前', '署名が正しくない', '送り手の通し番号が合わない']);
  assert.equal(got.filter((m) => m.t === 'entry').length, 1);
});

test('サーバー: 4台の端末がつながって1局を打ち、途中でつなぎ直しても続けられる', { timeout: 300000 }, async () => {
  const room = newRoomId(), store = memoryRoomStore();
  let core = new RoomCore({ room, store });
  let srv = fakeServer(core);
  const devices = await Promise.all([0, 1, 2, 3].map(() => createDevice()));
  const rules = { ...DEFAULT_GAME_RULES, length: 'tonpuu' };
  const verdicts = [];
  let dropped = false;
  const runs = devices.map((device, seat) => {
    let conn;
    const session = new Session({ room, post: (by, s) => conn.post(by, s), onError: (e) => { throw e; } });
    session.setSeats(devices.map((d) => d.pub));
    // 席ごとに別の端末として、自分の WebSocket でつなぐ(サーバーが入れ替わってもつなぎ直せるよう、毎回いまのサーバーを使う)
    const Impl = function (url) { return new srv.FakeSocket(url); };
    conn = connectRoom({ url: 'ws://test', session, device, WebSocketImpl: Impl, retryMs: [5] });
    const link = createLocalLink();
    attachCpu(link.client);
    return playOnlineMatch({
      device, seat, conn: link.host, inbox: session.mailbox(seat), send: session.sender(device), matchId: 'm', rules, firstDealer: 0,
      onRound: (res, p, { verdict }) => { verdicts.push(verdict); throw new Error('STOP'); },
    }).finally(() => conn.close());
  });
  // 途中で、サーバーが休止から戻った(保存したログから作り直した)ことにして、全員の接続を切る
  const timer = setInterval(() => {
    if (dropped || store.rows.length < 60) return; // 配牌のあと、局の途中(局が早く終わっても間に合うように)
    dropped = true;
    const old = srv.sockets;
    core = new RoomCore({ room, store });
    srv = fakeServer(core);
    for (const s of old) s.close();
  }, 5);
  const settled = await Promise.allSettled(runs);
  clearInterval(timer);
  assert.ok(dropped);
  for (const s of settled) assert.equal(s.reason?.message, 'STOP', s.reason?.stack);
  assert.equal(verdicts.length, 4);
  for (const v of verdicts) assert.equal(v.ok, true, v.reason);
});
