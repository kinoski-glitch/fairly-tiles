// 対局の進行のテスト。牌山を組んで特定の場面を再現するものと、CPU 4人で半荘を最後まで打つもの。
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTileSpecs, kindOf, isFive } from '../src/rules/tiles.js';
import { LocalWall, DEAD_WALL } from '../src/game/wall.js';
import { Round } from '../src/game/round.js';
import { playMatch, DEFAULT_GAME_RULES, ranking } from '../src/game/match.js';
import { createLocalLink } from '../src/game/link.js';
import { attachCpu } from '../src/game/cpu.js';

// 鳴きも聴牌もしにくい13枚(1・4・7萬、2・5・8筒、3・6・9索、東南西北)
const FILL = '147m258p369s1234z';

// 配牌(4人分)・ツモ順・ドラ表示牌・裏ドラ表示牌・補充牌を指定して山を組む。指定のない所は残りの牌で埋める
// flowers: 花牌の枚数(山は 136 + flowers 枚)
function setupWall({ dealer = 0, hands = [], draws = [], dora = '3z', ura = null, rinshan = [], flowers = 0 }) {
  const N = 136 + flowers;
  const pool = new Set(Array.from({ length: N }, (_, i) => i));
  const take = (str) => parseTileSpecs(str).map(({ kind, red }) => {
    if (kind >= 34) { const id = 136 + kind - 34; if (!pool.delete(id)) throw new Error('牌が足りない: ' + str); return id; }
    const copies = red ? [0] : isFive(kind) ? [1, 2, 3, 0] : [0, 1, 2, 3];
    for (const c of copies) if (pool.has(kind * 4 + c)) { pool.delete(kind * 4 + c); return kind * 4 + c; }
    throw new Error('牌が足りない: ' + str);
  });
  const order = new Array(N).fill(null);
  const hs = [0, 1, 2, 3].map((s) => take(hands[s] ?? FILL));
  let at = 0;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 4; j++) for (const id of hs[(dealer + j) % 4].slice(i * 4, i * 4 + 4)) order[at++] = id;
  for (let j = 0; j < 4; j++) order[at++] = hs[(dealer + j) % 4][12];
  for (const d of draws) order[at++] = take(d)[0];
  order[N - 10] = take(dora)[0]; // ドラ表示牌
  if (ura) order[N - 5] = take(ura)[0]; // 裏ドラ表示牌
  rinshan.forEach((r, k) => { order[N - 11 - k] = take(r)[0]; }); // 補充牌(取る順)
  const rest = [...pool].sort((a, b) => b - a); // 字牌から順に埋める
  for (let i = 0; i < N; i++) if (order[i] === null) order[i] = rest.shift();
  return new LocalWall(order);
}

// 台本どおりに答えるプレイヤー。台本にない問いは、ツモ切り・見送り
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

async function runRound(wallSpec, scripts = [], { honba = 0, kyotaku = 0, rules = DEFAULT_GAME_RULES, roundWind = 0 } = {}) {
  rules = { ...rules, flowers: wallSpec.flowers ?? 0 };
  const links = [0, 1, 2, 3].map(() => createLocalLink());
  const logs = links.map((l, s) => scripted(l.client, scripts[s]));
  const round = new Round({
    conns: links.map((l) => l.host), wall: setupWall(wallSpec), dealer: 0, roundWind, roundNumber: 0,
    honba, kyotaku, scores: [25000, 25000, 25000, 25000], rules,
  });
  const res = await round.run();
  return { res, logs, round };
}
const names = (win) => win.result.yaku.map((y) => y.name);
const tsumoIfCan = (m) => (m.choices.tsumo ? { type: 'tsumo' } : null);
const ronIfCan = (m) => (m.choices.ron ? { type: 'ron' } : null);
const discardKind = (m, list) => {
  for (const s of list) { const id = m.choices.discard.find((x) => kindOf(x) === parseTileSpecs(s)[0].kind); if (id !== undefined) return { type: 'discard', tile: id }; }
  return null;
};

