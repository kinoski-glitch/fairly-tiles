// 選べる操作の計算。手と卓の状況から、打てる牌・リーチ・ツモ・ロン・鳴きの候補を出す。
// 段階2では卓が計算して問いに付ける。段階3では各端末が自分の手について同じ関数で計算する。
//
// 卓の状況 r は次の形(round.js の Round がこの形を持つ):
//   r.rules, r.dealer, r.roundWind, r.anyCall(誰かが鳴いた・カンした), r.scores[4]
//   r.wall: remaining, kans, doraIndicators(), uraIndicators()
//   r.players[s]: hand(山の番号の配列), melds, discards, riichi(0/1/2), ippatsu,
//                 tempFuriten, riichiFuriten, kuikae(その巡に切れない牌の種類)
import { kindOf, isRed, numOf, flowerSeatWind, NORTH } from '../rules/tiles.js';
import { toCounts, waits, isAgari, YAOCHU } from '../rules/agari.js';
import { scoreHand } from '../rules/score.js';

const kinds = (ids) => ids.map(kindOf);
const nOf = (r) => r.n ?? 4; // 人数
export const seatWindOf = (r, seat) => (seat - r.dealer + nOf(r)) % nOf(r);
export function without(ids, remove) {
  const out = ids.slice();
  for (const id of [].concat(remove)) { const i = out.indexOf(id); if (i < 0) throw new Error('手にない牌: ' + id); out.splice(i, 1); }
  return out;
}
const isClosed = (p) => p.melds.every((m) => m.type === 'ankan');
// 同じ種類の牌の選び方を、赤かどうかだけで区別して1つずつにする
function distinctByRed(ids) {
  const seen = new Set(); const out = [];
  for (const id of ids) { const key = kindOf(id) * 2 + (isRed(id) ? 1 : 0); if (!seen.has(key)) { seen.add(key); out.push(id); } }
  return out;
}

// 点数計算の入力を作る。ツモなら和了牌は手に入っている。
export function scoreInput(r, seat, winId, { tsumo, rinshan = false, chankan = false }) {
  const p = r.players[seat];
  const concealedIds = tsumo ? without(p.hand, winId) : p.hand;
  const meldIds = p.melds.flatMap((m) => m.tiles);
  const first = !r.anyCall && p.discards.length === 0;
  const last = r.wall.remaining === 0;
  return {
    concealed: kinds(concealedIds), winTile: kindOf(winId),
    melds: p.melds.map((m) => ({ type: m.type === 'kakan' ? 'minkan' : m.type, kinds: kinds(m.tiles) })),
    tsumo, seatWind: seatWindOf(r, seat), roundWind: r.roundWind,
    riichi: p.riichi, ippatsu: p.ippatsu,
    haitei: tsumo && last && !rinshan, houtei: !tsumo && last && !chankan,
    rinshan: tsumo && rinshan, chankan: !tsumo && chankan,
    tenhou: tsumo && first && seat === r.dealer, chiihou: tsumo && first && seat !== r.dealer,
    dora: kinds(r.wall.doraIndicators()), ura: kinds(r.wall.uraIndicators()),
    aka: [...concealedIds, winId, ...meldIds].filter(isRed).length,
    honba: 0, kyotaku: 0, // 本場と供託は卓が精算する(ダブロンでは1人目だけが受け取るため)
    minYakuHan: r.rules.ryanhanShibari && r.honba >= 5 ? 2 : 1, // 二翻縛り(5本場から)
    nuki: nukiDora(r, seat), // 抜いた花牌のドラ
    players: nOf(r), kita: p.kita?.length || 0, // 三人打ち: 人数と、抜いた北の枚数
  };
}

// 抜いた花牌のドラ: 1枚につき flowerDora 枚。自分の席の花はもう1枚分(設定)
export function nukiDora(r, seat) {
  const f = r.players[seat].flowers || [];
  const own = r.rules.flowerSeatBonus ? f.filter((id) => flowerSeatWind(id) === seatWindOf(r, seat)).length : 0;
  return f.length * (r.rules.flowerDora ?? 1) + own;
}

