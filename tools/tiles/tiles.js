const NUMK = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];
const HONOR = { E: '東', S: '南', W: '西', N: '北', P: '白', F: '發', C: '中' };
// 花牌: H1〜H4 が春夏秋冬、H5〜H8 が梅蘭菊竹。左上の小さな数字は対応する席(一 東・二 南・三 西・四 北)
const FLOWER = { H1: '春', H2: '夏', H3: '秋', H4: '冬', H5: '梅', H6: '蘭', H7: '菊', H8: '竹' };

const STYLES = {
  t1: {
    name: '伝統A 象牙と翡翠', kind: 'trad', depth: true,
    face: '#f5eedb', body: '#fffaf0', back: '#2d7a4f', edge: '#cbbf9f',
    ink: '#1b1b1b', red: '#c62828', green: '#1f7a45', teal: '#117a8b', blue: '#1e4f9c',
    font: "'Noto Serif JP', serif", weight: 900, fk: 'noto-serif-jp:900',
    pin: 'ring', sou: 'bamboo', bird: 'trad', haku: 'blank', onePin: 'ornate',
  },
  t2: {
    name: '伝統B 白磁と藍', kind: 'trad', depth: true,
    face: '#fbfaf6', body: '#ffffff', back: '#1f3b73', edge: '#cfd3da',
    ink: '#161616', red: '#d0262f', green: '#157347', teal: '#0e7488', blue: '#1d4f9e',
    font: "'Zen Old Mincho', serif", weight: 900, fk: 'zen-old-mincho:900',
    pin: 'ring', sou: 'bamboo', bird: 'trad', haku: 'frame', onePin: 'ornate',
  },
  t3: {
    name: '伝統C 古牌と筆', kind: 'trad', depth: true,
    face: '#efe1bd', body: '#f8edd2', back: '#9b6a34', edge: '#bfa676',
    ink: '#2a2118', red: '#b0281d', green: '#2f6b3c', teal: '#2a6b78', blue: '#2c4b7c',
    font: "'Yuji Syuku', serif", weight: 400, fk: 'yuji-syuku:400',
    pin: 'ring', sou: 'bamboo', bird: 'trad', haku: 'blank', onePin: 'ornate',
  },
  s1: {
    name: 'シンプルA フラット', kind: 'simple', depth: false,
    face: '#ffffff', edge: '#cfd5dc',
    ink: '#1f2328', red: '#e0362f', green: '#12935a', teal: '#0f8899', blue: '#2b6de0',
    font: "'Noto Sans JP', sans-serif", weight: 900, fk: 'noto-sans-jp:900',
    pin: 'dot', sou: 'barNode', bird: 'flat', haku: 'frame', onePin: 'flat',
  },
  s2: {
    name: 'シンプルB 数字インデックス', kind: 'simple', depth: false, index: true,
    face: '#ffffff', edge: '#cfd5dc',
    ink: '#1f2328', red: '#e0362f', green: '#12935a', teal: '#0f8899', blue: '#2b6de0',
    font: "'Noto Sans JP', sans-serif", weight: 900, fk: 'noto-sans-jp:900',
    pin: 'dot', sou: 'barNode', bird: 'flat', haku: 'frame', onePin: 'flat',
  },
  s3: {
    name: 'シンプルC 色分け', kind: 'simple', depth: false, tint: true,
    face: '#ffffff', edge: '#d6d6d2',
    tints: { m: ['#fff0ee', '#f2c3bd'], p: ['#edf3ff', '#c3d5f4'], s: ['#e8f5f6', '#bcdfe4'], z: ['#f5f5f2', '#d9d9d3'] },
    ink: '#20242a', red: '#e5483f', green: '#17a066', teal: '#1592a5', blue: '#3b7cf0',
    font: "'Zen Maru Gothic', sans-serif", weight: 900, fk: 'zen-maru-gothic:900',
    pin: 'solid', sou: 'bar', bird: 'flat', haku: 'frame', onePin: 'flat',
  },
};

const f = (n) => Math.round(n * 100) / 100;

