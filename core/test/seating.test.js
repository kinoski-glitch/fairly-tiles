// 段階3: 場決め
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDevice } from '../src/online/device.js';
import { Session, createLocalRelay } from '../src/online/session.js';
import { drawSeats } from '../src/online/seating.js';
import { DeckError } from '../src/online/deck.js';
import { randomBytes, hex } from '../src/crypto.js';

async function draw({ tamper } = {}) {
  const room = 'room-' + hex(randomBytes(8));
  const devices = await Promise.all([0, 1, 2, 3].map(() => createDevice()));
  const relay = createLocalRelay(room);
  const session = new Session({ room, post: (by, s) => relay.post(by, s) });
  relay.subscribe((e) => session.receive(e));
  const players = devices.map((d) => d.pub), matchId = 'm-' + hex(randomBytes(6));
  const runs = devices.map((device, i) => {
    const s0 = session.sender(device);
    const send = tamper ? (kind, body) => s0(kind, tamper(i, kind, body) ?? body) : s0;
    return drawSeats({ device, players, inbox: session.pubMailbox(), send, matchId }).then((r) => ({ ...r, players }));
  });
  return tamper ? runs : Promise.allSettled(runs);
}

test('場決め: 全員が同じ結果になり、4人がちょうど1つずつ風を引く', { timeout: 120000 }, async () => {
  const res = await draw();
  for (const r of res) assert.equal(r.status, 'fulfilled', r.reason?.stack);
  const v = res.map((r) => r.value);
  for (const x of v) { assert.deepEqual(x.seats, v[0].seats); assert.deepEqual(x.winds, v[0].winds); }
  assert.deepEqual([...v[0].winds].sort(), [0, 1, 2, 3]);
  assert.deepEqual([...v[0].seats].sort(), [...v[0].players].sort());
  v[0].winds.forEach((w, i) => assert.equal(v[0].seats[w], v[0].players[i]));
});

test('場決め: 混ぜ方をごまかすと止まる', { timeout: 120000 }, async () => {
  // 3人目が、混ぜた山の証明の一部を書き換える
  const runs = await draw({ tamper: (i, kind, body) => (i === 2 && kind === 'seatshuffle' ? { ...body, s: body.s.slice(0, -4) + (body.s.endsWith('AAAA') ? 'BBBB' : 'AAAA') } : null) });
  // ごまかした本人(3人目)の端末は自分の山を確かめないので待ち続ける。ほかの3人が止まることを確かめる
  const res = await Promise.allSettled([runs[0], runs[1], runs[3]]);
  for (const r of res) assert.ok(r.status === 'rejected' && (r.reason instanceof DeckError || /scalar|base64|形/.test(r.reason.message)), r.reason?.stack);
});
