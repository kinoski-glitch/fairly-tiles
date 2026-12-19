// 半荘・東風戦の進行。局を順に進め、親の交代・本場・供託・終局を扱う。
import { DEFAULT_RULES } from '../rules/score.js';
import { randomInt } from '../random.js';
import { shuffledWall } from './wall.js';
import { playersOf } from '../rules/tiles.js';
import { Round } from './round.js';
import { emptyStats, addRound } from './stats.js';

// 進行ルールの細部。既定値は docs/design.md「進行ルールの細部」
export const DEFAULT_GAME_RULES = Object.freeze({
  ...DEFAULT_RULES,
  players: 4, // 人数(4 四人打ち / 3 三人打ち。三人打ちは SANMA_RULES を重ねる)
  length: 'hanchan', // 'hanchan' 半荘 / 'tonpuu' 東風戦
  startPoints: 25000,
  notenPenalty: 3000,
  nagashiMangan: true,
  sanchahouAbort: true,
  bust: true, // 0点未満で終局
  agariYame: true, // オーラスで親がトップなら終局
  returnPoints: 30000, // 返し点
  oka: true, // オカ(4人分の 返し点 − 持ち点 をトップに)
  uma: '10-20', // ウマ。UMA の名前
  extension: true, // 延長(半荘は西入・北入、東風戦は南入・西入)
  southNoRotate: false, // 南場親流れなし
  ryanhanShibari: false, // 二翻縛り(5本場から、ドラを除く役の翻で2翻)
  yakitori: 0, // 焼き鳥(成績から引く値。0 はなし)
  chips: false, // チップ。false はなし。{ ura, ippatsu, aka, flower, yakuman } で項目ごとの枚数
  flowers: 0, // 花牌の枚数(0・4・8)
  flowerDora: 1, // 花牌1枚あたりのドラ
  flowerSeatBonus: false, // 自分の席の花をもう1枚分数える
  flowerRinshan: true, // 花牌の補充で和了したら嶺上開花
  timeLimit: null, // 持ち時間。null はなし。{ base: 1手の秒, bank: 考慮時間の秒(局ごと), grace: 通信の猶予の秒 }
});

// ウマ: 1位から4位への加点(千点単位)
export const UMA = Object.freeze({
  none: [0, 0, 0, 0],
  '5-10': [10, 5, -5, -10],
  '10-20': [20, 10, -10, -20],
  '10-30': [30, 10, -10, -30],
});
// 三人打ちのウマ: 1位に+、3位に−、2位は0(設計書「三人打ち」)
export const UMA3 = Object.freeze({
  none: [0, 0, 0],
  10: [10, 0, -10],
  15: [15, 0, -15],
  20: [20, 0, -20],
});
export const UMA_LABEL = { none: 'なし', '5-10': '5-10', '10-20': '10-20', '10-30': '10-30', 10: '10', 15: '15', 20: '20' };
export const umaOf = (rules) => (playersOf(rules) === 3 ? UMA3[rules.uma] ?? UMA3[15] : UMA[rules.uma] ?? UMA.none);
// 三人打ちの既定(35000点持ち・40000点返し・ウマ15。花牌は使わない)
export const SANMA_RULES = Object.freeze({ players: 3, startPoints: 35000, returnPoints: 40000, uma: '15', flowers: 0 });

// 順位: 点数の高い順。同点は起家に近い席が上(人数は scores の長さ)
export function ranking(scores, firstDealer) {
  const n = scores.length;
  return scores.map((_, s) => s).sort((a, b) => scores[b] - scores[a] || (a - firstDealer + n) % n - (b - firstDealer + n) % n);
}

// 終局後の成績: (素点 − 返し点) ÷ 1000 + ウマ + オカ(トップだけ) + 焼き鳥。0.1単位。
// 計算は100点単位(0.1)の整数で行い、小数の誤差を出さない。
// won: 席ごとに、一度でも和了したか(焼き鳥の判定)
export function finalResults(scores, order, rules = DEFAULT_GAME_RULES, won = scores.map(() => true)) {
  const n = scores.length;
  const uma = umaOf(rules);
  const oka = rules.oka ? n * (rules.returnPoints - rules.startPoints) / 100 : 0;
  const tenths = scores.map((points, seat) => {
    const rank = order.indexOf(seat);
    return (points - rules.returnPoints) / 100 + uma[rank] * 10 + (rank === 0 ? oka : 0);
  });
  // 焼き鳥: 和了しなかった人が引かれ、和了した人で等分する。割り切れない分は順位の高い人から
  const birds = scores.map((_, s) => s).filter((s) => !won[s]);
  const winners = order.filter((s) => won[s]);
  if (rules.yakitori && birds.length && winners.length) {
    const pot = birds.length * rules.yakitori * 10;
    for (const s of birds) tenths[s] -= rules.yakitori * 10;
    winners.forEach((s, i) => { tenths[s] += Math.floor(pot / winners.length) + (i < pot % winners.length ? 1 : 0); });
  }
  return scores.map((points, seat) => ({
    seat, rank: order.indexOf(seat), points, score: tenths[seat] / 10,
    yakitori: !!rules.yakitori && !won[seat] && winners.length > 0,
  }));
}

