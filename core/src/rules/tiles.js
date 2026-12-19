// 牌の番号と表記。
// 山の番号(id)は 0〜135 で、暗号の TILE_POINTS と同じ番号。id ÷ 4 が牌の種類(kind)。
// 花牌は 136〜143(春夏秋冬梅蘭菊竹)で、種類は 34〜41。花牌は抜いてしまうので、手の数え方(34種)には入らない。
// 種類は 0〜8 萬子、9〜17 筒子、18〜26 索子、27〜33 東南西北白發中。
// 各「5」の0枚目(id % 4 === 0)が赤ドラ。

export const KIND_COUNT = 34;
export const MAN = 0, PIN = 9, SOU = 18, EAST = 27, SOUTH = 28, WEST = 29, NORTH = 30, HAKU = 31, HATSU = 32, CHUN = 33;
export const HONOR_NAMES = ['東', '南', '西', '北', '白', '發', '中'];

export const FLOWER_BASE = 136;
export const FLOWER_NAMES = ['春', '夏', '秋', '冬', '梅', '蘭', '菊', '竹'];
export const isFlower = (id) => id >= FLOWER_BASE;
// 花牌に対応する席(春・梅は東、夏・蘭は南…)
export const flowerSeatWind = (id) => (id - FLOWER_BASE) % 4;
export const kindOf = (id) => (id < FLOWER_BASE ? id >> 2 : 34 + (id - FLOWER_BASE));
export const isRed = (id) => (id & 3) === 0 && isFive(id >> 2);
export const isFive = (k) => k < 27 && k % 9 === 4;
export const isHonor = (k) => k >= 27;
export const isWind = (k) => k >= EAST && k <= NORTH;
export const isDragon = (k) => k >= HAKU;
export const isTerminal = (k) => k < 27 && (k % 9 === 0 || k % 9 === 8);
export const isYaochu = (k) => isHonor(k) || isTerminal(k); // 么九牌(1・9・字牌)
export const suitOf = (k) => (k < 27 ? Math.floor(k / 9) : 3); // 0 萬 1 筒 2 索 3 字
export const numOf = (k) => (k % 9) + 1; // 数牌の数字

// 三人打ちの牌(108枚): 萬子の2〜8(種類1〜7、番号4〜31)を抜いたもの。赤ドラは5筒と5索の1枚ずつになる
export const SANMA_TILES = Object.freeze(Array.from({ length: 136 }, (_, i) => i).filter((i) => i < 4 || i >= 32));
// 人数(rules.players)。省略は4人
export const playersOf = (rules) => (rules?.players === 3 ? 3 : 4);

// ドラ表示牌の次の牌がドラ。9 の次は 1、北の次は東、中の次は白。
// 三人打ち(sanma)では萬子は1と9だけなので、1萬の次は9萬、9萬の次は1萬
export function doraOf(k, sanma = false) {
  if (sanma && k < 9) return k === 0 ? 8 : 0;
  if (k < 27) return k - (k % 9) + ((k % 9) + 1) % 9;
  if (k <= NORTH) return EAST + ((k - EAST + 1) % 4);
  return HAKU + ((k - HAKU + 1) % 3);
}

export function kindName(k) {
  if (k >= 34) return FLOWER_NAMES[k - 34];
  if (k >= 27) return HONOR_NAMES[k - 27];
  return numOf(k) + 'mps'[suitOf(k)];
}

// テストやログ用の表記を読む。'123m0p東南' のように、数字の後に m/p/s/z を付ける。
// 0 は赤い5。字牌は 1z〜7z か漢字(東南西北白發中)で書ける。
function parse(str) {
  const out = []; let digits = [];
  for (const ch of str) {
    if (/\s/.test(ch)) continue;
    if (ch >= '0' && ch <= '9') { digits.push(+ch); continue; }
    const fl = FLOWER_NAMES.indexOf(ch);
    if (fl >= 0) { if (digits.length) throw new Error('数字のあとに花牌: ' + str); out.push({ kind: 34 + fl, red: false }); continue; }
    const h = HONOR_NAMES.indexOf(ch);
    if (h >= 0) { if (digits.length) throw new Error('数字のあとに字牌: ' + str); out.push({ kind: EAST + h, red: false }); continue; }
    const base = { m: MAN, p: PIN, s: SOU, z: EAST }[ch];
    if (base === undefined) throw new Error('読めない文字: ' + ch);
    if (!digits.length) throw new Error('数字がない: ' + str);
    for (const d of digits) {
      if (ch === 'z') { if (d < 1 || d > 7) throw new Error('字牌は1〜7: ' + str); out.push({ kind: base + d - 1, red: false }); }
      else out.push(d === 0 ? { kind: base + 4, red: true } : { kind: base + d - 1, red: false });
    }
    digits = [];
  }
  if (digits.length) throw new Error('m/p/s/z が足りない: ' + str);
  return out;
}

// 1枚ずつ { kind, red } の形で返す
export const parseTileSpecs = (str) => parse(str);

export function parseKinds(str) {
  const ts = parse(str);
  return { kinds: ts.map((t) => t.kind), aka: ts.filter((t) => t.red).length };
}

// 表記を山の番号(id)の列にする。赤い5は0枚目、普通の5は1〜3枚目、ほかは0枚目から順に使う。
export function parseTiles(str) {
  const ts = parse(str);
  const used = new Set();
  const pick = (k, copies) => { if (k >= 34) { const id = FLOWER_BASE + k - 34; if (used.has(id)) throw new Error('同じ花牌が2枚: ' + kindName(k)); used.add(id); return id; } for (const c of copies) if (!used.has(k * 4 + c)) { used.add(k * 4 + c); return k * 4 + c; } throw new Error('同じ牌が多すぎる: ' + kindName(k)); };
  // 赤を先に割り当ててから、残りを割り当てる
  const ids = ts.map((t) => (t.red ? pick(t.kind, [0]) : -1));
  return ts.map((t, i) => (t.red ? ids[i] : pick(t.kind, isFive(t.kind) ? [1, 2, 3] : [0, 1, 2, 3])));
}
