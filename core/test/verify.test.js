// 段階3: 部屋のログだけから対局を検証する(参加していない人の立場)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDevice } from '../src/online/device.js';
import { Session, createLocalRelay } from '../src/online/session.js';
import { playOnlineMatch } from '../src/online/table.js';
import { verifyRoomLog } from '../src/online/verify.js';
import { viewsAt, wallAt, eventAt } from '../src/online/replay.js';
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

  const rep = await verifyRoomLog(log, { replay: true });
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

  // 牌譜(段階7): 検証OKの局に、席ごとの出来事と、出来事ごとの山の位置が付く
  assert.deepEqual(rep.matches[0].players.map((p) => p.name).sort(), ['P0', 'P1', 'P2', 'P3']);
  for (const row of rep.rounds) checkReplay(row.replay);

  // ログの1件(打牌の位置)を書き換える → 署名が合わない
  const bad = log.map((e) => JSON.parse(JSON.stringify(e)));
  const i = bad.findIndex((e) => e.msg.kind === 'act' && e.msg.body.type === 'discard');
  bad[i].msg.body.pos = (bad[i].msg.body.pos + 1) % 136;
  const rep2 = await verifyRoomLog(bad);
  assert.equal(rep2.ok, false);
  assert.match(rep2.problems.join(), /ログ: 署名/);
});

// 牌譜の形を確かめる。出来事はどの席でも同じ順に並び、ツモの牌は山のその位置の牌で、本人にしか見えない
function checkReplay(rp) {
  assert.ok(rp, '検証OKの局には牌譜が付く');
  assert.equal(rp.v, 1);
  assert.equal(rp.events.length, rp.n);
  const len = rp.walls.length, size = rp.order.length;
  for (const ev of rp.events) {
    assert.equal(ev.length, len);
    ev.forEach((e, i) => assert.equal(e.type, rp.events[0][i].type));
  }
  rp.events.forEach((ev, s) => { assert.equal(ev[0].type, 'roundStart'); assert.equal(ev[0].seat, s); });
  assert.match(rp.events[0][len - 1].type, /^(agari|ryuukyoku)$/);
  // 配牌は山の先頭から(花牌なしの四人打ち)
  const dealt = rp.events.flatMap((ev) => ev[0].hand).sort((x, y) => x - y);
  assert.deepEqual(dealt, rp.order.slice(0, 13 * rp.n).sort((x, y) => x - y));
  assert.deepEqual(rp.events[0][0].doraIndicators, [rp.order[size - 10]]);
  let draws = 0;
  rp.events[0].forEach((e, i) => {
    if (e.type !== 'draw') return;
    draws++;
    const w = rp.walls[i];
    const at = e.rinshan ? size - 11 - (w.replaced - 1) : w.next - 1;
    assert.equal(rp.events[e.seat][i].tile, rp.order[at]);
    rp.events.forEach((ev, s) => { if (s !== e.seat) assert.equal(ev[i].tile, null); });
  });
  assert.ok(draws > 0);
  // k 手目の卓の様子と山: 手牌の枚数が全員の見え方でそろい、残りの枚数が山と合う
  for (let k = 0; k < len; k++) {
    const views = viewsAt(rp, k), wall = wallAt(rp, k);
    views.forEach((v, s) => {
      assert.equal(v.hand.length + (v.drawn === null ? 0 : 1), views[0].handCounts[s]);
      assert.deepEqual(v.handCounts, views[0].handCounts);
    });
    assert.equal(wall.live.length, views[0].wallRemaining);
    assert.equal(wall.rinshan.length, 4);
    assert.equal(wall.dora.slice(0, wall.shown).length, views[0].doraIndicators.length);
    assert.deepEqual(wall.dora.slice(0, wall.shown), views[0].doraIndicators);
    const ev = eventAt(rp, k);
    if (ev.type === 'draw') assert.notEqual(ev.tile, null);
  }
  // 山の牌は、ツモる山・嶺上牌・ドラ・裏ドラと、すでに出た牌で全部
  const w0 = wallAt(rp, 0);
  assert.equal(w0.live.length + 13 * rp.n + w0.rinshan.length + 10, size);
}
