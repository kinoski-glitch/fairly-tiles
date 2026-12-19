// 段階4: 三人打ち(108枚・チーなし・北抜き・ツモ損・35000点持ち40000点返し)
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTileSpecs, kindOf, isFive, isRed, doraOf, SANMA_TILES, NORTH, parseKinds } from '../src/rules/tiles.js';
import { scoreHand } from '../src/rules/score.js';
import { LocalWall, shuffledWall } from '../src/game/wall.js';
import { Round } from '../src/game/round.js';
import { playMatch, DEFAULT_GAME_RULES, SANMA_RULES, finalResults, ranking, nextRound } from '../src/game/match.js';
import { createLocalLink } from '../src/game/link.js';
import { attachCpu } from '../src/game/cpu.js';

const RULES = { ...DEFAULT_GAME_RULES, ...SANMA_RULES };
// 鳴きも聴牌もしにくい13枚(1・9萬、2・5・8筒、3・6・9索、東南西白發)
const FILL = '19m258p369s12356z';

// 三人打ちの山を組む(配牌3人分・ツモ順・ドラ表示牌・補充牌)。指定のない所は残りの牌で埋める
function setupWall({ dealer = 0, hands = [], draws = [], dora = '3z', rinshan = [] }) {
  const N = 108;
  const pool = new Set(SANMA_TILES);
  const take = (str) => parseTileSpecs(str).map(({ kind, red }) => {
    const copies = red ? [0] : isFive(kind) ? [1, 2, 3, 0] : [0, 1, 2, 3];
    for (const c of copies) if (pool.has(kind * 4 + c)) { pool.delete(kind * 4 + c); return kind * 4 + c; }
    throw new Error('牌が足りない: ' + str);
  });
  const order = new Array(N).fill(null);
  const hs = [0, 1, 2].map((s) => take(hands[s] ?? FILL));
  let at = 0;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (const id of hs[(dealer + j) % 3].slice(i * 4, i * 4 + 4)) order[at++] = id;
  for (let j = 0; j < 3; j++) order[at++] = hs[(dealer + j) % 3][12];
  for (const d of draws) order[at++] = take(d)[0];
  order[N - 10] = take(dora)[0];
  rinshan.forEach((r, k) => { order[N - 11 - k] = take(r)[0]; });
  const rest = [...pool].sort((a, b) => b - a);
  for (let i = 0; i < N; i++) if (order[i] === null) order[i] = rest.shift();
  return new LocalWall(order);
}

function scripted(client, script = {}) {
  const log = [];
  client.onMessage((m) => {
    log.push(m.t === 'event' ? m.ev : m);
    if (m.t !== 'ask') return;
    let a = script[m.type]?.(m, log);
    if (!a) a = m.type === 'turn' ? { type: 'discard', tile: m.choices.discard.includes(m.drawn) ? m.drawn : m.choices.discard.at(-1) } : { type: 'pass' };
    client.send({ t: 'answer', id: m.id, action: a });
  });
  return log;
}

let current = null;
const round0 = () => current;
async function runRound(wallSpec, scripts = [], { rules = RULES } = {}) {
  const links = [0, 1, 2].map(() => createLocalLink());
  const logs = links.map((l, s) => scripted(l.client, scripts[s]));
  const round = current = new Round({ conns: links.map((l) => l.host), wall: setupWall(wallSpec), dealer: 0, roundWind: 0, roundNumber: 0, scores: [35000, 35000, 35000], rules });
  const res = await round.run();
  return { res, logs, round };
}

test('三人打ち: 山は108枚で萬子の2〜8がなく、赤ドラは5筒と5索の1枚ずつ', () => {
  assert.equal(SANMA_TILES.length, 108);
  for (let i = 0; i < 20; i++) {
    const w = shuffledWall(RULES);
    assert.equal(w.size, 108);
    assert.deepEqual([...w.tiles].sort((a, b) => a - b), [...SANMA_TILES]);
  }
  assert.ok(SANMA_TILES.every((id) => kindOf(id) === 0 || kindOf(id) === 8 || kindOf(id) >= 9));
  assert.deepEqual(SANMA_TILES.filter(isRed).map(kindOf), [13, 22]); // 5筒・5索
  // ドラ表示牌が1萬なら9萬、9萬なら1萬。ほかは4人打ちと同じ
  assert.equal(doraOf(0, true), 8);
  assert.equal(doraOf(8, true), 0);
  assert.equal(doraOf(0), 1);
  assert.equal(doraOf(17, true), 9);
});