/**
 * 1局が終わったあとの進み方を決める(終局か、次はどの局か)。
 * at: { roundWind, roundNumber, honba }。戻り値: { end } または { end: false, roundWind, roundNumber, honba }
 */
export function nextRound(at, res, scores, firstDealer, rules = DEFAULT_GAME_RULES) {
  const regularLast = rules.length === 'tonpuu' ? 0 : 1; // 東風戦は東場、半荘は南場まで
  const extLast = rules.extension ? regularLast + 2 : regularLast; // 延長は2場まで(半荘は西入・北入、東風戦は南入・西入)
  const reached = scores.some((x) => x >= rules.returnPoints);
  const n = scores.length;
  const dealer = (firstDealer + at.roundNumber) % n;
  const END = { end: true };
  if (rules.bust && scores.some((x) => x < 0)) return END;
  // 切断で打ち切った局は、同じ局・同じ本場でやり直す(段階3)
  if (res.redo) return { end: false, roundWind: at.roundWind, roundNumber: at.roundNumber, honba: at.honba };
  // 延長の局では、誰かが返し点に届いたら終局(サドンデス)
  if (at.roundWind > regularLast && reached) return END;
  if (res.dealerKeeps) {
    // 最後の局の和了止め・聴牌止め(途中流局は除く)。延長ありなら返し点に届いていること
    const isLast = at.roundNumber === n - 1 && (at.roundWind === regularLast || at.roundWind === extLast);
    const settled = res.type === 'agari' || res.reason === '荒牌平局';
    const top = ranking(scores, firstDealer)[0] === dealer;
    if (isLast && settled && rules.agariYame && top && (!rules.extension || scores[dealer] >= rules.returnPoints)) return END;
    return { end: false, roundWind: at.roundWind, roundNumber: at.roundNumber, honba: at.honba + 1 };
  }
  let { roundWind, roundNumber } = at;
  roundNumber++;
  if (roundNumber === n) { roundNumber = 0; roundWind++; }
  // 通常の最後の場が終わった: 誰かが返し点に届いていれば終局、届いていなければ延長へ
  if (roundWind > regularLast && (!rules.extension || reached || roundWind > extLast)) return END;
  return { end: false, roundWind, roundNumber, honba: res.type === 'agari' ? 0 : at.honba + 1 };
}

/**
 * 1半荘(または東風戦)を最後まで進める。
 * conns: 4人分の接続。makeWall: 局ごとに牌山を作る関数(段階3で暗号の山に差し替える)
 * onRound: 局が終わるたびに呼ぶ(記録やテスト用)
 * playRound: 1局を進める関数(段階3では各端末で暗号の山を使って進め、局後に検証する)
 */
export async function playMatch({ conns, rules = DEFAULT_GAME_RULES, makeWall = shuffledWall, firstDealer = randomInt(playersOf(rules)), onRound = () => {},
  playRound = (p) => new Round({ conns, wall: makeWall(rules), ...p, rules }).run() }) {
  const n = playersOf(rules);
  const seats = Array.from({ length: n }, (_, s) => s);
  let scores = seats.map(() => rules.startPoints);
  let at = { roundWind: 0, roundNumber: 0, honba: 0 };
  let kyotaku = 0;
  const history = [];
  const stats = seats.map(emptyStats);
  for (;;) {
    const dealer = (firstDealer + at.roundNumber) % n;
    const res = await playRound({ dealer, ...at, kyotaku, scores });
    scores = res.scores; kyotaku = res.kyotaku;
    history.push({ ...at, result: res });
    addRound(stats, res);
    onRound(res, at);
    const next = nextRound(at, res, scores, firstDealer, rules);
    if (next.end) break;
    at = { roundWind: next.roundWind, roundNumber: next.roundNumber, honba: next.honba };
  }
  // 残った供託はトップが受け取る
  scores = scores.slice(); scores[ranking(scores, firstDealer)[0]] += 1000 * kyotaku; kyotaku = 0;
  const order = ranking(scores, firstDealer);
  order.forEach((seat, rank) => { stats[seat].ranks[rank]++; });
  const final = {
    type: 'matchEnd', scores, ranking: order, firstDealer,
    results: finalResults(scores, order, rules, stats.map((x) => x.agari > 0)),
    rules: {
      players: n, length: rules.length, uma: rules.uma, oka: rules.oka, returnPoints: rules.returnPoints, startPoints: rules.startPoints,
      southNoRotate: rules.southNoRotate, ryanhanShibari: rules.ryanhanShibari, yakitori: rules.yakitori, chips: rules.chips,
      flowers: rules.flowers, flowerDora: rules.flowerDora, flowerSeatBonus: rules.flowerSeatBonus,
    },
    rounds: history.length,
    stats,
  };
  final.results.forEach((r) => { if (r.yakitori) stats[r.seat].yakitori++; });
  for (const c of conns) c?.notify(final);
  return { ...final, history };
}
