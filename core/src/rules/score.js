// 役・符・翻・点数の計算(四人打ちと三人打ち)。
// 和了の形が何通りにも読めるときは、すべて計算して一番高い読み方を採る。
import { EAST, NORTH, HAKU, HATSU, CHUN, HONOR_NAMES, isHonor, isDragon, isWind, isTerminal, isYaochu, suitOf, numOf, doraOf } from './tiles.js';
import { toCounts, decompose, isChiitoi, isKokushi, YAOCHU } from './agari.js';

// ルールの細部。既定値の根拠は docs/design.md「ルールの細部」。
export const DEFAULT_RULES = Object.freeze({
  kuitan: true, // 喰いタン
  kiriageMangan: false, // 切り上げ満貫
  kazoeYakuman: true, // 数え役満
  doubleYakuman: false, // 国士十三面・四暗刻単騎・純正九蓮・大四喜を役満2倍にする
  renpuuPairFu: 2, // 連風牌の雀頭の符(2 か 4)
  rinshanTsumoFu: true, // 嶺上開花にもツモ符2を付ける
  honbaPoints: 300, // 1本場の点数(ツモは3人で割る)
});

const GREEN = new Set([19, 20, 21, 23, 25, HATSU]); // 2・3・4・6・8索と發
const WIND_NAMES = HONOR_NAMES.slice(0, 4);
const DRAGON_YAKU = { [HAKU]: '役牌 白', [HATSU]: '役牌 發', [CHUN]: '役牌 中' };
const ceil100 = (x) => Math.ceil(x / 100) * 100;

/**
 * 和了の点数を計算する。役がない、または和了の形でないときは null。
 *
 * input:
 *   concealed   手の中の牌の種類(和了牌を除く)。13 − 3×鳴きの数 枚
 *   melds       鳴き [{ type: 'chi' | 'pon' | 'minkan' | 'ankan', kinds }](加槓は minkan)
 *   winTile     和了牌の種類
 *   tsumo       ツモなら true、ロンなら false
 *   seatWind, roundWind  0 東 1 南 2 西 3 北
 *   riichi      0 なし 1 立直 2 ダブル立直
 *   ippatsu, haitei, houtei, rinshan, chankan, tenhou, chiihou   状況役(真偽値)
 *   dora, ura   ドラ表示牌・裏ドラ表示牌の種類の配列
 *   aka         手(鳴きを含む)にある赤ドラの枚数
 *   honba, kyotaku   本場の数、供託のリーチ棒の本数
 *   minYakuHan  和了に必要な役の翻(ドラを除く)。既定は1、二翻縛りの局は2
 *   nuki        抜いた花牌のドラの数
 *   players     人数(3 は三人打ち。ドラ表示牌の萬子の扱いと、ツモの支払いの人数が変わる)。省略は4
 *   kita        三人打ちで抜いた北の枚数(1枚につき抜きドラ1。ドラ表示牌が西なら、抜いた北にもドラが乗る)
 */
export function scoreHand(input, rules = DEFAULT_RULES) {
  const ctx = {
    melds: [], tsumo: false, seatWind: 0, roundWind: 0, riichi: 0,
    dora: [], ura: [], aka: 0, honba: 0, kyotaku: 0, ...input,
  };
  ctx.dealer = ctx.seatWind === 0;
  if (ctx.concealed.length + 3 * ctx.melds.length !== 13) throw new Error('手の枚数が合わない');

  const counts = toCounts([...ctx.concealed, ctx.winTile]); // 手の中の14枚(鳴きを除く)
  const all = [...ctx.concealed, ctx.winTile, ...ctx.melds.flatMap((m) => m.kinds)];
  const allCounts = toCounts(all);
  if (allCounts.some((n) => n > 4)) throw new Error('同じ牌が5枚以上ある');
  ctx.closed = ctx.melds.every((m) => m.type === 'ankan'); // 門前(暗槓は門前のまま)
  ctx.all = all;
  ctx.allCounts = allCounts;
  ctx.counts = counts;

  const results = [];
  for (const shape of shapes(ctx)) {
    const r = evaluate(shape, ctx, rules);
    if (r) results.push(r);
  }
  if (!results.length) return null;
  results.sort((a, b) => b.total - a.total || (b.han ?? 99) - (a.han ?? 99) || (b.fu ?? 0) - (a.fu ?? 0));
  return results[0];
}

// ---- 和了の形の読み方 --------------------------------------------------------