test('三人打ち: ツモ損(子のツモは親と子だけが払う)、抜いた北はドラ。表示牌が西なら抜いた北にもドラが乗る', () => {
  const hand = (s) => { const { kinds } = parseKinds(s); return { concealed: kinds.slice(0, -1), winTile: kinds.at(-1) }; };
  // 子のツモ: 4人打ちは 親 + 子×2、三人打ちは 親 + 子(北家の分はない)
  const base = { ...hand('234p345p456s678s55p'), melds: [], tsumo: true, seatWind: 1, roundWind: 0, riichi: 1, dora: [], ura: [] };
  const four = scoreHand(base, RULES), three = scoreHand({ ...base, players: 3 }, RULES);
  assert.deepEqual(three.payments, four.payments);
  assert.equal(four.total, four.payments.dealer + 2 * four.payments.child);
  assert.equal(three.total, three.payments.dealer + three.payments.child);
  // 親のツモ: 子2人が払う
  const d3 = scoreHand({ ...base, seatWind: 0, players: 3 }, RULES);
  assert.equal(d3.total, 2 * d3.payments.child);
  // 抜いた北2枚: 抜きドラ2。表示牌が西なら、さらにドラ2
  const r1 = scoreHand({ ...base, players: 3, kita: 2 }, RULES);
  assert.equal(r1.dora.nuki, 2); assert.equal(r1.dora.dora, 0);
  const r2 = scoreHand({ ...base, players: 3, kita: 2, dora: parseKinds('西').kinds }, RULES);
  assert.equal(r2.dora.nuki, 2); assert.equal(r2.dora.dora, 2);
});

test('三人打ち: 北を抜くと嶺上牌で補充し、ツモれる山が1枚減る。抜いた北はドラとして数える', async () => {
  let asked = false;
  let remainingBefore = null, remainingAfter = null;
  const { res, logs, round } = await runRound({ hands: ['123p456p789s1145z', FILL, FILL], draws: ['7z'], rinshan: ['6z'] }, [{
    turn: (m) => {
      if (m.choices.kita.length && !asked) { asked = true; remainingBefore = round0().wall.remaining; return { type: 'kita' }; }
      if (asked && remainingAfter === null) { remainingAfter = round0().wall.remaining; assert.equal(kindOf(m.drawn), 32); } // 補充は嶺上牌(發)
      return null;
    },
  }]);
  assert.ok(asked, '北抜きを選べなかった');
  const ev = logs[1].find((x) => x.type === 'kita');
  assert.equal(ev.seat, 0); assert.equal(kindOf(ev.tile), NORTH);
  assert.equal(round.players[0].kita.length, 1);
  assert.equal(remainingAfter, remainingBefore - 1);
  assert.ok(res);
});

test('三人打ち: 抜いた北でロンできる(搶槓は付かない)。チーはできない', async () => {
  // 席1は七対子の北単騎。親(席0)が北を抜く
  const { res } = await runRound({ hands: ['19m258p369s1235z4z', '1133557799p22s4z', FILL], draws: ['7z'], rinshan: ['6z'] }, [
    { turn: (m) => (m.choices.kita.length ? { type: 'kita' } : null) },
    { chankan: (m) => (m.choices.ron ? { type: 'ron' } : null) },
  ]);
  assert.equal(res.type, 'agari');
  assert.equal(res.wins[0].seat, 1); assert.equal(res.wins[0].from, 0);
  assert.equal(kindOf(res.wins[0].tile), NORTH);
  assert.ok(!res.wins[0].result.yaku.some((y) => y.name === '搶槓'));
  assert.ok(res.wins[0].result.yaku.some((y) => y.name === '七対子'));
  assert.equal(res.deltas.reduce((a, b) => a + b, 0), 0);
  // チー: 親の下家(席1)が 23p を持っていて、親が 4p を切っても、チーは出ない(ポンは出る)
  const seen = [];
  await runRound({ hands: [FILL, '23p44p19m369s1235z', FILL], draws: ['4p'] }, [{}, { call: (m) => { seen.push(m.choices); return null; } }]);
  assert.equal(seen[0].chi.length, 0);
  assert.equal(seen[0].pon.length, 1);
});