test('通信路は JSON を経由し、問いと答えを番号で結ぶ', async () => {
  const { host, client } = createLocalLink();
  host.notify({ type: 'hello', set: new Set([1]) }); // JSON にできないものは空になる
  const got = [];
  client.onMessage((m) => { got.push(m); if (m.t === 'ask') client.send({ t: 'answer', id: m.id, action: { n: m.n * 2 } }); });
  const a = await host.ask({ type: 'q', n: 21 });
  assert.deepEqual(a, { n: 42 });
  assert.deepEqual(got[0], { t: 'event', ev: { type: 'hello', set: {} } });
});

test('天和: 親が配牌とツモで和了', async () => {
  const { res } = await runRound({ hands: ['123m456p789s5566z'], draws: ['6z'] }, [{ turn: tsumoIfCan }]);
  assert.equal(res.type, 'agari');
  assert.deepEqual(names(res.wins[0]), ['天和']);
  assert.deepEqual(res.deltas, [48000, -16000, -16000, -16000]);
  assert.equal(res.dealerKeeps, true);
});

test('ロン: 平和 1000点。見逃すと同巡フリテン、自分の打牌で解ける', async () => {
  const hand = '23m678m789p234s77s'; // 1萬・4萬待ち
  // 1巡目: 西家が1萬を切る → 南家は見逃す。北家が4萬を切る → 同巡フリテンでロンできない
  // 2巡目: 南家が打牌して解けたあと、西家の1萬はロンできる
  const draws = ['5z', '6z', '1m', '4m', '6z', '7z', '1m'];
  let passed = 0;
  const { res, logs } = await runRound({ hands: [null, hand, '258m147p369s1234z'], draws, dora: '1z' }, [{}, {
    call: (m) => { if (!m.choices.ron) return null; passed++; return passed <= 1 ? { type: 'pass' } : { type: 'ron' }; },
  }]);
  const calls = logs[1].filter((m) => m.t === 'ask' && m.type === 'call' && kindOf(m.tile) <= 3).map((m) => m.choices.ron);
  assert.deepEqual(calls, [true, false, true]); // 1萬(見逃し)・4萬(フリテン)・1萬(ロン)
  assert.equal(res.type, 'agari');
  assert.deepEqual(names(res.wins[0]), ['平和']);
  assert.deepEqual(res.deltas, [0, 1000, -1000, 0]);
});

test('ダブロン: 本場と供託は放銃者の下家側の人が受け取る', async () => {
  const { res } = await runRound({ hands: [null, '23m678m789p234s77s', '56m123p456s789s99m'], draws: ['4m'], dora: '1z' },
    [{}, { call: ronIfCan }, { call: ronIfCan }], { honba: 1, kyotaku: 1 });
  assert.equal(res.wins.length, 2);
  assert.deepEqual(res.wins.map((w) => w.seat), [1, 2]);
  assert.deepEqual(res.deltas, [-2300, 2300, 1000, 0]);
  assert.equal(res.kyotaku, 0);
});

test('ダブル立直と流局の聴牌料', async () => {
  const { res, logs } = await runRound({ hands: [null, '23m678m789p234s77s'] }, [{}, {
    turn: (m, log) => (m.choices.riichi.includes(m.drawn) && !log.some((e) => e.type === 'riichi') ? { type: 'discard', tile: m.drawn, riichi: true } : null),
  }]);
  assert.ok(logs[1].some((e) => e.type === 'riichi' && e.seat === 1));
  assert.equal(res.type, 'ryuukyoku'); assert.equal(res.reason, '荒牌平局');
  assert.deepEqual(res.tenpai, [false, true, false, false]);
  assert.deepEqual(res.deltas, [-1000, 3000, -1000, -1000]);
  assert.deepEqual(res.scores, [24000, 27000, 24000, 24000]); // リーチ棒1000点は供託に残る
  assert.equal(res.kyotaku, 1);
  assert.equal(res.dealerKeeps, false);
});