// 読み方ごとに { form, sets, pair, wait } を作る。
// sets は4つの面子 { type: 'shuntsu' | 'koutsu' | 'kantsu', kind, open, concealed }。
// concealed は暗刻・暗槓のとき true(ロンで完成した刻子は明刻になるので false)。
function* shapes(ctx) {
  const meldSets = ctx.melds.map((m) => {
    const kind = Math.min(...m.kinds);
    if (m.type === 'chi') return { type: 'shuntsu', kind, open: true, concealed: false };
    if (m.type === 'pon') return { type: 'koutsu', kind, open: true, concealed: false };
    return { type: 'kantsu', kind, open: m.type !== 'ankan', concealed: m.type === 'ankan' };
  });
  const w = ctx.winTile;
  for (const d of decompose(ctx.counts)) {
    // 和了牌がどの面子(または雀頭)を完成させたかで、待ちと暗刻の数が変わる
    const seen = new Set();
    const options = [];
    if (d.pair === w) options.push(-1);
    d.groups.forEach((g, i) => {
      const key = g.type + g.kind;
      if (seen.has(key)) return;
      if ((g.type === 'koutsu' && g.kind === w) || (g.type === 'shuntsu' && g.kind <= w && w <= g.kind + 2)) { seen.add(key); options.push(i); }
    });
    for (const at of options) {
      const sets = d.groups.map((g, i) => ({
        type: g.type, kind: g.kind, open: false,
        concealed: g.type === 'koutsu' && !(i === at && !ctx.tsumo),
      }));
      let wait = 'tanki';
      if (at >= 0) {
        const g = d.groups[at];
        if (g.type === 'koutsu') wait = 'shanpon';
        else if (w === g.kind + 1) wait = 'kanchan';
        else if ((w === g.kind && numOf(g.kind) === 7) || (w === g.kind + 2 && numOf(g.kind) === 1)) wait = 'penchan';
        else wait = 'ryanmen';
      }
      yield { form: 'standard', sets: [...sets, ...meldSets], pair: d.pair, wait };
    }
  }
  if (!ctx.melds.length && isChiitoi(ctx.counts)) yield { form: 'chiitoi', sets: [], pair: null, wait: 'tanki' };
  if (!ctx.melds.length && isKokushi(ctx.counts)) yield { form: 'kokushi', sets: [], pair: null, wait: 'kokushi' };
}

// ---- 役 --------------------------------------------------------------------

function evaluate(shape, ctx, rules) {
  const yakuman = yakumanList(shape, ctx, rules);
  if (yakuman.length) {
    const n = yakuman.reduce((s, y) => s + y.yakuman, 0);
    return finish({ yaku: yakuman, han: null, fu: null, yakuman: n, shape, dora: { dora: 0, aka: 0, ura: 0, nuki: 0 } }, ctx, rules);
  }
  const yaku = yakuList(shape, ctx, rules);
  if (!yaku.length) return null; // 役なし(ドラだけでは和了できない)
  // 二翻縛りなど: 役の翻(ドラを除く)が足りなければ和了できない
  if (yaku.reduce((s, y) => s + y.han, 0) < (ctx.minYakuHan ?? 1)) return null;
  const sanma = ctx.players === 3, kita = ctx.kita || 0;
  const count = (list) => list.reduce((s, i) => s + ctx.allCounts[doraOf(i, sanma)] + (doraOf(i, sanma) === NORTH ? kita : 0), 0);
  const dora = {
    dora: count(ctx.dora),
    aka: ctx.aka,
    ura: ctx.riichi ? count(ctx.ura) : 0,
    nuki: (ctx.nuki || 0) + kita,
  };
  const han = yaku.reduce((s, y) => s + y.han, 0) + dora.dora + dora.aka + dora.ura + dora.nuki;
  return finish({ yaku, han, fu: fu(shape, ctx, rules, yaku), yakuman: 0, shape, dora }, ctx, rules);
}