function parse(id) {
  if (HONOR[id]) return { suit: 'z', n: 0, honor: id, red: false };
  if (FLOWER[id]) return { suit: 'f', n: Number(id[1]), flower: id, red: false };
  const d = Number(id[0]);
  return { suit: id[1], n: d === 0 ? 5 : d, red: d === 0 };
}

function frameGeom(st) {
  if (st.depth) return { cx: 32, cy: 41, box: { x: 8, y: 8, w: 48, h: 66 } };
  if (st.index) return { cx: 32, cy: 44, box: { x: 10, y: 27, w: 46, h: 55 } };
  return { cx: 32, cy: 44, box: { x: 8, y: 8, w: 48, h: 72 } };
}

function base(st, suit, faceOv) {
  if (st.depth && st.flatFace) return `<rect x="2" y="2" width="60" height="78" rx="7" fill="${faceOv || st.face}" stroke="${st.edge}" stroke-width="0.8"/>`;
  if (st.depth) {
    return `<rect x="2" y="8" width="60" height="78" rx="7" fill="${st.back}"/>` +
      `<rect x="2" y="5" width="60" height="78" rx="7" fill="${st.body}"/>` +
      `<rect x="2" y="2" width="60" height="78" rx="7" fill="${faceOv || st.face}" stroke="${st.edge}" stroke-width="0.8"/>`;
  }
  let face = st.face, edge = st.edge;
  if (st.tint) { const t = st.tints[suit] || st.tints.z; face = t[0]; edge = t[1]; }
  if (faceOv) face = faceOv;
  return `<rect x="1.5" y="1.5" width="61" height="85" rx="8" fill="${face}" stroke="${edge}" stroke-width="1.5"/>`;
}

function faceColor(st, suit) { return st.tint ? (st.tints[suit] || st.tints.z)[0] : st.face; }

let GLY = null;
function text(st, x, y, size, color, s, anchor = 'middle') {
  if (!GLY && typeof require !== 'undefined') GLY = require('./glyphs.json');
  const F = GLY && GLY[st.fk];
  if (F && F.glyphs[s]) {
    const g = F.glyphs[s], [x0, y0, x1, y1] = g.b, k = size / F.upm;
    const tx = x - ((x0 + x1) / 2) * k, ty = y + ((y0 + y1) / 2) * k;
    return `<path transform="translate(${f(tx)} ${f(ty)}) scale(${+k.toFixed(5)} ${-k.toFixed(5)})" fill="${color}" d="${g.d}"/>`;
  }
  return `<text x="${f(x)}" y="${f(y)}" font-family="${st.font}" font-weight="${st.weight}" font-size="${f(size)}" fill="${color}" text-anchor="${anchor}" dominant-baseline="central">${s}</text>`;
}

function pinCircle(st, fc, cx, cy, r, color) {
  if (st.pin === 'ring') {
    return `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r * 0.89)}" fill="${fc}" stroke="${color}" stroke-width="${f(r * 0.22)}"/>` +
      `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r * 0.5)}" fill="${color}"/>` +
      `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r * 0.2)}" fill="${fc}"/>`;
  }
  if (st.pin === 'dot') {
    return `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r)}" fill="${color}"/>` +
      `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r * 0.34)}" fill="${fc}"/>`;
  }
  return `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r)}" fill="${color}"/>`;
}