test('槍槓: 加槓した牌でロン', async () => {
  const s1 = '77s19p19s567z24s38p';
  const s2 = '68s123m456p789m11z'; // 7索の嵌張待ち。役は槍槓だけ
  const { res } = await runRound({ hands: [null, s1, s2], draws: ['7s', '5z', '5z', '6z', '7s'], dora: '2z' }, [{},
    { call: (m) => (m.choices.pon.length ? { type: 'pon', tiles: m.choices.pon[0] } : null), turn: (m) => (m.choices.kakan.length ? { type: 'kakan', kind: m.choices.kakan[0] } : discardKind(m, ['1p', '9p'])) },
    { chankan: ronIfCan }]);
  assert.equal(res.type, 'agari');
  assert.deepEqual(names(res.wins[0]), ['槍槓']);
  assert.deepEqual(res.deltas, [0, -1300, 1300, 0]);
});

test('包: 大三元の3つ目を鳴かせた人が全額払う', async () => {
  const s1 = '55z66z77z456m9p2s8s4p';
  const draws = ['5z', '9m', '9m', '6z', '9m', '9m', '7z', '8m', '8m', '8m', '9p'];
  const { res } = await runRound({ hands: [null, s1], draws, dora: '9s' }, [{},
    { call: (m) => (m.choices.pon.length ? { type: 'pon', tiles: m.choices.pon[0] } : null), turn: (m) => tsumoIfCan(m) ?? discardKind(m, ['2s', '8s', '4p']) }]);
  assert.equal(res.type, 'agari');
  assert.deepEqual(names(res.wins[0]), ['大三元']);
  assert.equal(res.wins[0].pao, 0);
  assert.deepEqual(res.deltas, [-32000, 32000, 0, 0]);
});

test('CPU 4人で半荘を最後まで打つ(点数の合計は常に10万点)', async () => {
  const kinds = {};
  for (let g = 0; g < 4; g++) {
    const links = [0, 1, 2, 3].map(() => createLocalLink());
    links.forEach((l) => attachCpu(l.client));
    let rounds = 0;
    const end = await playMatch({
      conns: links.map((l) => l.host),
      rules: { ...DEFAULT_GAME_RULES, length: g % 2 ? 'tonpuu' : 'hanchan' },
      onRound: (res) => {
        rounds++;
        const key = res.type === 'agari' ? 'agari' : res.reason; kinds[key] = (kinds[key] || 0) + 1;
        assert.equal(res.scores.reduce((a, b) => a + b, 0) + 1000 * res.kyotaku, 100000);
        for (const w of res.wins || []) assert.ok(w.result.yaku.length > 0);
      },
    });
    assert.ok(rounds >= 4 || end.scores.some((x) => x < 0)); // 飛べば4局より前に終わる
    assert.equal(end.scores.reduce((a, b) => a + b, 0), 100000);
    assert.deepEqual([...end.ranking].sort(), [0, 1, 2, 3]);
    assert.deepEqual(end.ranking, ranking(end.scores, end.firstDealer));
  }
  assert.ok(kinds.agari > 0, JSON.stringify(kinds));
});

test('卓の様子(TableView)は出来事だけから正しく組み立てられる', async () => {
  const { TableView } = await import('../src/game/view.js');
  const links = [0, 1, 2, 3].map(() => createLocalLink());
  const views = links.map(() => new TableView());
  let checks = 0;
  links.forEach((l, s) => {
    // CPU の受け取り口の手前で出来事を写し取る
    attachCpu({
      onMessage: (fn) => l.client.onMessage((m) => {
        if (m.t === 'event') {
          const v = views[s]; v.apply(m.ev);
          if (m.ev.type === 'discard') {
            for (let x = 0; x < 4; x++) assert.equal(v.handCounts[x] + 3 * v.melds[x].length, 13);
            assert.equal(v.hand.length + (v.drawn === null ? 0 : 1), v.handCounts[s]);
            checks++;
          }
        }
        fn(m);
      }),
      send: (m) => l.client.send(m),
    });
  });
  await playMatch({ conns: links.map((l) => l.host), rules: { ...DEFAULT_GAME_RULES, length: 'tonpuu' } });
  assert.ok(checks > 100);
});

