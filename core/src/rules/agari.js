// 和了の形・待ち牌・向聴数。
// 手は「種類ごとの枚数」の配列(長さ34)で扱う。鳴いた面子は含めない。
import { KIND_COUNT, isYaochu } from './tiles.js';

export function toCounts(kinds) {
  const c = new Array(KIND_COUNT).fill(0);
  for (const k of kinds) c[k]++;
  return c;
}
const total = (c) => c.reduce((s, n) => s + n, 0);
const canRun = (k) => k < 27 && k % 9 <= 6; // k, k+1, k+2 で順子になれる

// 面子と雀頭への分け方をすべて返す。手の枚数は 3n+2。
// 例: 111222333m は「刻子3つ」と「順子3つ」の2通り。
// 戻り値: [{ pair: 種類, groups: [{ type: 'shuntsu' | 'koutsu', kind }] }]
export function decompose(counts) {
  const c = counts.slice();
  const out = [];
  if (total(c) % 3 !== 2) return out;
  const groups = [];
  // いちばん小さい牌から順に、刻子か順子として取り除いていく。
  // 常に一番小さい牌から取るので、同じ分け方が二度出ることはない。
  const walk = (from, pair) => {
    let k = from;
    while (k < KIND_COUNT && c[k] === 0) k++;
    if (k === KIND_COUNT) { out.push({ pair, groups: groups.slice() }); return; }
    if (c[k] >= 3) {
      c[k] -= 3; groups.push({ type: 'koutsu', kind: k });
      walk(k, pair);
      groups.pop(); c[k] += 3;
    }
    if (canRun(k) && c[k + 1] && c[k + 2]) {
      c[k]--; c[k + 1]--; c[k + 2]--; groups.push({ type: 'shuntsu', kind: k });
      walk(k, pair);
      groups.pop(); c[k]++; c[k + 1]++; c[k + 2]++;
    }
  };
  for (let p = 0; p < KIND_COUNT; p++) {
    if (c[p] < 2) continue;
    c[p] -= 2; walk(0, p); c[p] += 2;
  }
  return out;
}

// 七対子: 違う種類の対子が7つ(同じ牌4枚は2組と数えない)
export function isChiitoi(c) {
  return total(c) === 14 && c.filter((n) => n === 2).length === 7;
}

// 国士無双: 么九牌13種がすべてあり、どれか1種が2枚
export const YAOCHU = Array.from({ length: KIND_COUNT }, (_, k) => k).filter(isYaochu);
export function isKokushi(c) {
  return total(c) === 14 && YAOCHU.every((k) => c[k] >= 1) && YAOCHU.some((k) => c[k] === 2);
}

export function isAgari(c) {
  return decompose(c).length > 0 || isChiitoi(c) || isKokushi(c);
}

// 待ち牌(手の枚数は 3n+1)。4枚とも手にある牌は待ちにならない。
export function waits(c) {
  const out = [];
  const d = c.slice();
  for (let k = 0; k < KIND_COUNT; k++) {
    if (d[k] >= 4) continue;
    d[k]++;
    if (isAgari(d)) out.push(k);
    d[k]--;
  }
  return out;
}

// 向聴数: あと何枚入れ替えれば聴牌か。聴牌は 0、和了形は −1。
// 手の枚数から鳴いた数を逆算する(13枚なら鳴きなし、10枚なら1つ鳴いている)。
export function shanten(c) {
  const n = total(c);
  const called = 4 - Math.floor(n / 3);
  let best = normalShanten(c, called);
  if (called === 0) best = Math.min(best, chiitoiShanten(c), kokushiShanten(c));
  return best;
}

function chiitoiShanten(c) {
  const pairs = c.filter((n) => n >= 2).length;
  const kinds = c.filter((n) => n >= 1).length;
  return 6 - pairs + Math.max(0, 7 - kinds);
}

function kokushiShanten(c) {
  const have = YAOCHU.filter((k) => c[k] >= 1).length;
  return 13 - have - (YAOCHU.some((k) => c[k] >= 2) ? 1 : 0);
}

// 面子・搭子(あと1枚で面子になる2枚)・雀頭の数から数える。
// 向聴数 = 8 − 2×面子 − 搭子 − 雀頭(面子と搭子は合わせて4つまで)
// 萬子・筒子・索子・字牌は互いに面子を作らないので、色ごとに「取りうる (面子, 搭子, 雀頭) の組」を
// 求めて覚えておき、最後に組み合わせる。
function normalShanten(c, called) {
  const slots = 4 - called;
  let acc = [[0, 0, 0]];
  for (let s = 0; s < 4; s++) {
    const part = suitOptions(c, s * 9, s === 3 ? 7 : 9, s === 3);
    const next = new Map();
    for (const [m1, t1, p1] of acc) for (const [m2, t2, p2] of part) {
      if (p1 + p2 > 1) continue;
      const m = Math.min(m1 + m2, slots), t = Math.min(t1 + t2, slots), p = p1 + p2;
      next.set(m * 100 + t * 10 + p, [m, t, p]);
    }
    acc = [...next.values()];
  }
  let best = 8;
  for (const [m, t, p] of acc) best = Math.min(best, 8 - 2 * (m + called) - Math.min(t, slots - m) - p);
  return best;
}

const SUIT_CACHE = new Map();
function suitOptions(counts, base, len, honor) {
  let key = 0;
  for (let i = 0; i < len; i++) key = key * 5 + counts[base + i];
  if (honor) key += 5 ** 9; // 数牌の並び(5^9 未満)と重ならないようにする
  let hit = SUIT_CACHE.get(key);
  if (hit) return hit;
  const c = counts.slice(base, base + len);
  const found = new Map();
  const walk = (k, m, t, p) => {
    while (k < len && c[k] === 0) k++;
    if (k === len) { found.set(m * 100 + t * 10 + p, [m, t, p]); return; }
    const take = (ks, dm, dt, dp) => { for (const x of ks) c[x]--; walk(k, m + dm, t + dt, p + dp); for (const x of ks) c[x]++; };
    if (c[k] >= 3) take([k, k, k], 1, 0, 0);
    if (!honor && k <= len - 3 && c[k + 1] && c[k + 2]) take([k, k + 1, k + 2], 1, 0, 0);
    if (c[k] >= 2) { if (!p) take([k, k], 0, 0, 1); take([k, k], 0, 1, 0); }
    if (!honor) {
      if (k <= len - 2 && c[k + 1]) take([k, k + 1], 0, 1, 0);
      if (k <= len - 3 && c[k + 2]) take([k, k + 2], 0, 1, 0);
    }
    take([k], 0, 0, 0); // 浮き牌
  };
  walk(0, 0, 0, 0);
  // ほかの組より面子・搭子・雀頭のどれも多くない組は捨てる
  const all = [...found.values()];
  hit = all.filter((a) => !all.some((b) => b !== a && b[0] >= a[0] && b[1] >= a[1] && b[2] >= a[2] && (b[0] > a[0] || b[1] > a[1] || b[2] > a[2])));
  SUIT_CACHE.set(key, hit);
  return hit;
}