const PIN = {
  2: { p: [[0.5, 0.25], [0.5, 0.75]], r: 0.25, c: 'GB' },
  3: { p: [[0.24, 0.17], [0.5, 0.5], [0.76, 0.83]], r: 0.2, c: 'BRG' },
  4: { p: [[0.27, 0.27], [0.73, 0.27], [0.27, 0.73], [0.73, 0.73]], r: 0.21, c: 'BGGB' },
  5: { p: [[0.23, 0.19], [0.77, 0.19], [0.23, 0.81], [0.77, 0.81], [0.5, 0.5]], r: 0.19, c: 'BGGBR' },
  6: { p: [[0.28, 0.16], [0.72, 0.16], [0.28, 0.54], [0.72, 0.54], [0.28, 0.85], [0.72, 0.85]], r: 0.17, c: 'GGRRRR' },
  7: { p: [[0.2, 0.11], [0.5, 0.22], [0.8, 0.33], [0.28, 0.62], [0.72, 0.62], [0.28, 0.88], [0.72, 0.88]], r: 0.145, c: 'GGGRRRR' },
  8: { p: [[0.28, 0.12], [0.72, 0.12], [0.28, 0.375], [0.72, 0.375], [0.28, 0.625], [0.72, 0.625], [0.28, 0.88], [0.72, 0.88]], r: 0.15, c: 'BBBBBBBB' },
  9: { p: [[0.2, 0.15], [0.5, 0.15], [0.8, 0.15], [0.2, 0.5], [0.5, 0.5], [0.8, 0.5], [0.2, 0.85], [0.5, 0.85], [0.8, 0.85]], r: 0.145, c: 'BBBRRRGGG' },
};

function col(st, ch) { return ch === 'R' ? st.red : ch === 'G' ? (st.teal || st.green) : ch === 'B' ? st.blue : st.ink; }

function onePin(st, fc, cx, cy, R) {
  if (st.onePin === 'ornate') {
    const rb = R * 0.8, circ = 2 * Math.PI * rb, n = 16;
    return `<circle cx="${cx}" cy="${cy}" r="${f(R)}" fill="${fc}" stroke="${st.blue}" stroke-width="${f(R * 0.07)}"/>` +
      `<circle cx="${cx}" cy="${cy}" r="${f(rb)}" fill="none" stroke="${st.green}" stroke-width="${f(R * 0.13)}" stroke-linecap="round" stroke-dasharray="0 ${f(circ / n)}"/>` +
      `<circle cx="${cx}" cy="${cy}" r="${f(R * 0.6)}" fill="${st.red}"/>` +
      `<circle cx="${cx}" cy="${cy}" r="${f(R * 0.44)}" fill="${fc}"/>` +
      `<circle cx="${cx}" cy="${cy}" r="${f(R * 0.32)}" fill="${st.blue}"/>` +
      `<circle cx="${cx}" cy="${cy}" r="${f(R * 0.12)}" fill="${fc}"/>`;
  }
  return `<circle cx="${cx}" cy="${cy}" r="${f(R)}" fill="${st.red}"/>` +
    `<circle cx="${cx}" cy="${cy}" r="${f(R * 0.58)}" fill="${fc}"/>` +
    `<circle cx="${cx}" cy="${cy}" r="${f(R * 0.36)}" fill="${st.red}"/>`;
}

function pinzu(st, t, fc, box) {
  const { x, y, w, h } = box;
  if (t.n === 1) return onePin(st, fc, f(x + w / 2), f(y + h / 2), Math.min(w, h) * 0.47);
  const L = PIN[t.n];
  return L.p.map(([u, v], i) => pinCircle(st, fc, x + u * w, y + v * h, L.r * w, t.red ? st.red : col(st, L.c[i]))).join('');
}

function stick(st, fc, cx, cy, sw, sh, color, ang = 0) {
  const x = cx - sw / 2, y = cy - sh / 2;
  const rot = ang ? ` transform="rotate(${ang} ${f(cx)} ${f(cy)})"` : '';
  let s = `<rect x="${f(x)}" y="${f(y)}" width="${f(sw)}" height="${f(sh)}" rx="${f(sw * 0.45)}" fill="${color}"/>`;
  if (st.sou === 'bamboo') {
    s += `<line x1="${f(x)}" y1="${f(cy)}" x2="${f(x + sw)}" y2="${f(cy)}" stroke="${fc}" stroke-width="1"/>` +
      `<line x1="${f(cx)}" y1="${f(y + sw * 0.6)}" x2="${f(cx)}" y2="${f(cy - 1.6)}" stroke="${fc}" stroke-width="0.9" stroke-linecap="round" opacity="0.75"/>` +
      `<line x1="${f(cx)}" y1="${f(cy + 1.6)}" x2="${f(cx)}" y2="${f(y + sh - sw * 0.6)}" stroke="${fc}" stroke-width="0.9" stroke-linecap="round" opacity="0.75"/>`;
  } else if (st.sou === 'barNode') {
    s += `<line x1="${f(x)}" y1="${f(cy)}" x2="${f(x + sw)}" y2="${f(cy)}" stroke="${fc}" stroke-width="1.4"/>`;
  }
  return `<g${rot}>${s}</g>`;
}