test('終局の成績: 30000点返し・オカ・ウマ', async () => {
  const { finalResults, UMA } = await import('../src/game/match.js');
  const scores = [41500, 15600, 19400, 23500];
  const order = ranking(scores, 0); // [0, 3, 2, 1]
  const r = finalResults(scores, order, DEFAULT_GAME_RULES); // ウマ 10-20
  // 1位: 11.5 + 20 + オカ20 = 51.5、2位: −6.5 + 10、3位: −10.6 − 10、4位: −14.4 − 20
  assert.deepEqual(r.map((x) => x.score), [51.5, -34.4, -20.6, 3.5]);
  assert.deepEqual(r.map((x) => x.rank), [0, 3, 2, 1]);
  for (const uma of Object.keys(UMA)) {
    const rs = finalResults(scores, order, { ...DEFAULT_GAME_RULES, uma });
    assert.equal(Math.round(rs.reduce((s, x) => s + x.score, 0) * 10), 0, '合計は0');
  }
  const none = finalResults(scores, order, { ...DEFAULT_GAME_RULES, uma: 'none' });
  assert.deepEqual(none.map((x) => x.score), [31.5, -14.4, -10.6, -6.5]);
});

test('西入・サドンデス・和了止めの判定', async () => {
  const { nextRound } = await import('../src/game/match.js');
  const R = DEFAULT_GAME_RULES;
  const agariChild = { type: 'agari', dealerKeeps: false };
  const agariDealer = { type: 'agari', dealerKeeps: true };
  const draw = { type: 'ryuukyoku', reason: '荒牌平局', dealerKeeps: false };
  const s4 = { roundWind: 1, roundNumber: 3, honba: 0 };
  // 南4局で子が和了: 30000点以上がいれば終局、いなければ西入
  assert.deepEqual(nextRound(s4, agariChild, [31000, 23000, 23000, 23000], 0, R), { end: true });
  assert.deepEqual(nextRound(s4, agariChild, [29000, 27000, 22000, 22000], 0, R), { end: false, roundWind: 2, roundNumber: 0, honba: 0 });
  assert.deepEqual(nextRound(s4, agariChild, [29000, 27000, 22000, 22000], 0, { ...R, extension: false }), { end: true });
  // 南4局の親(席3)がトップで和了: 30000点以上なら和了止め、未満なら連荘
  assert.deepEqual(nextRound(s4, agariDealer, [20000, 20000, 20000, 40000], 0, R), { end: true });
  assert.deepEqual(nextRound(s4, agariDealer, [25000, 23000, 23000, 29000], 0, R), { end: false, roundWind: 1, roundNumber: 3, honba: 1 });
  // 西場: 誰かが30000点に届いたら、その局で終局
  const w1 = { roundWind: 2, roundNumber: 0, honba: 0 };
  assert.deepEqual(nextRound(w1, draw, [30000, 26000, 22000, 22000], 0, R), { end: true });
  assert.deepEqual(nextRound(w1, draw, [29000, 27000, 22000, 22000], 0, R), { end: false, roundWind: 2, roundNumber: 1, honba: 1 });
  // 西場で決着しなければ北入、北4局で必ず終わる
  assert.deepEqual(nextRound({ roundWind: 2, roundNumber: 3, honba: 2 }, draw, [29000, 27000, 22000, 22000], 0, R), { end: false, roundWind: 3, roundNumber: 0, honba: 3 });
  assert.deepEqual(nextRound({ roundWind: 3, roundNumber: 3, honba: 0 }, draw, [29000, 27000, 22000, 22000], 0, R), { end: true });
  // 東風戦の延長は南場
  const e4 = { roundWind: 0, roundNumber: 3, honba: 0 };
  assert.deepEqual(nextRound(e4, agariChild, [29000, 27000, 22000, 22000], 0, { ...R, length: 'tonpuu' }), { end: false, roundWind: 1, roundNumber: 0, honba: 0 });
  // 飛び
  assert.deepEqual(nextRound({ roundWind: 0, roundNumber: 1, honba: 0 }, agariChild, [-100, 40100, 30000, 30000], 0, R), { end: true });
});