// 手番の操作。drawn はツモった牌(鳴いた直後は null)。
export function turnChoices(r, seat, { drawn = null, rinshan = false } = {}) {
  const p = r.players[seat];
  const out = { discard: [], riichi: [], tsumo: false, ankan: [], kakan: [], kyuushu: false, kita: [] };
  const c = toCounts(kinds(p.hand));
  out.discard = p.riichi ? [drawn] : p.hand.filter((id) => !p.kuikae.includes(kindOf(id)));
  if (drawn === null) return out; // 鳴いた直後は打牌だけ

  if (isAgari(c)) out.tsumo = scoreHand(scoreInput(r, seat, drawn, { tsumo: true, rinshan }), r.rules) !== null;

  if (r.wall.remaining > 0 && r.kanBy.length < 4) {
    for (let k = 0; k < 34; k++) {
      if (c[k] !== 4) continue;
      if (!p.riichi || (kindOf(drawn) === k && riichiAnkanKeepsWaits(p, k, drawn))) out.ankan.push(k);
    }
    if (!p.riichi) for (const m of p.melds) if (m.type === 'pon' && c[kindOf(m.tiles[0])] > 0) out.kakan.push(kindOf(m.tiles[0]));
  }
  // 北抜き(三人打ち): 抜ける北の一覧(ツモった北が先)。補充する牌があるとき。リーチ中はツモった北だけ(待ちが変わらない)
  if (nOf(r) === 3 && r.wall.remaining > 0 && c[NORTH] > 0) {
    const norths = p.hand.filter((id) => kindOf(id) === NORTH);
    out.kita = kindOf(drawn) === NORTH ? [drawn, ...norths.filter((id) => id !== drawn)] : norths;
    if (p.riichi) out.kita = out.kita.filter((id) => id === drawn);
  }

  out.kyuushu = !r.anyCall && p.discards.length === 0 && YAOCHU.filter((k) => c[k] > 0).length >= 9;

  // リーチ: 自分のツモがもう1回あること(山が人数分以上)
  if (!p.riichi && isClosed(p) && r.scores[seat] >= 1000 && r.wall.remaining >= nOf(r)) {
    const ok = new Map();
    for (const id of p.hand) {
      const k = kindOf(id);
      if (!ok.has(k)) { c[k]--; ok.set(k, waits(c).length > 0); c[k]++; }
      if (ok.get(k)) out.riichi.push(id);
    }
  }
  return out;
}

// リーチ後の暗槓は、ツモった牌で、待ちが変わらないときだけ
function riichiAnkanKeepsWaits(p, k, drawn) {
  const before = waits(toCounts(kinds(without(p.hand, drawn))));
  const after = waits(toCounts(kinds(p.hand.filter((id) => kindOf(id) !== k))));
  return before.length > 0 && before.join() === after.join();
}

// ほかの人の打牌(または加槓・暗槓の牌)に対する操作。
// chankan: null(普通の打牌)、'kakan'、'ankan'(国士無双だけロンできる)、'kita'(抜いた北。搶槓は付かない)
export function callChoices(r, seat, tileId, from, { chankan = null } = {}) {
  const p = r.players[seat];
  const out = { ron: false, pon: [], minkan: [], chi: [] };
  const k = kindOf(tileId);
  const c = toCounts(kinds(p.hand));
  if (isWaitingOn(p, k) && !isFuriten(p)) {
    const res = scoreHand(scoreInput(r, seat, tileId, { tsumo: false, chankan: chankan === 'kakan' || chankan === 'ankan' }), r.rules);
    if (res && (chankan !== 'ankan' || res.form === 'kokushi')) out.ron = true;
  }
  if (chankan || p.riichi || r.wall.remaining === 0) return out; // 河底の牌は鳴けない

  const same = p.hand.filter((id) => kindOf(id) === k);
  const canDiscardAfter = (used, forbid) => without(p.hand, used).some((id) => !forbid.includes(kindOf(id)));
  if (c[k] >= 2) {
    const opts = [];
    for (let i = 0; i < same.length; i++) for (let j = i + 1; j < same.length; j++) opts.push([same[i], same[j]]);
    const seen = new Set();
    for (const o of opts) {
      const key = o.filter(isRed).length;
      if (seen.has(key) || !canDiscardAfter(o, [k])) continue;
      seen.add(key); out.pon.push(o);
    }
  }
  if (c[k] === 3 && r.kanBy.length < 4) out.minkan.push(same.slice(0, 3));

  // チー: 上家の打牌だけ。三人打ちにはチーがない
  if (nOf(r) === 4 && seat === (from + 1) % 4 && k < 27) {
    const n = numOf(k);
    for (const [a, b] of [[-2, -1], [-1, 1], [1, 2]]) {
      if (n + a < 1 || n + b > 9 || !c[k + a] || !c[k + b]) continue;
      const forbid = kuikaeKinds('chi', k, [k + a, k + b]);
      for (const x of distinctByRed(p.hand.filter((id) => kindOf(id) === k + a))) {
        for (const y of distinctByRed(p.hand.filter((id) => kindOf(id) === k + b))) {
          if (canDiscardAfter([x, y], forbid)) out.chi.push([x, y]);
        }
      }
    }
  }
  return out;
}

// 喰い替えで、鳴いた巡に切れない牌の種類
export function kuikaeKinds(type, called, used) {
  if (type !== 'chi') return [called];
  const lo = Math.min(...used), hi = Math.max(...used);
  const out = [called];
  if (called < lo && numOf(hi) + 1 <= 9) out.push(hi + 1); // 34 に 2 を鳴いたら 5 も切れない
  if (called > hi && numOf(lo) - 1 >= 1) out.push(lo - 1); // 34 に 5 を鳴いたら 2 も切れない
  return out;
}

export function isWaitingOn(p, k) { return waits(toCounts(kinds(p.hand))).includes(k); }

// フリテン: 自分の捨て牌に待ちがある、同巡の見逃し、リーチ後の見逃し
export function isFuriten(p) {
  if (p.tempFuriten || p.riichiFuriten) return true;
  const w = waits(toCounts(kinds(p.hand)));
  const mine = new Set(p.discards.map((d) => kindOf(d.tile)));
  return w.some((k) => mine.has(k));
}