function souzu(st, t, fc, box) {
  const { x, y, w, h } = box;
  if (t.n === 1) return bird(st, fc, box);
  const G = st.teal || st.green, R = st.red;
  const C = (c) => (t.red ? R : c);
  const sw = w * 0.16;
  const P = (u, v, sh, c, a = 0) => stick(st, fc, x + u * w, y + v * h, sw, sh * h, C(c), a);
  switch (t.n) {
    case 2: return P(0.5, 0.26, 0.42, G) + P(0.5, 0.74, 0.42, G);
    case 3: return P(0.5, 0.26, 0.42, G) + P(0.28, 0.74, 0.42, G) + P(0.72, 0.74, 0.42, G);
    case 4: return [[0.28, 0.26], [0.72, 0.26], [0.28, 0.74], [0.72, 0.74]].map(([u, v]) => P(u, v, 0.42, G)).join('');
    case 5: return [[0.2, 0.26], [0.8, 0.26], [0.2, 0.74], [0.8, 0.74]].map(([u, v]) => P(u, v, 0.42, G)).join('') + P(0.5, 0.5, 0.42, R);
    case 6: return [0.2, 0.5, 0.8].flatMap((u) => [P(u, 0.26, 0.42, G), P(u, 0.74, 0.42, G)]).join('');
    case 7: return P(0.5, 0.16, 0.28, R) + [0.2, 0.5, 0.8].flatMap((u) => [P(u, 0.5, 0.28, G), P(u, 0.84, 0.28, G)]).join('');
    case 8: {
      const xs = [0.11, 0.37, 0.63, 0.89];
      const top = [0, 18, -18, 0], bot = [0, -18, 18, 0];
      return xs.map((u, i) => P(u, 0.26, 0.42, G, top[i])).join('') + xs.map((u, i) => P(u, 0.74, 0.42, G, bot[i])).join('');
    }
    case 9: return [0.2, 0.5, 0.8].flatMap((u) => [0.16, 0.5, 0.84].map((v) => P(u, v, 0.28, u === 0.5 ? R : G))).join('');
  }
  return '';
}

function bird(st, fc, box) {
  const sx = box.w / 48, sy = box.h / 66, s = Math.min(sx, sy);
  const ox = box.x + (box.w - 48 * s) / 2, oy = box.y + (box.h - 66 * s) / 2;
  const g = st.green, b = st.blue, r = st.red;
  let body;
  if (st.bird === 'trad') {
    body = `<path d="M17 41 Q3 31 5 11 Q13 25 22 36 Z" fill="${b}"/>` +
      `<path d="M17 43 Q1 45 1 26 Q11 36 22 39 Z" fill="${g}"/>` +
      `<path d="M19 45 Q8 56 3 47 Q13 47 22 42 Z" fill="${r}"/>` +
      `<line x1="24" y1="48" x2="21" y2="60" stroke="${r}" stroke-width="1.8" stroke-linecap="round"/>` +
      `<line x1="29" y1="48" x2="31" y2="60" stroke="${r}" stroke-width="1.8" stroke-linecap="round"/>` +
      `<path d="M17 60 L25 60 M27 60 L35 60" stroke="${r}" stroke-width="1.6" stroke-linecap="round"/>` +
      `<ellipse cx="26" cy="40" rx="11.5" ry="9.5" fill="${g}"/>` +
      `<path d="M29 35 Q29 26 33 22 L39 25 Q37 31 35 37 Z" fill="${g}"/>` +
      `<path d="M19 38 Q27 31 35 39 Q28 47 19 42 Z" fill="${b}"/>` +
      `<circle cx="34.5" cy="21" r="6" fill="${g}"/>` +
      `<circle cx="36" cy="20" r="1.6" fill="${fc}"/><circle cx="36.3" cy="20" r="0.8" fill="${st.ink}"/>` +
      `<path d="M40 20 L46 22.5 L40 24.5 Z" fill="${r}"/>` +
      `<path d="M32 15.5 L30 9 M34.5 15 L35 8.5 M37 16 L40 10" stroke="${g}" stroke-width="1.2" stroke-linecap="round"/>` +
      `<circle cx="30" cy="9" r="1.4" fill="${r}"/><circle cx="35" cy="8.5" r="1.4" fill="${b}"/><circle cx="40" cy="10" r="1.4" fill="${r}"/>`;
  } else {
    body = `<path d="M5 30 L21 40 L7 51 Z" fill="${r}"/>` +
      `<line x1="23" y1="50" x2="23" y2="60" stroke="${r}" stroke-width="2.4" stroke-linecap="round"/>` +
      `<line x1="30" y1="50" x2="30" y2="60" stroke="${r}" stroke-width="2.4" stroke-linecap="round"/>` +
      `<circle cx="26.5" cy="40" r="12.5" fill="${g}"/>` +
      `<path d="M18 40 A8.5 8.5 0 0 0 35 40 Z" fill="${b}"/>` +
      `<circle cx="34" cy="22" r="7.5" fill="${g}"/>` +
      `<circle cx="36.2" cy="20.8" r="1.8" fill="${fc}"/>` +
      `<path d="M41 20 L47 23 L41 26 Z" fill="${r}"/>`;
  }
  return `<g transform="translate(${f(ox)} ${f(oy)}) scale(${f(s)})">${body}</g>`;
}

