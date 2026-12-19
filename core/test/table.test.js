// 段階3: 各端末で動かす進行役。4人(CPU)を1台の中でつなぎ、暗号の山で打って、局後の検証を確かめる
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDevice } from '../src/online/device.js';
import { Session, createLocalRelay } from '../src/online/session.js';
import { playOnlineMatch, ProtocolError } from '../src/online/table.js';
import { createLocalLink } from '../src/game/link.js';
import { attachCpu } from '../src/game/cpu.js';
import { DEFAULT_GAME_RULES } from '../src/game/match.js';
import { randomBytes, hex } from '../src/crypto.js';

class Stop extends Error {}

// 4人を1台の中でつなぐ。tamper(seat, kind, body) で、ある席の送る中身を書き換えられる(ズルの試験)
async function play({ rules = { ...DEFAULT_GAME_RULES, length: 'tonpuu' }, rounds = Infinity, tamper = null, firstDealer = 0 } = {}) {
  const room = 'room-' + hex(randomBytes(8)), matchId = 'match-' + hex(randomBytes(8));
  const devices = await Promise.all([0, 1, 2, 3].map(() => createDevice()));
  const relay = createLocalRelay(room);
  const logErrors = [];
  const session = new Session({ room, post: (by, s) => relay.post(by, s), onError: (e) => logErrors.push(e) });
  session.setSeats(devices.map((d) => d.pub));
  relay.subscribe((e) => session.receive(e));
  const verdicts = [[], [], [], []];
  const runs = devices.map((device, seat) => {
    const link = createLocalLink();
    attachCpu(link.client);
    const send0 = session.sender(device);
    const send = tamper ? (kind, body) => send0(kind, tamper(seat, kind, body) ?? body) : send0;
    return playOnlineMatch({
      device, seat, conn: link.host, inbox: session.mailbox(seat), send, matchId, rules, firstDealer,
      onRound: (res, params, { verdict }) => { verdicts[seat].push(verdict); if (verdicts[seat].length >= rounds) throw new Stop(); },
    });
  });
  const settled = await Promise.allSettled(runs);
  return { settled, verdicts, logErrors, relay };
}

test('オンライン: 4人が各自の端末で東風戦を打ち、全局の検証が通る', { timeout: 600000 }, async () => {
  const { settled, verdicts, logErrors, relay } = await play();
  assert.deepEqual(logErrors, []);
  for (const s of settled) assert.equal(s.status, 'fulfilled', s.reason?.stack);
  const finals = settled.map((s) => s.value);
  // 4人の卓が同じ結果になる
  for (const f of finals) {
    assert.deepEqual(f.scores, finals[0].scores);
    assert.deepEqual(f.ranking, finals[0].ranking);
    assert.equal(f.rounds, finals[0].rounds);
  }
  assert.equal(finals[0].scores.reduce((a, b) => a + b, 0), 100000);
  for (const v of verdicts) {
    assert.ok(v.length >= 1); // 東風戦でも、誰かが0点を下回れば4局より前に終わる
    for (const x of v) assert.equal(x.ok, true, x.reason);
  }
  // サーバーの記録には、牌の番号が平文で出てこない(局後の秘密の公開までは、位置と暗号だけ)
  const kinds = new Set(relay.entries.map((e) => e.msg.kind));
  for (const k of ['key', 'shuffle', 'shares', 'act', 'seal', 'unseal', 'secret']) assert.ok(kinds.has(k), k);
  for (const e of relay.entries) assert.equal(e.msg.body.tile, undefined);
});

test('オンライン: 聴牌していないリーチは局後の検証で見つかる', { timeout: 300000 }, async () => {
  let done = false;
  // 席1が、最初の打牌に勝手にリーチを付ける(画面の選べる操作を通さず、通信を書き換える)
  const tamper = (seat, kind, body) => {
    if (seat !== 1 || done || kind !== 'act' || body.type !== 'discard') return null;
    done = true;
    return { ...body, riichi: true };
  };
  const { verdicts } = await play({ rounds: 1, tamper });
  for (const v of verdicts) {
    assert.equal(v[0].ok, false);
    assert.equal(v[0].seat, 1, v[0].reason);
  }
});

