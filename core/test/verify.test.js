// 段階3: 部屋のログだけから対局を検証する(参加していない人の立場)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDevice } from '../src/online/device.js';
import { Session, createLocalRelay } from '../src/online/session.js';
import { playOnlineMatch } from '../src/online/table.js';
import { verifyRoomLog } from '../src/online/verify.js';
import { sanitizeRules } from '../src/online/rules.js';
import { createLocalLink } from '../src/game/link.js';
import { attachCpu } from '../src/game/cpu.js';
import { randomBytes, hex } from '../src/crypto.js';

class Stop extends Error {}

test('ログだけで、終わった局を検証し直せる。ログを書き換えると見つかる', { timeout: 300000 }, async () => {
  const room = 'room-' + hex(randomBytes(8));
  const devices = await Promise.all([0, 1, 2, 3].map(() => createDevice()));
  const relay = createLocalRelay(room);
  const session = new Session({ room, post: (by, s) => relay.post(by, s) });
  relay.subscribe((e) => session.receive(e));
  // 部屋の出来事: 入室と開始(画面と同じ形)
  devices.forEach((d, i) => session.sender(d)('join', { name: `P${i}`, voice: null, cpu: false }));
  const rules = sanitizeRules({ length: 'tonpuu' });
  const start = { matchId: 'm-' + hex(randomBytes(6)), players: devices.map((d) => d.pub), rules, firstDealer: 1 };
  session.sender(devices[0])('start', start);
  session.setSeats(start.players);
  const done = [0, 0, 0, 0];
  const runs = devices.map((device, seat) => {
    const link = createLocalLink();
    attachCpu(link.client);
    return playOnlineMatch({
      device, seat, conn: link.host, inbox: session.mailbox(seat), send: session.sender(device), matchId: start.matchId, rules, firstDealer: start.firstDealer,
      onRound: (res, p, { verdict }) => { assert.equal(verdict.ok, true); if (++done[seat] >= 2) throw new Stop(); },
    }).catch((e) => { if (!(e instanceof Stop)) throw e; });
  });
  await Promise.all(runs);
  await session.rx;
  const log = relay.entries.map((e) => JSON.parse(JSON.stringify(e)));

  const rep = await verifyRoomLog(log);
  assert.ok(rep.log);
  assert.equal(rep.rounds.length, 2);
  assert.ok(rep.rounds[0].ok && rep.rounds[1].ok, JSON.stringify(rep.rounds));
  assert.ok(rep.rounds[0].openDuringRound < rep.rounds[0].size);
  // 3局目は始まっていない(テストで止めた)ので「途中」と出る。ただし CPU 同士なので、2局目で飛んで対局が終わることがあり、そのときは全部OK
  // (飛びなしにすると、検証する側は部屋のルールどおり飛びありで確かめるので、食い違う)
  if (rep.problems.length) {
    assert.match(rep.problems.join(), /途中/);
    assert.equal(rep.ok, false);
  } else assert.equal(rep.ok, true);

  // ログの1件(打牌の位置)を書き換える → 署名が合わない
  const bad = log.map((e) => JSON.parse(JSON.stringify(e)));
  const i = bad.findIndex((e) => e.msg.kind === 'act' && e.msg.body.type === 'discard');
  bad[i].msg.body.pos = (bad[i].msg.body.pos + 1) % 136;
  const rep2 = await verifyRoomLog(bad);
  assert.equal(rep2.ok, false);
  assert.match(rep2.problems.join(), /ログ: 署名/);
});