test('部屋の成績表と CSV', async () => {
  const { makeRecord, totals, toCsv, csvField } = await import('../src/game/record.js');
  const end = { firstDealer: 1, rules: { length: 'hanchan', uma: '10-20' }, results: [
    { seat: 0, rank: 3, points: 10000, score: -40 }, { seat: 1, rank: 0, points: 50000, score: 60 },
    { seat: 2, rank: 1, points: 25000, score: 5 }, { seat: 3, rank: 2, points: 15000, score: -25 }] };
  const names = ['=1+2', 'あい"う', 'B', 'C'];
  const rec = makeRecord(end, names, new Date('2026-11-03T12:00:00Z'));
  assert.equal(rec.players[1].seat, '東'); assert.equal(rec.players[0].seat, '北');
  const t = totals([rec, rec]);
  assert.deepEqual(t.map((x) => [x.name, x.games, x.total, x.avgRank]), [['あい"う', 2, 120, 1], ['B', 2, 10, 2], ['C', 2, -50, 3], ['=1+2', 2, -80, 4]]);
  const csv = toCsv([rec]);
  const lines = csv.trimEnd().split('\r\n');
  assert.equal(lines.length, 5);
  assert.ok(lines[0].startsWith('"対局番号","終了日時","ルール","ウマ","名前","席","順位","素点","成績","局数","和了"'));
  const { localTime } = await import('../src/game/record.js');
  assert.match(localTime(rec.endedAt), /^\d{4}-\d\d-\d\d \d\d:\d\d$/);
  assert.ok(lines[1].startsWith(`"1","${localTime(rec.endedAt)}","半荘","10-20","'=1+2","北","4","10000","-40","0"`));
  assert.ok(lines[2].includes('"あい""う"'));
  assert.equal(csvField('@x'), `"'@x"`); assert.equal(csvField(-12.5), '"-12.5"');
});

test('集計: 和了・放銃・立直・副露・役の回数が局の結果と合う', async () => {
  const { yakuCsv, makeRecord, totals } = await import('../src/game/record.js');
  const links = [0, 1, 2, 3].map(() => createLocalLink());
  links.forEach((l) => attachCpu(l.client));
  const end = await playMatch({ conns: links.map((l) => l.host) });
  const st = end.stats;
  let wins = 0, tsumo = 0, dealIns = 0, riichi = 0, open = 0, yaku = 0, points = 0, draws = 0;
  for (const h of end.history) {
    const r = h.result;
    riichi += r.riichi.filter(Boolean).length; open += r.open.filter(Boolean).length;
    if (r.type === 'agari') {
      wins += r.wins.length; tsumo += r.wins.filter((w) => w.from === null).length;
      dealIns += new Set(r.wins.filter((w) => w.from !== null).map((w) => w.from)).size;
      for (const w of r.wins) { yaku += w.result.yaku.length; points += w.result.total; }
    } else if (r.reason === '荒牌平局') draws++;
  }
  const sum = (k) => st.reduce((a, x) => a + x[k], 0);
  for (const x of st) assert.equal(x.rounds, end.history.length);
  assert.equal(sum('agari'), wins); assert.equal(sum('tsumo'), tsumo); assert.equal(sum('houjuu'), dealIns);
  assert.equal(sum('riichi'), riichi); assert.equal(sum('furo'), open); assert.equal(sum('agariPoints'), points);
  assert.equal(st.reduce((a, x) => a + Object.values(x.yaku).reduce((b, n) => b + n, 0), 0), yaku);
  assert.equal(sum('ryuukyoku'), draws * 4);
  assert.deepEqual(st.map((x) => x.ranks.indexOf(1)), end.results.map((r) => r.rank));
  // 記録と合計
  const rec = makeRecord(end, ['A', 'B', 'C', 'D']);
  const t = totals([rec, rec]);
  for (const x of t) {
    assert.equal(x.games, 2); assert.equal(x.stats.rounds, 2 * end.history.length);
    if (x.stats.agari) assert.equal(x.avgAgari, Math.round(x.stats.agariPoints / x.stats.agari));
  }
  const yc = yakuCsv([rec]).trimEnd().split('\r\n');
  assert.equal(yc.length - 1, st.reduce((a, x) => a + Object.keys(x.yaku).length, 0));
});