function manzu(st, t, box) {
  const { x, y, w, h } = box;
  const c1 = t.red ? st.red : st.ink;
  const cx = x + w / 2;
  const k = st.index ? 0.92 : 1;
  return text(st, cx, y + h * 0.27, Math.min(h * 0.42, w * 0.64) * k, c1, NUMK[t.n - 1]) +
    text(st, cx, y + h * 0.74, Math.min(h * 0.46, w * 0.7) * k, st.red, '萬');
}

function honor(st, t, fc, cx, cy, box) {
  const ch = HONOR[t.honor];
  if (t.honor === 'P') {
    if (st.haku === 'blank') return '';
    const inset = 5;
    return `<rect x="${box.x + inset}" y="${box.y + inset + 2}" width="${box.w - inset * 2}" height="${box.h - inset * 2 - 4}" rx="4" fill="none" stroke="${st.blue}" stroke-width="2.6"/>`;
  }
  const color = t.honor === 'F' ? st.green : t.honor === 'C' ? st.red : st.ink;
  const size = Math.min(box.h * 0.68, box.w * 0.96);
  return text(st, cx, cy + (st.depth ? 0 : 0), size, color, ch);
}

// 花牌。st.flower で描き方を選ぶ。どちらも肩の位置は昔からの決まりに合わせる
//   季節(春夏秋冬): 左肩に数字。四君子(梅蘭菊竹): 右肩に数字(数字は対応する席: 1 東・2 南・3 西・4 北)
//   'pict'  … A: 中央に絵柄(オリジナル)、季節は右肩・四君子は左肩に名前
//   'kanji' … B: 中央に大きな名前の字
function flower(st, t, cx, cy, box) {
  const season = t.n <= 4;
  const num = String((t.n - 1) % 4 + 1);
  const nameColor = season ? st.ink : (st.teal || st.green);
  const numColor = season ? st.red : (st.teal || st.green);
  const L = { x: box.x + 5, y: box.y + 7 }, R = { x: box.x + box.w - 5, y: box.y + 7 };
  const numAt = season ? L : R;
  let out = text(st, numAt.x, numAt.y, 11, numColor, num);
  if (st.flower === 'pict') {
    const nameAt = season ? R : L;
    out += text(st, nameAt.x, nameAt.y + 0.5, 10.5, nameColor, FLOWER[t.flower]);
    out += `<g transform="translate(${f(cx)} ${f(box.y + box.h * 0.6)})">${FLOWER_ART[t.flower](st)}</g>`;
  } else {
    const size = Math.min(box.h * 0.62, box.w * 0.86);
    out += text(st, cx, cy + box.h * 0.06, size, nameColor, FLOWER[t.flower]);
  }
  return out;
}