test('三人打ち: 子のツモは、親と子だけが払う(本場は払う人ごとに100点)', async () => {
  const links = [0, 1, 2].map(() => createLocalLink());
  scripted(links[0].client); scripted(links[2].client);
  scripted(links[1].client, { turn: (m) => (m.choices.tsumo ? { type: 'tsumo' } : null) });
  // 席1は 234p345p456s678s5p の5p単騎(門前ツモ・断么九)。ほかは5筒を持たない
  const F2 = '19m248p369s12356z';
  const wall = setupWall({ hands: [F2, '234p345p456s678s5p', F2], draws: ['7z', '5p'] });
  const round = new Round({ conns: links.map((l) => l.host), wall, dealer: 0, roundWind: 0, roundNumber: 0, honba: 2, scores: [35000, 35000, 35000], rules: RULES });
  const res = await round.run();
  assert.equal(res.type, 'agari');
  const w = res.wins[0].result;
  const dealerPays = Math.ceil(w.base * 2 / 100) * 100 + 200, childPays = Math.ceil(w.base / 100) * 100 + 200;
  assert.deepEqual(res.deltas, [-dealerPays, dealerPays + childPays, -childPays]);
});

test('三人打ち: 流局のノーテン罰符は3000点(1人聴牌なら1500点ずつもらう)', async () => {
  // 席2だけ聴牌(7索の単騎)。ほかの2人はずっとツモ切りでノーテン
  const { res } = await runRound({ hands: [FILL, FILL, '444p777p111s444s7s'] }, [], { rules: { ...RULES, nagashiMangan: false } });
  assert.equal(res.type, 'ryuukyoku');
  assert.equal(res.reason, '荒牌平局');
  assert.deepEqual(res.tenpai, [false, false, true]);
  assert.deepEqual(res.deltas, [-1500, -1500, 3000]);
});

test('三人打ち: 3人で半荘を最後まで打てる(各場3局・点数の合計が保たれる・成績の合計0)', { timeout: 300000 }, async () => {
  for (let g = 0; g < 5; g++) {
    const links = [0, 1, 2].map(() => createLocalLink());
    for (const l of links) attachCpu(l.client);
    const seen = [];
    const res = await playMatch({
      conns: links.map((l) => l.host), rules: RULES,
      onRound: (r, at) => {
        seen.push(at);
        assert.equal(r.scores.length, 3);
        assert.equal(r.scores.reduce((a, b) => a + b, 0) + 1000 * r.kyotaku, 105000);
      },
    });
    assert.ok(seen.every((at) => at.roundNumber <= 2));
    assert.equal(res.results.length, 3);
    assert.equal(Math.round(res.results.reduce((a, r) => a + r.score * 10, 0)), 0);
  }
});

test('三人打ち: ウマは1位+15・3位−15、オカ15000点はトップ', () => {
  const scores = [50000, 40000, 15000];
  const order = ranking(scores, 0);
  const res = finalResults(scores, order, RULES);
  assert.deepEqual(res.map((r) => r.score), [10 + 15 + 15, 0, -25 - 15]);
  // 各場3局: 東3局の次は南1局
  assert.deepEqual(nextRound({ roundWind: 0, roundNumber: 2, honba: 0 }, { type: 'agari', dealerKeeps: false }, [35000, 35000, 35000], 0, RULES),
    { end: false, roundWind: 1, roundNumber: 0, honba: 0 });
});