function yakumanList(shape, ctx, rules) {
  const out = [];
  const add = (name, double = false) => out.push({ name, yakuman: double && rules.doubleYakuman ? 2 : 1 });
  const { allCounts: c, all } = ctx;
  if (ctx.tenhou && ctx.dealer && ctx.tsumo) add('天和');
  if (ctx.chiihou && !ctx.dealer && ctx.tsumo) add('地和');
  if (shape.form === 'kokushi') {
    // 和了牌を除いた13枚が13種そろっていれば十三面待ち
    const before = toCounts(ctx.concealed);
    if (YAOCHU.every((k) => before[k] === 1)) add('国士無双十三面', true); else add('国士無双');
    return out;
  }
  if (all.every(isHonor)) add('字一色');
  if (shape.form === 'chiitoi') return out;

  const sets = shape.sets;
  const trip = (k) => sets.some((s) => s.type !== 'shuntsu' && s.kind === k);
  const anko = sets.filter((s) => s.concealed).length;
  if (anko === 4) { if (shape.wait === 'tanki') add('四暗刻単騎', true); else add('四暗刻'); }
  if ([HAKU, HATSU, CHUN].every(trip)) add('大三元');
  const winds = [0, 1, 2, 3].filter((i) => trip(EAST + i)).length;
  if (winds === 4) add('大四喜', true);
  else if (winds === 3 && isWind(shape.pair)) add('小四喜');
  if (all.every((k) => GREEN.has(k))) add('緑一色');
  if (all.every(isTerminal)) add('清老頭');
  if (sets.filter((s) => s.type === 'kantsu').length === 4) add('四槓子');
  if (!ctx.melds.length) {
    // 九蓮宝燈: 1種類で 1112345678999 + 1枚
    const suit = suitOf(ctx.winTile);
    if (suit < 3 && all.every((k) => suitOf(k) === suit)) {
      const n = Array.from({ length: 9 }, (_, i) => c[suit * 9 + i]);
      const base = [3, 1, 1, 1, 1, 1, 1, 1, 3];
      if (n.every((x, i) => x >= base[i])) {
        const before = toCounts(ctx.concealed);
        const pure = base.every((x, i) => before[suit * 9 + i] === x);
        if (pure) add('純正九蓮宝燈', true); else add('九蓮宝燈');
      }
    }
  }
  return out;
}

function yakuList(shape, ctx, rules) {
  const out = [];
  const add = (name, han) => out.push({ name, han });
  const { all, closed } = ctx;
  const byClosed = (name, hanClosed, hanOpen) => add(name, closed ? hanClosed : hanOpen);

  // 状況で決まる役
  if (ctx.riichi === 2) add('ダブル立直', 2);
  else if (ctx.riichi === 1) add('立直', 1);
  if (ctx.riichi && ctx.ippatsu) add('一発', 1);
  if (closed && ctx.tsumo) add('門前清自摸和', 1);
  if (ctx.haitei && ctx.tsumo) add('海底摸月', 1);
  if (ctx.houtei && !ctx.tsumo) add('河底撈魚', 1);
  if (ctx.rinshan && ctx.tsumo) add('嶺上開花', 1);
  if (ctx.chankan && !ctx.tsumo) add('槍槓', 1);

  // 牌の種類だけで決まる役
  if ((closed || rules.kuitan) && !all.some(isYaochu)) add('断幺九', 1);
  const suits = new Set(all.filter((k) => !isHonor(k)).map(suitOf));
  const hasHonor = all.some(isHonor);
  if (suits.size === 1 && !hasHonor) byClosed('清一色', 6, 5);
  else if (suits.size === 1 && hasHonor) byClosed('混一色', 3, 2);
  if (all.every(isYaochu)) add('混老頭', 2); // 字一色・清老頭は役満なのでここには来ない

  if (shape.form === 'chiitoi') { add('七対子', 2); return out; }

  // 面子の組み合わせで決まる役
  const sets = shape.sets;
  const runs = sets.filter((s) => s.type === 'shuntsu');
  const trips = sets.filter((s) => s.type !== 'shuntsu');
  const hasRun = (k) => runs.some((s) => s.kind === k);
  const hasTrip = (k) => trips.some((s) => s.kind === k);

  if (closed && runs.length === 4 && shape.wait === 'ryanmen' && !isYakuhai(shape.pair, ctx)) add('平和', 1);

  if (closed) {
    const seen = new Map();
    for (const s of runs) seen.set(s.kind, (seen.get(s.kind) || 0) + 1);
    const peikou = [...seen.values()].reduce((s, n) => s + Math.floor(n / 2), 0);
    if (peikou === 2) add('二盃口', 3); else if (peikou === 1) add('一盃口', 1);
  }

  for (const s of trips) {
    if (isDragon(s.kind)) add(DRAGON_YAKU[s.kind], 1);
    if (s.kind === EAST + ctx.seatWind) add('自風 ' + WIND_NAMES[ctx.seatWind], 1);
    if (s.kind === EAST + ctx.roundWind) add('場風 ' + WIND_NAMES[ctx.roundWind], 1);
  }

  for (let n = 0; n < 9; n++) if ([0, 9, 18].every((b) => hasRun(b + n))) { byClosed('三色同順', 2, 1); break; }
  for (const b of [0, 9, 18]) if (hasRun(b) && hasRun(b + 3) && hasRun(b + 6)) { byClosed('一気通貫', 2, 1); break; }

  // 全帯: すべての面子と雀頭に么九牌が入る(順子が1つ以上あるとき)
  const setHasYaochu = (s) => (s.type === 'shuntsu' ? numOf(s.kind) === 1 || numOf(s.kind) === 7 : isYaochu(s.kind));
  if (runs.length && sets.every(setHasYaochu) && isYaochu(shape.pair)) {
    if (hasHonor) byClosed('混全帯幺九', 2, 1); else byClosed('純全帯幺九', 3, 2);
  }

  if (!runs.length) add('対々和', 2);
  if (sets.filter((s) => s.concealed).length === 3) add('三暗刻', 2);
  for (let n = 0; n < 9; n++) if ([0, 9, 18].every((b) => hasTrip(b + n))) { add('三色同刻', 2); break; }
  if (sets.filter((s) => s.type === 'kantsu').length === 3) add('三槓子', 2);
  if ([HAKU, HATSU, CHUN].filter(hasTrip).length === 2 && isDragon(shape.pair)) add('小三元', 2);

  // 状況役だけ(門前清自摸和・立直など)でも役はある。何もなければ役なし
  return out;
}