// ---- 花牌の絵柄(A)。原点が絵の中心、幅およそ44・高さ50 ----
const leafPath = (len, wid) => `M0 0 Q${f(len * 0.45)} ${f(-wid)} ${f(len)} 0 Q${f(len * 0.45)} ${f(wid)} 0 0 Z`;
const leaf = (x, y, len, wid, deg, color) => `<path transform="translate(${f(x)} ${f(y)}) rotate(${deg})" d="${leafPath(len, wid)}" fill="${color}"/>`;
function blossom(x, y, r, petal, center) {
  let o = '';
  for (let i = 0; i < 5; i++) {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / 5;
    o += `<circle cx="${f(x + Math.cos(a) * r * 0.62)}" cy="${f(y + Math.sin(a) * r * 0.62)}" r="${f(r * 0.4)}" fill="${petal}"/>`;
  }
  return o + `<circle cx="${f(x)}" cy="${f(y)}" r="${f(r * 0.24)}" fill="${center}"/>`;
}
const LEAF_GREEN = '#2f6b3c';
const FLOWER_ART = {
  // 梅: 斜めの枝と五弁の花
  H5: (st) =>
    `<path d="M-19 24 C-12 12 -6 5 2 -3 S13 -17 19 -23" fill="none" stroke="${st.ink}" stroke-width="3.2" stroke-linecap="round"/>` +
    `<path d="M-2 1 C-8 -3 -12 -9 -13 -15" fill="none" stroke="${st.ink}" stroke-width="1.9" stroke-linecap="round"/>` +
    blossom(5, -5, 12, st.red, st.ink) + blossom(-12, -16, 9, st.red, st.ink) + blossom(16, -20, 7, st.red, st.ink) +
    `<circle cx="-6" cy="9" r="2.2" fill="${st.red}"/>`,
  // 蘭: 根元から伸びる細長い葉と、一輪の花
  H6: (st) =>
    [['M0 24 C-8 6 -18 -6 -22 -14', 2.2], ['M0 24 C-2 2 2 -12 12 -22', 2.0], ['M0 24 C8 10 18 4 24 2', 2.0], ['M0 24 C-6 12 -10 8 -16 8', 1.6]]
      .map(([d, w]) => `<path d="${d}" fill="none" stroke="${LEAF_GREEN}" stroke-width="${w}" stroke-linecap="round"/>`).join('') +
    `<path d="M1 20 C2 8 -2 -2 -4 -10" fill="none" stroke="${st.ink}" stroke-width="1.1"/>` +
    [[-90, 7], [-20, 6.5], [-160, 6.5], [40, 4.5], [140, 4.5]].map(([deg, len]) => leaf(-4, -12, len, 2.6, deg, st.red)).join('') +
    `<circle cx="-4" cy="-12" r="1.6" fill="${st.ink}"/>`,
  // 菊: 細い花びらを放射状に並べた花と、茎と葉
  H7: (st) => {
    let o = `<path d="M0 6 L0 25" stroke="${LEAF_GREEN}" stroke-width="2"/>` + leaf(0, 16, 13, 4, -20, LEAF_GREEN) + leaf(0, 20, 12, 4, 200, LEAF_GREEN);
    for (let i = 0; i < 18; i++) o += `<ellipse cx="0" cy="-15" rx="1.9" ry="7.5" fill="${st.red}" transform="rotate(${i * 20} 0 -7)"/>`;
    for (let i = 0; i < 10; i++) o += `<ellipse cx="0" cy="-11.5" rx="1.4" ry="4" fill="${st.ink}" transform="rotate(${i * 36 + 18} 0 -7)"/>`;
    return o + `<circle cx="0" cy="-7" r="2.4" fill="${st.red}"/>`;
  },
  // 竹: 節のある2本の幹と、先の尖った葉
  H8: (st) => {
    const c = st.teal || st.green;
    let o = `<rect x="-11" y="-24" width="5.5" height="49" rx="2.5" fill="${c}"/><rect x="3" y="-14" width="4.6" height="39" rx="2.2" fill="${c}"/>`;
    for (const y of [-10, 4, 18]) o += `<rect x="-12" y="${y}" width="7.5" height="1.6" rx="0.8" fill="${st.ink}"/>`;
    for (const y of [-2, 12]) o += `<rect x="2" y="${y}" width="6.6" height="1.5" rx="0.75" fill="${st.ink}"/>`;
    return o + leaf(-6, -16, 14, 2.8, 200, LEAF_GREEN) + leaf(-6, -16, 15, 2.8, 235, LEAF_GREEN) + leaf(-6, -16, 13, 2.6, 165, LEAF_GREEN) +
      leaf(7, -4, 15, 2.8, -20, LEAF_GREEN) + leaf(7, -4, 13, 2.6, 15, LEAF_GREEN) + leaf(7, -4, 12, 2.4, -55, LEAF_GREEN);
  },
  // 春: 蝶と若草
  H1: (st) => {
    const c = st.teal || st.green;
    return `<ellipse cx="-8" cy="-10" rx="9" ry="7" fill="${st.red}" transform="rotate(-25 -8 -10)"/>` +
      `<ellipse cx="8" cy="-10" rx="9" ry="7" fill="${st.red}" transform="rotate(25 8 -10)"/>` +
      `<ellipse cx="-6.5" cy="3" rx="6" ry="5" fill="${c}" transform="rotate(20 -6.5 3)"/>` +
      `<ellipse cx="6.5" cy="3" rx="6" ry="5" fill="${c}" transform="rotate(-20 6.5 3)"/>` +
      `<ellipse cx="0" cy="-3" rx="1.7" ry="10" fill="${st.ink}"/>` +
      `<path d="M-1 -12 C-3 -18 -6 -20 -9 -21 M1 -12 C3 -18 6 -20 9 -21" fill="none" stroke="${st.ink}" stroke-width="1.1" stroke-linecap="round"/>` +
      [[-14, 24, -100, 9], [-10, 24, -70, 8], [10, 24, -110, 8], [14, 24, -80, 9]].map(([x, y, d, l]) => leaf(x, y, l, 1.6, d, LEAF_GREEN)).join('');
  },
  // 夏: 蓮の花と葉
  H2: (st) =>
    `<ellipse cx="0" cy="19" rx="20" ry="5" fill="${LEAF_GREEN}"/><path d="M0 19 L-12 16 M0 19 L12 16 M0 19 L0 15" stroke="#faf6ea" stroke-width="0.8"/>` +
    `<path d="M0 14 L0 2" stroke="${LEAF_GREEN}" stroke-width="1.8"/>` +
    [[-72, 18], [-108, 18], [-38, 16], [-142, 16], [-8, 12], [-172, 12]].map(([deg, len]) => leaf(0, 6, len, 6, deg, st.red)).join('') +
    leaf(0, 6, 21, 6.4, -90, st.red),
  // 秋: 紅葉と月
  H3: (st) => {
    let o = `<circle cx="13" cy="-17" r="7.5" fill="none" stroke="${st.ink}" stroke-width="1.4"/>`;
    const lobes = [[-90, 20], [-45, 16], [-135, 16], [-5, 13], [-175, 13], [35, 8], [145, 8]];
    o += lobes.map(([deg, len]) => leaf(-4, 6, len, 4.6, deg, st.red)).join('');
    o += `<path d="M-4 6 L1 22" stroke="${st.red}" stroke-width="1.6"/>`;
    return o + [[-90, 7], [-30, 6], [-150, 6], [20, 4], [160, 4]].map(([deg, len]) => leaf(14, 17, len, 2, deg, st.teal || st.green)).join('');
  },
  // 冬: 雪の結晶
  H4: (st) => {
    const c = st.teal || st.green;
    const arm = (x, y, r, w) => {
      let o = '';
      for (let i = 0; i < 6; i++) {
        const a = (i * Math.PI) / 3, ex = x + Math.cos(a) * r, ey = y + Math.sin(a) * r;
        o += `<line x1="${f(x)}" y1="${f(y)}" x2="${f(ex)}" y2="${f(ey)}" stroke="${c}" stroke-width="${w}" stroke-linecap="round"/>`;
        for (const k of [0.45, 0.72]) {
          const bx = x + Math.cos(a) * r * k, by = y + Math.sin(a) * r * k, l = r * (k === 0.45 ? 0.32 : 0.22);
          for (const s of [-1, 1]) o += `<line x1="${f(bx)}" y1="${f(by)}" x2="${f(bx + Math.cos(a + s * 0.8) * l)}" y2="${f(by + Math.sin(a + s * 0.8) * l)}" stroke="${c}" stroke-width="${w * 0.75}" stroke-linecap="round"/>`;
        }
      }
      return o + `<circle cx="${f(x)}" cy="${f(y)}" r="${f(w * 0.9)}" fill="${st.ink}"/>`;
    };
    return arm(-2, -3, 17, 2.2) + arm(14, 18, 5, 1.1) + arm(-15, 19, 4, 1);
  },
};