test('二翻縛り: 5本場から、ドラを除く役の翻が2翻ないとロンできない', async () => {
  const hand = '23m678m789p234s77s'; // 平和のみ(1翻)
  const R = { ...DEFAULT_GAME_RULES, ryanhanShibari: true };
  const ask = async (honba, dora) => {
    const { logs } = await runRound({ hands: [null, hand], draws: ['4m'], dora }, [], { honba, rules: R });
    return logs[1].find((m) => m.t === 'ask' && m.type === 'call' && kindOf(m.tile) === 3).choices.ron;
  };
  assert.equal(await ask(4, '1z'), true); // 4本場までは1翻でよい
  assert.equal(await ask(5, '1z'), false); // 5本場からは2翻必要
  assert.equal(await ask(5, '6s'), false); // ドラ(7索2枚)は数えない
});

test('南場親流れなし: 南場は親がノーテンでも親が続く', async () => {
  const { res: east } = await runRound({ dora: '7z' }, [], { rules: { ...DEFAULT_GAME_RULES, southNoRotate: true } });
  assert.equal(east.reason, '荒牌平局'); assert.equal(east.tenpai[0], false); assert.equal(east.dealerKeeps, false);
  const { res: south } = await runRound({ dora: '7z' }, [], { rules: { ...DEFAULT_GAME_RULES, southNoRotate: true }, roundWind: 1 });
  assert.equal(south.dealerKeeps, true);
  const { res: off } = await runRound({ dora: '7z' }, [], { roundWind: 1 });
  assert.equal(off.dealerKeeps, false);
});

test('チップ: 裏ドラ1枚につき1枚、ロンは放銃者が払う', async () => {
  const hand = '23m678m789p234s77s';
  const R = { ...DEFAULT_GAME_RULES, chips: true };
  const { res } = await runRound({ hands: [null, hand], draws: ['5z', '6z', '7z', '7z', '4m'], dora: '1z', ura: '6s' }, [{}, {
    turn: (m, log) => (m.choices.riichi.includes(m.drawn) && !log.some((e) => e.type === 'riichi') ? { type: 'discard', tile: m.drawn, riichi: true } : null),
    call: ronIfCan,
  }], { rules: R });
  assert.equal(res.type, 'agari');
  assert.equal(res.wins[0].result.dora.ura, 2);
  assert.deepEqual(res.chips, [-2, 2, 0, 0]);
});

test('焼き鳥: 和了しなかった人が引かれ、和了した人で等分する', async () => {
  const { finalResults } = await import('../src/game/match.js');
  const scores = [41500, 15600, 19400, 23500];
  const order = ranking(scores, 0);
  const R = { ...DEFAULT_GAME_RULES, uma: 'none', yakitori: 10 };
  // 席1だけ焼き鳥: −10、ほかの3人に 3.4・3.3・3.3(割り切れない分は順位の高い人から)
  const r = finalResults(scores, order, R, [true, false, true, true]);
  assert.deepEqual(r.map((x) => x.score), [31.5 + 3.4, -14.4 - 10, -10.6 + 3.3, -6.5 + 3.3].map((x) => Math.round(x * 10) / 10));
  assert.deepEqual(r.map((x) => x.yakitori), [false, true, false, false]);
  assert.equal(Math.round(r.reduce((a, x) => a + x.score, 0) * 10), 0);
  // 全員和了していれば何もしない
  assert.deepEqual(finalResults(scores, order, R).map((x) => x.score), [31.5, -14.4, -10.6, -6.5]);
});