function isYakuhai(k, ctx) {
  return isDragon(k) || k === EAST + ctx.seatWind || k === EAST + ctx.roundWind;
}

// ---- 符 --------------------------------------------------------------------

function fu(shape, ctx, rules, yaku) {
  if (shape.form === 'chiitoi') return 25;
  const pinfu = yaku.some((y) => y.name === '平和');
  if (pinfu) return ctx.tsumo ? 20 : 30;
  let f = 20;
  if (ctx.closed && !ctx.tsumo) f += 10; // 門前のロン
  if (ctx.tsumo && (!ctx.rinshan || rules.rinshanTsumoFu)) f += 2;
  for (const s of shape.sets) {
    if (s.type === 'shuntsu') continue;
    let x = 2;
    if (isYaochu(s.kind)) x *= 2;
    if (s.concealed) x *= 2;
    if (s.type === 'kantsu') x *= 4;
    f += x;
  }
  const p = shape.pair;
  if (isDragon(p)) f += 2;
  else {
    const n = (p === EAST + ctx.seatWind ? 1 : 0) + (p === EAST + ctx.roundWind ? 1 : 0);
    f += n === 2 ? rules.renpuuPairFu : n * 2;
  }
  if (shape.wait === 'kanchan' || shape.wait === 'penchan' || shape.wait === 'tanki') f += 2;
  f = Math.ceil(f / 10) * 10;
  if (f === 20) f = 30; // 鳴いた平和の形(符がつかない)は30符
  return f;
}

// ---- 点数と支払い -------------------------------------------------------------

function finish(r, ctx, rules) {
  let base, limit = '';
  if (r.yakuman) { base = 8000 * r.yakuman; limit = '役満'; }
  else if (r.han >= 13 && rules.kazoeYakuman) { base = 8000; limit = '数え役満'; }
  else if (r.han >= 11) { base = 6000; limit = '三倍満'; }
  else if (r.han >= 8) { base = 4000; limit = '倍満'; }
  else if (r.han >= 6) { base = 3000; limit = '跳満'; }
  else {
    base = r.fu * 2 ** (r.han + 2);
    if (r.han >= 5 || base >= 2000 || (rules.kiriageMangan && base >= 1920)) { base = 2000; limit = '満貫'; }
  }
  // ツモは払う人ごとに本場の 1/3。三人打ちはいない北家の分を払わない(ツモ損)
  const perPayer = rules.honbaPoints / 3;
  const n = ctx.players === 3 ? 3 : 4;
  let payments, total;
  if (!ctx.tsumo) {
    const ron = ceil100(base * (ctx.dealer ? 6 : 4)) + rules.honbaPoints * ctx.honba;
    payments = { ron }; total = ron;
  } else if (ctx.dealer) {
    const child = ceil100(base * 2) + perPayer * ctx.honba;
    payments = { dealer: null, child }; total = child * (n - 1);
  } else {
    const dealer = ceil100(base * 2) + perPayer * ctx.honba;
    const child = ceil100(base) + perPayer * ctx.honba;
    payments = { dealer, child }; total = dealer + child * (n - 2);
  }
  total += 1000 * ctx.kyotaku;
  return {
    yaku: r.yaku, han: r.han, fu: r.fu, yakuman: r.yakuman, dora: r.dora,
    limit, base, payments, total, form: r.shape.form, wait: r.shape.wait,
  };
}