const GOLD = '#f0c860';
function starPath(cx, cy, R) {
  const pts = [];
  for (let i = 0; i < 10; i++) {
    const r = i % 2 ? R * 0.45 : R, a = -Math.PI / 2 + i * Math.PI / 5;
    pts.push(f(cx + r * Math.cos(a)) + ' ' + f(cy + r * Math.sin(a)));
  }
  return 'M' + pts.join(' L') + ' Z';
}
function tileInner(styleKey, id, mark = '') {
  const st = STYLES[styleKey];
  const t = parse(id);
  const useTint = t.red && mark.includes('tint');
  const useStar = t.red && mark.includes('star');
  const useFrame = t.red && mark.includes('frame');
  const fc = useTint ? GOLD : faceColor(st, t.suit);
  const g = frameGeom(st);
  let box = g.box, cx = g.cx, cy = g.cy;
  let inner = '';
  if (st.index && t.suit !== 'z') {
    const c = t.suit === 'm' ? st.red : t.suit === 'p' ? st.blue : (st.teal || st.green);
    inner += text(st, 13, 15.5, 21, t.red ? st.red : c, String(t.n));
  }
  if (st.index && t.suit === 'z') { box = { x: 8, y: 8, w: 48, h: 72 }; }
  if (t.suit === 'm') inner += manzu(st, t, box);
  else if (t.suit === 'p') inner += pinzu(st, t, fc, box);
  else if (t.suit === 's') inner += souzu(st, t, fc, box);
  else if (t.suit === 'f') inner += flower(st, t, cx, cy, box);
  else inner += honor(st, t, fc, cx, cy, box);
  if (useStar) {
    const ax = 8, ay = st.depth ? 76 : 82;
    inner = `<g transform="translate(${ax} ${ay}) scale(0.8) translate(${-ax} ${-ay})">${inner}</g>`;
    inner += `<circle cx="52" cy="13" r="8.5" fill="${st.ink}"/><path d="${starPath(52, 13.4, 6.2)}" fill="#ffffff"/>`;
  }
  if (useFrame) {
    inner += st.depth
      ? `<rect x="4.6" y="4.6" width="54.8" height="72.8" rx="5" fill="none" stroke="${st.ink}" stroke-width="3.2"/>`
      : `<rect x="4.4" y="4.4" width="55.2" height="79.2" rx="6" fill="none" stroke="${st.ink}" stroke-width="3.2"/>`;
  }
  return base(st, t.suit, useTint ? GOLD : null) + inner;
}
function tileSVG(styleKey, id, mark = '') {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 88">${tileInner(styleKey, id, mark)}</svg>`;
}

const ALL_IDS = [
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => n + 'm'),
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => n + 'p'),
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => n + 's'),
  'E', 'S', 'W', 'N', 'P', 'F', 'C', '0m', '0p', '0s',
  'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'H7', 'H8',
];

if (typeof module !== 'undefined') module.exports = { STYLES, tileSVG, tileInner, ALL_IDS, FLOWER };