test('牌山: 補充はドラ表示牌に近い方から取り、王牌を14枚に保つ', () => {
  for (const n of [136, 140, 144]) {
    const w = new LocalWall(Array.from({ length: n }, (_, i) => i));
    assert.equal(w.remaining, n - 14);
    assert.deepEqual(w.doraIndicators(), [n - 10]); assert.deepEqual(w.uraIndicators(), [n - 5]);
    assert.equal(w.drawRinshan(), n - 11); assert.equal(w.drawRinshan(), n - 12);
    assert.equal(w.remaining, n - 16);
    assert.equal(w.revealDora(), n - 9);
  }
  assert.throws(() => new LocalWall(Array.from({ length: 137 }, (_, i) => i)));
});

test('花牌: 配牌の花牌は局の始めに抜き、ツモった花牌は抜いて補充する。補充で和了すると嶺上開花', async () => {
  const s1 = '23m678m789p234s77s'; // 1萬・4萬待ち
  const s2 = '147m258p369s123z春'; // 配牌に春
  const { res, logs } = await runRound({
    // 1巡目は全員ツモ切り(地和にならないように)、2巡目に南家が夏を引く
    flowers: 4, hands: [null, s1, s2], draws: ['5z', '6z', '5z', '6z', '7z', '夏'], rinshan: ['4z', '4m'], dora: '2z',
  }, [{}, { turn: tsumoIfCan }], { rules: { ...DEFAULT_GAME_RULES, flowerSeatBonus: true } });
  const start = logs[0].find((e) => e.type === 'roundStart');
  assert.deepEqual(start.flowers.map((f) => f.length), [0, 0, 1, 0]); // 西家の春は局の始めに抜いた
  assert.ok(logs[2].some((e) => e.type === 'flower' && e.seat === 1)); // 南家の夏は全員に公開
  assert.equal(res.type, 'agari');
  const w = res.wins[0];
  assert.equal(w.seat, 1);
  assert.ok(names(w).includes('嶺上開花'), names(w).join());
  assert.equal(w.result.dora.nuki, 2); // 夏1枚 + 南家の花なのでもう1枚
});

test('チップを項目ごとに: 裏ドラと一発', async () => {
  const hand = '23m678m789p234s77s';
  const R = { ...DEFAULT_GAME_RULES, chips: { ura: 1, ippatsu: 2 } };
  const { res } = await runRound({ hands: [null, hand], draws: ['5z', '6z', '7z', '7z', '4m'], dora: '1z', ura: '6s' }, [{}, {
    turn: (m, log) => (m.choices.riichi.includes(m.drawn) && !log.some((e) => e.type === 'riichi') ? { type: 'discard', tile: m.drawn, riichi: true } : null),
    call: ronIfCan,
  }], { rules: R });
  assert.ok(names(res.wins[0]).includes('一発'));
  assert.deepEqual(res.chips, [-4, 4, 0, 0]); // 裏ドラ2枚×1 + 一発2
});

test('持ち時間: 答えない人は時間切れで、打牌はツモ切り・鳴きは見送りになる', async () => {
  const links = [0, 1, 2, 3].map(() => createLocalLink());
  const logs = links.map((l, s) => (s === 1 ? (() => { const log = []; l.client.onMessage((m) => log.push(m)); return log; })() : scripted(l.client)));
  const R = { ...DEFAULT_GAME_RULES, timeLimit: { base: 0.005, bank: 0.02, grace: 0 } };
  const round = new Round({ conns: links.map((l) => l.host), wall: setupWall({ dora: '7z' }), dealer: 0, roundWind: 0, roundNumber: 0, scores: [25000, 25000, 25000, 25000], rules: R });
  const res = await round.run();
  assert.equal(res.reason, '荒牌平局');
  const asks = logs[1].filter((m) => m.t === 'ask');
  const cancels = logs[1].filter((m) => m.t === 'cancel');
  assert.ok(asks.length > 30);
  assert.equal(cancels.length, asks.length); // すべて時間切れで取り消された
  assert.deepEqual(asks[0].time, { base: 0.005, bank: 0.02 });
  assert.ok(asks.at(-1).time.bank < 0.02); // 考慮時間が減っていく
  assert.ok(round.players[1].discards.every((d) => d.tsumogiri)); // 時間切れはツモ切り
});