test('オンライン: 手にない牌を切る・封と違う答えは、その場で止まる', { timeout: 300000 }, async () => {
  let done = false;
  const notInHand = (seat, kind, body) => {
    if (seat !== 2 || done || kind !== 'act' || body.type !== 'discard') return null;
    done = true;
    return { ...body, pos: body.pos === 0 ? 1 : 0 }; // 席2の手にない位置(山の先頭は親の配牌)
  };
  const a = await play({ rounds: 1, tamper: notInHand });
  for (const s of a.settled) {
    assert.equal(s.status, 'rejected');
    assert.ok(s.reason instanceof ProtocolError, s.reason?.stack);
    assert.equal(s.reason.seat, 2);
  }

  let sealed = false;
  const badSeal = (seat, kind, body) => {
    if (seat !== 3 || sealed || kind !== 'seal') return null;
    sealed = true;
    return { ...body, h: body.h.slice(0, -2) + (body.h.endsWith('AA') ? 'BB' : 'AA') };
  };
  const b = await play({ rounds: 1, tamper: badSeal });
  for (const s of b.settled) {
    assert.equal(s.status, 'rejected');
    assert.ok(s.reason instanceof ProtocolError, s.reason?.stack);
    assert.equal(s.reason.seat, 3);
  }
});

test('オンライン: 花牌8枚入りでも、花牌の公開と補充が全員でそろい、検証が通る', { timeout: 300000 }, async () => {
  // 2局打って止める。1局目で誰かが0点を下回って終局しないよう、飛びなし
  const { verdicts, settled } = await play({ rules: { ...DEFAULT_GAME_RULES, length: 'tonpuu', flowers: 8, bust: false }, rounds: 2 });
  for (const s of settled) assert.ok(s.reason instanceof Stop, s.reason?.stack);
  for (const v of verdicts) for (const x of v) assert.equal(x.ok, true, x.reason);
});

test('オンライン: 局の途中で1人がリロードしても、ログを読み直して続きから打てる', { timeout: 300000 }, async () => {
  const room = 'room-' + hex(randomBytes(8)), matchId = 'match-' + hex(randomBytes(8));
  const devices = await Promise.all([0, 1, 2, 3].map(() => createDevice()));
  const relay = createLocalRelay(room);
  const rules = { ...DEFAULT_GAME_RULES, length: 'tonpuu', bust: false }; // 2局目まで打つので、飛びなし
  const verdicts = [[], [], [], []];
  const start = (seat, session) => {
    const link = createLocalLink();
    attachCpu(link.client);
    return playOnlineMatch({
      device: devices[seat], seat, conn: link.host, inbox: session.mailbox(seat), send: session.sender(devices[seat]), matchId, rules, firstDealer: 0,
      onRound: (res, params, { verdict }) => { verdicts[seat].push(verdict); if (verdicts[seat].length >= 2) throw new Stop(); },
    });
  };
  // 席0〜2は同じ端末、席3は別の端末
  const shared = new Session({ room, post: (by, s) => relay.post(by, s) });
  shared.setSeats(devices.map((d) => d.pub));
  relay.subscribe((e) => shared.receive(e));
  let s3 = new Session({ room, post: (by, s) => relay.post(by, s) });
  s3.setSeats(devices.map((d) => d.pub));
  let off = relay.subscribe((e) => s3.receive(e));
  const runs = [0, 1, 2].map((s) => start(s, shared));
  start(3, s3); // この端末は途中で止まる(リロード)
  // 1局目の途中で席3の端末を落とし、新しい端末として読み直して続ける
  await new Promise((resolve) => { const t = setInterval(() => { if (relay.entries.length > 150) { clearInterval(t); resolve(); } }, 5); });
  off();
  s3.post = () => {}; // 落ちた端末からは、もう何も届かない
  const s3b = new Session({ room, post: (by, s) => relay.post(by, s) });
  s3b.setSeats(devices.map((d) => d.pub));
  relay.subscribe((e) => s3b.receive(e)); // これまでのログを最初から受け取る
  await s3b.rx;
  runs.push(start(3, s3b));
  const settled = await Promise.allSettled(runs);
  for (const s of settled) assert.ok(s.reason instanceof Stop, s.reason?.stack);
  for (const v of verdicts) for (const x of v) assert.equal(x.ok, true, x.reason);
  assert.equal(verdicts[0].length, 2);
});
