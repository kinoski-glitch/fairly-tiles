// 練習卓: 人1人と CPU 3人で半荘(または東風戦)を打つ画面。
// 卓(進行役)と CPU は同じ端末で動くが、人の画面も CPU も通信の形式(JSON)だけで卓とつながる。
// 画面は届いた出来事から卓の様子(TableView)を組み立てて描くだけで、山や他人の手牌には触れない。
import { playMatch, createLocalLink, attachCpu, TableView, DEFAULT_GAME_RULES, UMA, UMA3, UMA_LABEL, SANMA_RULES, makeRecord, totals, toCsv, yakuCsv } from '../../core/src/game/index.js';
import { kindOf, isRed, doraOf, numOf, suitOf, isFlower, FLOWER_NAMES, FLOWER_BASE, playersOf } from '../../core/src/rules/tiles.js';
import ATLAS from 'atlas';
import { sfx, say, speak, keyOfName, unlock, setSoundEnabled, setVoices, voiceCredits, voicePacks, defaultVoices, setSeatVoices, hasNarrator } from './sound.js';
import VOICES from 'voices';
import { createOnline, roomFromHash, cleanName } from './online.js';
import { createAccount } from './account.js';
import { ICONS, iconEl, iconIndex } from './icons.js';
import { randomInt } from '../../core/src/random.js';
import { createReplay, replayFromUrl, replayUrl } from './replay.js';
setVoices(VOICES);
// サーバーから配るページ(オンラインの部屋が使える)か、claude.ai の試作ページ(練習卓だけ)か
const SITE = typeof __SITE__ !== 'undefined' && __SITE__;
// iPhone・iPad のブラウザ(ホーム画面のアプリでないとき)。Safari も Chrome も全画面にできないので、
// ページを少し縦に長くして、上にスワイプするとブラウザのバーが小さくなるようにする(卓は画面に固定。設計書「全画面(スマホ)」)
const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const STANDALONE = navigator.standalone === true || matchMedia('(display-mode: fullscreen), (display-mode: standalone)').matches;
const IOS_BROWSER = SITE && IOS && !STANDALONE;
if (IOS_BROWSER) document.documentElement.classList.add('swipe');
const IOS_HINT = 'iPhone のブラウザでは、画面を上にスワイプすると上のバーが小さくなります。全画面で遊ぶには、共有ボタン(Chrome は右上か下のメニュー)から「ホーム画面に追加」して、ホーム画面のアイコンから開いてください。招待リンクは、アプリの中の「招待リンクを貼り付け」の欄に入れて入ります(ブラウザとアプリは別の端末として扱われます)。';

// ---- 舞台と投影 ----------------------------------------------------------------
const W = 844, H = 390;
const SIN = Math.SQRT1_2; // 卓の傾き45°
const K = 1.12; // 卓の 1mm あたりの px
const CX = 422, CY = 172; // 卓の中心の画面位置
const P = 112; // 中央パネルの一辺(mm)
const TW = 26, TH = 33.8; // 牌の幅と長さ(mm)
const RIVER_D = 3 * TH;
const TILE_RISE = 19 * SIN * K + 2; // 牌の厚み(19mm)が画面で上にはみ出す分(px)
const OPP = 0.8; // 相手の手牌と鳴いた牌の大きさ
const HAND_W = 38; // 自分の手牌1枚の幅(px)
const HAND_BASE = 384; // 自分の手牌の下端
const UP = ['e45_up0', 'e45_up90', 'e45_up180', 'e45_up270'];
const STAND = [null, 'e45_standRight', 'e45_standBack', 'e45_standLeft'];
const DOWN = ['e45_down0', 'e45_down90', 'e45_down0', 'e45_down90'];
const WIND = ['東', '南', '西', '北'];
const PRACTICE_NAMES = ['あなた', 'CPU 1', 'CPU 2', 'CPU 3'];
let NAMES = PRACTICE_NAMES.slice(); // 席ごとの名前(オンラインでは部屋の参加者の名前)
let SEAT_ICONS = [null, null, null, null]; // 席ごとのアイコンの番号
const CPU_ICONS = [20, 6, 23]; // 練習卓の CPU のアイコン(猫・雀・兎)

const $ = (id) => document.getElementById(id);
const stage = $('stage'), canvas = $('table'), ctx = canvas.getContext('2d');
const proj = (X, Y) => [CX + X * K, CY - Y * SIN * K];
// 各席の向きの座標(u: その人から見て右へ、v: 中央からその人の方へ)を卓の座標にする
function toTable(r, u, v) {
  switch (r) { case 0: return [u, -v]; case 1: return [v, u]; case 2: return [-u, v]; default: return [-v, -u]; }
}

// ---- 牌の画像 ------------------------------------------------------------------
const SETS = ATLAS.sprites.sets;
const IMG = {}, SHADOW = {}, DARK = {};
function loadImage(src) { return new Promise((ok, ng) => { const im = new Image(); im.onload = () => ok(im); im.onerror = ng; im.src = src; }); }
async function loadAtlas() {
  await Promise.all(Object.keys(SETS).map(async (name) => {
    IMG[name] = await loadImage(ATLAS.images[name]);
    SHADOW[name] = await loadImage(ATLAS.images[name + '-sh']);
  }));
}
// ツモ切りの牌や選べない牌は少し暗くする(明るさの差)。暗くした画像を作って覚えておく
function darkOf(set) {
  if (!DARK[set]) {
    const im = IMG[set], c = document.createElement('canvas');
    c.width = im.width; c.height = im.height;
    const g = c.getContext('2d');
    g.drawImage(im, 0, 0);
    g.globalCompositeOperation = 'source-atop';
    g.fillStyle = 'rgba(0,0,0,0.24)';
    g.fillRect(0, 0, c.width, c.height);
    DARK[set] = c;
  }
  return DARK[set];
}
export function spriteName(id) {
  if (isFlower(id)) return 'H' + (id - FLOWER_BASE + 1);
  const k = kindOf(id);
  if (k >= 27) return 'ESWNPFC'[k - 27];
  return (isRed(id) ? '0' : String(numOf(k))) + 'mps'[suitOf(k)];
}
const TILE_TEXT = (id) => {
  if (isFlower(id)) return FLOWER_NAMES[id - FLOWER_BASE];
  const k = kindOf(id);
  if (k >= 27) return ['東', '南', '西', '北', '白', '發', '中'][k - 27];
  return (isRed(id) ? '赤' : '') + numOf(k) + ['萬', '筒', '索'][suitOf(k)];
};

// ---- 状態 ----------------------------------------------------------------------
// 描く卓の様子。牌譜の再生では、選んだ席の見え方に差し替える(replay.js)
let view = new TableView();
// 牌譜の再生で、相手の手牌を表にして見せるとき: 席ごとの { hand, drawn }(null の席は裏のまま)
let openHands = null;
const ui = {
  selectable: null, // 選べる自分の牌(Set)。null なら選べない
  dim: null, // 暗くする自分の牌(Set)
  selected: null,
  onTile: null,
  asking: false, // 自分への問いに答えている途中か
  cancel: null, // 時間切れで問いが取り消されたときに呼ぶ
  skip: null, // 鳴きの選択を見送る(右クリックでも呼ぶ)
};

// ---- 描画 ----------------------------------------------------------------------
// ドラ(赤ドラも)なら、牌の上(牌の外)にひし形の印を付ける
const isDoraTile = (id) => isRed(id) || view.doraIndicators.some((d) => doraOf(kindOf(d), view.n === 3) === kindOf(id));
// 牌は「どの画像の、どの絵を、画面のどこに、どの大きさで」の一覧にしてから描く。
// 影を先にすべて描き、その上に牌を重ねる(影が牌の面に落ちないように)。
function tableItem(set, name, X, Y, f = 1, extra = {}) {
  const [x, y] = proj(X, Y);
  return { set, name, x, y, s: (K * f) / SETS[set].pxPerMm, depth: Y, ...extra };
}

function riverItems(seat, r) {
  const out = [];
  let row = 0, off = 0, sideNext = false, shown = 0;
  for (const [i, t] of view.rivers[seat].entries()) {
    if (t.called) { if (t.riichi) sideNext = true; continue; }
    const side = t.riichi || sideNext;
    if (side) sideNext = false;
    if (shown === 6 || shown === 12) { row++; off = 0; }
    shown++;
    const w = side ? TH : TW;
    const u = -P / 2 + off + w / 2, v = P / 2 + 2 + row * TH + TH / 2;
    off += w + 0.5;
    const [X, Y] = toTable(r, u, v);
    out.push(tableItem(side ? UP[(r + 1) % 4] : UP[r], spriteName(t.tile), X, Y, 1,
      { dark: t.tsumogiri, last: view.last && view.last.seat === seat && view.last.index === i, dora: isDoraTile(t.tile) }));
  }
  return out;
}

function meldTiles(m, s) {
  // 鳴いた牌は横にする。上家から: 左端、対面から: 中、下家から: 右端
  const tiles = m.tiles.filter((id) => id !== m.called && id !== m.added);
  if (m.call === 'ankan') return m.tiles.map((id, i) => ({ id, side: false, back: i === 0 || i === 3 }));
  // 鳴いた相手の位置(三人打ちは上家を3にする)
  let rel = (m.from - s + view.n) % view.n;
  if (view.n === 3 && rel === 2) rel = 3;
  const at = rel === 3 ? 0 : rel === 2 ? 1 : tiles.length;
  const list = tiles.map((id) => ({ id, side: false }));
  list.splice(at, 0, { id: m.called, side: true, added: m.added ?? null });
  return list;
}

function opponentItems(seat, r) {
  const out = [];
  const a = TW * OPP, aside = TH * OPP;
  // 牌譜の再生で表にするときは、その人の見え方の手牌を、卓の上に倒した形でその人の向きに並べる
  const open = openHands?.[seat] ?? null;
  const shown = open ? [...open.hand, ...(open.drawn === null ? [] : [open.drawn])] : null;
  const n = shown ? shown.length : view.handCounts[seat], drawn = shown ? open.drawn !== null : view.drawnOf[seat];
  const melds = view.melds[seat].map((m) => meldTiles(m, seat));
  const meldW = melds.reduce((sum, m) => sum + m.reduce((w, t) => w + (t.side ? aside : a), 0) + 4, 0);
  const flowers = [...view.flowers[seat], ...view.kita[seat]]; // 抜いた花牌と北(三人打ち)
  const handW = n * a + (drawn ? 5 : 0);
  // 鳴きと花牌は手牌の右手側に置く。下家(r=1)は奥側に並ぶので、立てた手牌が画面で上に伸びる分(牌の高さ)だけ隙間を広げる
  const gap = r === 1 ? 8 + TH * OPP : 8;
  // 左右の人は列が画面の縦をほぼ使うので、花牌は手牌の外側にもう1列並べる
  const outerFlowers = r === 1 || r === 3;
  const sideW = (melds.length ? gap + meldW : 0) + (flowers.length && !outerFlowers ? (melds.length ? 4 : gap) + flowers.length * a : 0);
  let u = -(handW + sideW) / 2;
  const v = P / 2 + RIVER_D + 26;
  for (let i = 0; i < n; i++) {
    if (drawn && i === n - 1) u += 5;
    const [X, Y] = toTable(r, u + a / 2, v);
    if (shown) out.push(tableItem(UP[r], spriteName(shown[i]), X, Y, OPP, { dora: isDoraTile(shown[i]) }));
    else out.push(tableItem(STAND[r], 'back', X, Y, OPP));
    u += a;
  }
  const plateU = -(handW + sideW) / 2 - 10;
  if (melds.length) u += gap;
  for (const m of melds) {
    for (const t of m) {
      const w = t.side ? aside : a;
      const vv = t.side ? v + (TH - TW) * OPP / 2 : v;
      const [X, Y] = toTable(r, u + w / 2, vv);
      if (t.back) out.push(tableItem(DOWN[r], 'back', X, Y, OPP));
      else out.push(tableItem(t.side ? UP[(r + 1) % 4] : UP[r], spriteName(t.id), X, Y, OPP, { dora: isDoraTile(t.id) }));
      if (t.added != null) {
        const [X2, Y2] = toTable(r, u + w / 2, vv + TW * OPP);
        out.push(tableItem(UP[(r + 1) % 4], spriteName(t.added), X2, Y2, OPP, { dora: isDoraTile(t.added) }));
      }
      u += w;
    }
    u += 4;
  }
  // 抜いた花牌: 対面は鳴きの隣、左右の人は手牌の外側の列
  let fv = v;
  if (outerFlowers) { u = -(handW + sideW) / 2; fv = v + TH * OPP + 4; } else if (flowers.length) u += melds.length ? 4 : gap;
  for (const id of flowers) {
    const [X, Y] = toTable(r, u + a / 2, fv);
    out.push(tableItem(UP[r], spriteName(id), X, Y, OPP, { dora: !isFlower(id) })); // 抜いた北は抜きドラ
    u += a;
  }
  return { items: out, plate: proj(...toTable(r, plateU, v)) };
}

function handLayout() {
  const s = HAND_W / (TW * SETS.hand.pxPerMm);
  const items = [], hits = [];
  let x = 22;
  const all = view.hand.map((id) => ({ id, drawn: false }));
  if (view.drawn !== null) all.push({ id: view.drawn, drawn: true });
  const doras = new Set(view.doraIndicators.map((d) => doraOf(kindOf(d), view.n === 3)));
  for (const t of all) {
    if (t.drawn) x += 10;
    const cx = x + HAND_W / 2;
    const lift = ui.selected === t.id ? 10 : 0;
    const dark = ui.dim ? ui.dim.has(t.id) : false;
    items.push({ set: 'hand', name: spriteName(t.id), x: cx, y: HAND_BASE - lift, s, dark, dora: doras.has(kindOf(t.id)) || isRed(t.id) });
    hits.push({ id: t.id, x, w: HAND_W });
    x += HAND_W;
  }
  // 自分の鳴き: 帯の右端から左へ。鳴いた牌は卓の上に表向きに置く牌なので、卓と同じ45°の画像を使う
  // (普通の牌は自分の河と同じ向き、横にする牌は下家の河と同じ向き)
  const mk = (HAND_W * 0.8) / TW; // 帯の鳴き牌の 1mm あたりの px
  const lying = (set, name, cx, extra = {}) => {
    const sp = SETS[set].sprites[name];
    const s = mk / SETS[set].pxPerMm;
    // 牌の手前の端を帯の下端にそろえる
    return { set, name, x: cx, y: HAND_BASE - (sp.h - sp.ay) * s, s, ...extra };
  };
  let rx = W - 16;
  for (const m of view.melds[view.seat]) {
    const list = meldTiles(m, view.seat).reverse();
    for (const t of list) {
      const w = (t.side ? TH : TW) * mk;
      const cx = rx - w / 2;
      if (t.back) items.push(lying('e45_down0', 'back', cx));
      else {
        const set = t.side ? 'e45_up90' : 'e45_up0';
        const it = lying(set, spriteName(t.id), cx, { dora: isDoraTile(t.id) });
        // 加槓の牌は、横にした牌の奥に重ねる(奥の牌を先に描く)
        if (t.added != null) items.push({ ...lying(set, spriteName(t.added), cx, { dora: isDoraTile(t.added) }), y: it.y - TW * SIN * mk });
        items.push(it);
      }
      rx -= w;
    }
    rx -= 8;
  }
  // 抜いた花牌と北(三人打ち): 鳴きの左に、同じく卓の上に表向きで並べる。抜いた北は抜きドラの印を付ける
  for (const id of [...view.flowers[view.seat], ...view.kita[view.seat]].reverse()) {
    const w = TW * mk;
    items.push(lying('e45_up0', spriteName(id), rx - w / 2, { dora: !isFlower(id) }));
    rx -= w;
  }
  return { items, hits };
}

function drawItem(it, shadow) {
  const sp = SETS[it.set].sprites[it.name];
  if (!sp) return;
  const img = shadow ? SHADOW[it.set] : it.dark ? darkOf(it.set) : IMG[it.set];
  if (it.rot) {
    ctx.save(); ctx.translate(it.x, it.y - sp.h * it.s * 0.35); ctx.rotate(it.rot);
    ctx.drawImage(img, sp.x, sp.y, sp.w, sp.h, -sp.ax * it.s, -sp.ay * it.s * 0.65, sp.w * it.s, sp.h * it.s);
    ctx.restore();
  } else ctx.drawImage(img, sp.x, sp.y, sp.w, sp.h, it.x - sp.ax * it.s, it.y - sp.ay * it.s, sp.w * it.s, sp.h * it.s);
}

let plates = [];
function render() {
  const dpr = window.devicePixelRatio || 1, scale = stageScale * dpr;
  if (canvas.width !== Math.round(W * scale)) { canvas.width = Math.round(W * scale); canvas.height = Math.round(H * scale); }
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, W, H);
  if (!view.started) return;

  let table = [];
  plates = [];
  for (const s of view.seats) {
    const r = view.relOf(s);
    table.push(...riverItems(s, r));
    if (r !== 0) { const o = opponentItems(s, r); table.push(...o.items); plates[r] = r === 2 ? [o.plate[0], o.plate[1] + 30] : o.plate; }
  }
  // ドラ表示牌(左上)。5枚の枠のうち、めくった分を表に
  const ds = [];
  for (let i = 0; i < 5; i++) {
    const id = view.doraIndicators[i];
    const set = id === undefined ? 'e45_down0' : 'e45_up0';
    ds.push({ set, name: id === undefined ? 'back' : spriteName(id), x: 24 + i * 25, y: 50, s: 0.8 * 1.1 / 3, depth: 0 });
  }
  table.sort((a, b) => b.depth - a.depth);
  const hand = handLayout();
  const all = [...ds, ...table, ...hand.items];
  for (const it of all) drawItem(it, true);
  for (const it of all) drawItem(it, false);

  // 直前の打牌に印(下向きの三角)
  for (const it of table) if (it.last) {
    ctx.fillStyle = '#fff6d8'; ctx.strokeStyle = '#132629'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(it.x - 5, it.y - 30); ctx.lineTo(it.x + 5, it.y - 30); ctx.lineTo(it.x, it.y - 23); ctx.closePath(); ctx.fill(); ctx.stroke();
  }
  // ドラの印: 手牌・河・鳴いた牌の上(牌の外)にひし形。手牌は大きめ、卓の上は小さめ
  for (const it of [...table, ...hand.items]) if (it.dora) {
    const sp = SETS[it.set].sprites[it.name];
    const big = it.set === 'hand' && !it.rot;
    const top = it.rot ? it.y - sp.w * it.s * 0.75 : it.y - sp.ay * it.s - (big ? 6 : 3);
    const h = big ? 5 : 3.5, w = big ? 4 : 3;
    ctx.fillStyle = '#fff6d8'; ctx.strokeStyle = '#132629'; ctx.lineWidth = big ? 1.2 : 1;
    ctx.beginPath(); ctx.moveTo(it.x, top - h); ctx.lineTo(it.x + w, top); ctx.lineTo(it.x, top + h); ctx.lineTo(it.x - w, top); ctx.closePath(); ctx.fill(); ctx.stroke();
  }
  renderDom(hand.hits);
}

function renderDom(hits) {
  // 中央パネル
  const c = $('center');
  const [x0, y0] = proj(-P / 2, P / 2), [x1, y1] = proj(P / 2, -P / 2);
  // 手前の河の牌は厚みの分だけ上にはみ出すので、パネルの下端をその分上げる
  const h = y1 - y0 - TILE_RISE;
  Object.assign(c.style, { left: x0 + 'px', top: y0 + 'px', width: x1 - x0 + 'px', height: h + 'px' });
  c.style.setProperty('--hx', (x1 - x0) / 2 - 8 + 'px');
  c.style.setProperty('--hy', h / 2 - 8 + 'px');
  c.replaceChildren();
  const add = (cls, text) => { const e = document.createElement('div'); e.className = cls; e.textContent = text; c.append(e); return e; };
  const m = add('m', '');
  const r1 = document.createElement('div'); r1.className = 'round';
  r1.textContent = `${WIND[view.roundWind]}${view.roundNumber + 1}局`;
  const r2 = document.createElement('div'); r2.className = 'sub'; r2.textContent = `${view.honba}本場・供託${view.kyotaku}`;
  const r3 = document.createElement('div'); r3.className = 'sub'; r3.textContent = `残り${view.wallRemaining}枚`;
  m.append(r1, r2, r3);
  for (const s of view.seats) {
    const e = add('sc s' + view.relOf(s) + (s === view.dealer ? ' dealer' : ''), '');
    const b = document.createElement('b'); b.textContent = WIND[view.windOf(s)];
    e.append(b, String(view.scores[s]));
  }
  // 名札
  const box = $('plates'); box.replaceChildren();
  for (const s of view.seats) {
    const r = view.relOf(s);
    const at = r === 0 ? [62, 300] : plates[r];
    if (!at) continue;
    const p = document.createElement('div');
    p.className = 'plate' + (view.turn === s ? ' active' : '');
    p.style.left = at[0] + 'px'; p.style.top = at[1] + 'px';
    if (r === 0) { p.style.left = '14px'; p.style.transform = 'translate(0, -50%)'; } // 自分の名札は左端にそろえる(長い名前でもはみ出さない)
    const w = document.createElement('span'); w.className = 'wind'; w.textContent = WIND[view.windOf(s)];
    const n = document.createElement('span'); n.textContent = NAMES[s];
    p.append(w);
    if (SEAT_ICONS[s] !== null && SEAT_ICONS[s] !== undefined) p.append(iconEl(SEAT_ICONS[s], 18));
    p.append(n);
    if (view.riichi[s]) { const t = document.createElement('span'); t.className = 'tag riichi'; t.textContent = 'リーチ'; p.append(t); }
    const t = document.createElement('span'); t.className = 'tag turn'; t.textContent = '手番'; p.append(t);
    box.append(p);
  }
  // 自分の手牌の当たり判定(押せる大きさを確保する)
  const hb = $('hits'); hb.replaceChildren();
  for (const h of hits) {
    const b = document.createElement('button');
    b.type = 'button';
    Object.assign(b.style, { left: h.x + 'px', top: HAND_BASE - 62 + 'px', width: h.w + 'px', height: '62px' });
    b.setAttribute('aria-label', TILE_TEXT(h.id));
    const ok = ui.selectable && ui.selectable.has(h.id);
    b.disabled = !ok;
    if (ok) b.addEventListener('click', () => ui.onTile(h.id));
    hb.append(b);
  }
}

// ---- 画面に合わせた拡大縮小 ------------------------------------------------------
let stageScale = 1;
// 卓を、画面の丸い角やカメラの切り欠きを避けた範囲(#safe の内側)いっぱいに拡大縮小して中央に置く。
// 羅紗と自分の手牌の帯は画面の端まで敷く
function fit() {
  // ブラウザで開いたとき(ホーム画面のアプリでないとき)は、上のアドレスバーなどの分だけ、見えている範囲が画面より狭い。
  // 見えている範囲(visualViewport)に合わせる。指で拡大しているときは、拡大を邪魔しないよう画面の大きさのまま
  const fitEl = $('fit'), vv = window.visualViewport;
  if (vv && Math.abs(vv.scale - 1) < 0.01) {
    Object.assign(fitEl.style, { top: vv.offsetTop + 'px', left: vv.offsetLeft + 'px', width: vv.width + 'px', height: vv.height + 'px', right: 'auto', bottom: 'auto' });
  } else Object.assign(fitEl.style, { top: '', left: '', width: '', height: '', right: '', bottom: '' });
  const safe = $('safe'), box = safe.getBoundingClientRect(), cs = getComputedStyle(safe);
  const l = parseFloat(cs.paddingLeft) || 0, r = parseFloat(cs.paddingRight) || 0, t = parseFloat(cs.paddingTop) || 0, b = parseFloat(cs.paddingBottom) || 0;
  const w = Math.max(1, box.width - l - r), h = Math.max(1, box.height - t - b);
  stageScale = Math.max(0.3, Math.min(w / W, h / H));
  const cx = l + w / 2, cy = t + h / 2;
  stage.style.left = cx + 'px'; stage.style.top = cy + 'px';
  stage.style.transform = `translate(-50%, -50%) scale(${stageScale})`;
  $('band').style.top = box.top - fitEl.getBoundingClientRect().top + cy + (H / 2 - 74) * stageScale + 'px'; // #fit の中での位置
  render();
}
// 向きを変えたあとは、ブラウザによって大きさが決まるのが遅れる(iPhone の Safari など)。少しあとにもう一度合わせる
let fitTimers = [];
function refit() {
  for (const t of fitTimers) clearTimeout(t);
  requestAnimationFrame(fit);
  fitTimers = [150, 400, 900].map((ms) => setTimeout(fit, ms));
}
window.addEventListener('resize', refit);
window.addEventListener('orientationchange', refit);
window.visualViewport?.addEventListener('resize', refit);
window.visualViewport?.addEventListener('scroll', refit);

// ---- 操作 ----------------------------------------------------------------------
const actions = $('actions'), prompt = $('prompt'), timerEl = $('timer');
// a.label(文字)か a.node(牌の絵など)を持つボタンを並べる
function setActions(list) {
  actions.replaceChildren();
  for (const a of list) {
    const b = document.createElement('button');
    b.type = 'button';
    if (a.node) { b.append(a.node); b.setAttribute('aria-label', a.label); } else b.textContent = a.label;
    if (a.cls) b.className = a.cls;
    b.addEventListener('click', a.run);
    actions.append(b);
  }
}
function setPrompt(text) { prompt.hidden = !text; prompt.textContent = text || ''; }

// 持ち時間の表示: 1手の時間を数え、過ぎたら考慮時間を数える
let timerId = null;
function startTimer(time) {
  stopTimer();
  if (!time) return;
  const t0 = performance.now();
  const tick = () => {
    const e = (performance.now() - t0) / 1000;
    const base = Math.max(0, time.base - e);
    const bank = Math.max(0, time.bank - Math.max(0, e - time.base));
    timerEl.textContent = base > 0 ? `残り ${Math.ceil(base)}秒` + (time.bank > 0 ? ` + 考慮 ${Math.ceil(time.bank)}秒` : '') : `考慮時間 残り ${Math.ceil(bank)}秒`;
    timerEl.classList.toggle('low', base <= 0);
  };
  tick();
  timerEl.hidden = false;
  timerId = setInterval(tick, 200);
}
function stopTimer() { if (timerId) clearInterval(timerId); timerId = null; timerEl.hidden = true; }

const myTiles = () => [...view.hand, ...(view.drawn === null ? [] : [view.drawn])];
function clearUi() {
  ui.asking = false; ui.cancel = null; ui.skip = null; ui.dim = null; ui.onTile = null;
  setActions([]); setPrompt(''); stopTimer();
  idle();
}
// 問いに答えていないとき: 切りたい牌を先に選んでおける(もう一度押すと選び直し)
function idle() {
  if (ui.asking) return;
  const mine = myTiles();
  if (!mine.includes(ui.selected)) ui.selected = null;
  ui.selectable = view.started ? new Set(mine) : null;
  ui.dim = null;
  ui.onTile = (id) => { ui.selected = ui.selected === id ? null : id; render(); };
}

// 鳴きの候補を牌の絵で見せる。鳴く牌は横向き
function meldNode(used, called) {
  const box = el('span', null, 'opt-tiles');
  const all = [...used, called].sort((a, b) => kindOf(a) - kindOf(b) || a - b);
  for (const id of all) {
    const t = tileEl(id, 24);
    if (id === called) { t.classList.add('called'); t.style.margin = '0 2px'; }
    box.append(t);
  }
  return box;
}
function kanNode(kind) {
  const box = el('span', null, 'opt-tiles');
  const mine = myTiles().filter((id) => kindOf(id) === kind);
  for (const id of mine.length ? mine : [kind * 4 + 1]) box.append(tileEl(id, 20));
  return box;
}

// 手番: 牌を1回押すと持ち上がり、もう1回押すと切る。先に選んでおいた牌なら1回で切れる
function askTurn(m) {
  const ch = m.choices;
  return new Promise((done) => {
    ui.asking = true;
    ui.cancel = () => { clearUi(); render(); done(null); };
    startTimer(m.time);
    const finish = (a) => { ui.selected = null; clearUi(); render(); done(a); };
    const chooseTile = (allowed, riichi) => {
      ui.selectable = new Set(allowed);
      ui.dim = new Set(myTiles().filter((id) => !ui.selectable.has(id)));
      if (!ui.selectable.has(ui.selected)) ui.selected = null;
      ui.onTile = (id) => {
        if (ui.selected === id) finish({ type: 'discard', tile: id, riichi });
        else { ui.selected = id; setPrompt(riichi ? 'リーチ: もう一度押すと切ります' : 'もう一度押すと切ります'); render(); }
      };
    };
    const kans = [...ch.ankan.map((k) => ({ type: 'ankan', kind: k })), ...ch.kakan.map((k) => ({ type: 'kakan', kind: k }))];
    const kanButton = () => (kans.length === 1 ? { label: 'カン', run: () => finish(kans[0]) }
      : { label: 'カン', run: () => setActions([...kans.map((a) => ({ label: 'カン ' + TILE_TEXT(a.kind * 4 + 1), node: kanNode(a.kind), cls: 'opt', run: () => finish(a) })), { label: '戻る', cls: 'sub', run: main }]) });
    const main = () => {
      chooseTile(ch.discard, false);
      const list = [];
      if (ch.tsumo) list.push({ label: 'ツモ', run: () => finish({ type: 'tsumo' }) });
      if (ch.riichi.length) list.push({ label: 'リーチ', run: riichiMode });
      if (kans.length) list.push(kanButton());
      if (ch.kita?.length) list.push({ label: '北抜き', run: () => finish({ type: 'kita', tile: ch.kita[0] }) });
      if (ch.kyuushu) list.push({ label: '九種九牌', cls: 'sub', run: () => finish({ type: 'kyuushu' }) });
      setActions(list);
      setPrompt(ui.selected !== null ? '選んでおいた牌をもう一度押すと切ります' : '切る牌を2回押してください');
      render();
    };
    const riichiMode = () => {
      chooseTile(ch.riichi, true);
      setActions([{ label: 'やめる', cls: 'sub', run: main }]);
      setPrompt('リーチ: 切る牌を2回押してください');
      render();
    };
    // リーチ後: 自動でツモ切り。ツモ和了・カンができるときだけボタンを出す
    if (view.riichi[view.seat] && ch.discard.length === 1) {
      const tsumogiri = () => finish({ type: 'discard', tile: ch.discard[0] });
      ui.selectable = new Set(); ui.dim = null;
      if (!ch.tsumo && !kans.length) { setTimeout(() => { if (ui.asking) tsumogiri(); }, 450); return; }
      const list = [];
      if (ch.tsumo) list.push({ label: 'ツモ', run: () => finish({ type: 'tsumo' }) });
      if (kans.length) list.push(kanButton());
      list.push({ label: 'ツモ切り', cls: 'sub', run: tsumogiri });
      setActions(list); setPrompt(''); render();
      return;
    }
    main();
  });
}

// ほかの人の打牌: 選べる操作がなければすぐ見送る(返事は必ずする)。
// 「鳴かない」を入れていれば、ポン・チー・カンは見送る(ロンは出す)
function askCall(m) {
  const ch = m.choices;
  const calls = !settings.noCall && (ch.pon?.length || ch.chi?.length || ch.minkan?.length);
  if (!ch.ron && !calls) return Promise.resolve({ type: 'pass' });
  return new Promise((done) => {
    ui.asking = true;
    ui.cancel = () => { clearUi(); render(); done(null); };
    ui.selectable = new Set(); ui.dim = null;
    startTimer(m.time);
    sfx('prompt'); // 選択が出たことを音で知らせる
    const finish = (a) => { clearUi(); render(); done(a); };
    ui.skip = () => finish({ type: 'pass' });
    const word = { pon: 'ポン', chi: 'チー', minkan: 'カン' };
    const pick = (type, opts) => (opts.length === 1 ? () => finish({ type, tiles: opts[0] })
      : () => {
        setActions([...opts.map((o) => ({ label: `${word[type]} ${o.map(TILE_TEXT).join('・')}`, node: meldNode(o, m.tile), cls: 'opt', run: () => finish({ type, tiles: o }) })), { label: '戻る', cls: 'sub', run: main }]);
        setPrompt(`${word[type]}する組み合わせを選んでください(横向きが鳴く牌)`);
      });
    const main = () => {
      const list = [];
      if (ch.ron) list.push({ label: 'ロン', run: () => finish({ type: 'ron' }) });
      if (calls && ch.pon?.length) list.push({ label: 'ポン', run: pick('pon', ch.pon) });
      if (calls && ch.chi?.length) list.push({ label: 'チー', run: pick('chi', ch.chi) });
      if (calls && ch.minkan?.length) list.push({ label: 'カン', run: pick('minkan', ch.minkan) });
      list.push({ label: 'スキップ', cls: 'sub', run: () => finish({ type: 'pass' }) });
      setActions(list);
      setPrompt(`${NAMES[m.from]}の ${TILE_TEXT(m.tile)}`);
      render();
    };
    main();
  });
}

// ---- 鳴き・和了の表示と発声 ---------------------------------------------------------
// その人の近くに大きな文字で出す(色だけでなく文字で示す)
const SHOUT_AT = [[422, 250], [650, 175], [422, 96], [195, 175]];
function shout(seat, text) {
  const r = view.relOf(seat);
  const e = el('div', text, 'shout');
  e.style.left = SHOUT_AT[r][0] + 'px'; e.style.top = SHOUT_AT[r][1] + 'px';
  $('shouts').append(e);
  setTimeout(() => e.remove(), 1100);
}
const CALL_WORD = { chi: 'チー', pon: 'ポン', minkan: 'カン', ankan: 'カン', kakan: 'カン' };

// 和了の読み上げ: 役の名前、ドラの枚数、満貫などの区分(届かなければ符と翻)
const LIMIT_KEY = { 満貫: 'mangan', 跳満: 'haneman', 倍満: 'baiman', 三倍満: 'sanbaiman', 数え役満: 'kazoe' };
const DORA_MAX = { dora: 12, aka: 4, ura: 12, hana: 8, nuki: 4 };
function readoutKeys(w) {
  const r = w.result, keys = [];
  for (const y of r.yaku) { const k = keyOfName(y.name); if (k) keys.push(k); }
  if (r.yakuman) { keys.push(r.yakuman >= 3 ? 'triple' : r.yakuman === 2 ? 'double' : 'yakuman'); return keys; }
  for (const [f, pre0] of [['dora', 'dora'], ['aka', 'aka'], ['ura', 'ura'], ['nuki', 'hana']]) {
    const pre = f === 'nuki' && view.n === 3 ? 'nuki' : pre0; // 三人打ちの抜きドラは「ヌキ」
    const n = r.dora[f] || 0;
    if (n) keys.push(pre + Math.min(n, DORA_MAX[pre]));
  }
  if (LIMIT_KEY[r.limit]) keys.push(LIMIT_KEY[r.limit]);
  else keys.push('fu' + r.fu, 'han' + Math.min(r.han, 4));
  return keys;
}
// 局の始めのナレーション: 「東2局、2本場」。通常の最後の局は「オーラスです」「オーラス、1本場」
// (東風戦は「トンラスです」「トンラス、1本場」)
function narrateRound(ev) {
  if (!settings.narration) return Promise.resolve();
  const lastWind = currentRules?.length === 'tonpuu' ? 0 : 1;
  const last = ev.roundWind === lastWind && ev.roundNumber === (ev.players ?? 4) - 1;
  const honba = ev.honba > 0 && ev.honba <= 10 ? ['honba' + ev.honba] : [];
  const word = lastWind === 0 ? 'tonrasu' : 'oorasu';
  // 1局は、本場が続くときは平らにつなぐ形(e1c など)、言い終わるときは下がって締まる形(e1 など)
  const round = 'eswn'[ev.roundWind] + (ev.roundNumber + 1) + (ev.roundNumber === 0 && honba.length ? 'c' : '');
  const keys = last ? (honba.length ? [word, ...honba] : [word + '_desu']) : [round, ...honba];
  return speak('n', keys, { gap: 0.22 });
}

function announce(ev) {
  switch (ev.type) {
    case 'draw': if (ev.seat === view.seat) sfx('draw'); break;
    case 'discard':
      sfx('discard');
      if (ev.riichi) { shout(ev.seat, 'リーチ'); say('リーチ', ev.seat); }
      break;
    case 'call': sfx('call'); shout(ev.seat, CALL_WORD[ev.call]); say(CALL_WORD[ev.call], ev.seat); break;
    case 'riichi': sfx('riichi'); break;
    case 'dora': sfx('dora'); break;
    case 'flower': sfx('flower'); shout(ev.seat, TILE_TEXT(ev.tile)); break;
    case 'kita': sfx('call'); shout(ev.seat, '北'); say('キタ', ev.seat); break;
    case 'agari':
      sfx('agari');
      for (const w of ev.wins) { const word = w.from === null ? 'ツモ' : 'ロン'; shout(w.seat, word); say(word, w.seat); }
      break;
    case 'ryuukyoku': sfx('draw-game'); if (ev.reason === '荒牌平局' && settings.narration) speak('n', ['ryuukyoku']); break;
    case 'matchEnd': if (settings.narration) speak('n', ['shuukyoku']); break;
  }
}

// ---- 結果の表示 ------------------------------------------------------------------
// 牌の画像には影用の余白があるので、卓の上と同じく牌の幅ずつ詰めて並べる(負の余白で重ねる)
function tileEl(id, w = 26) {
  const sp = SETS.hand.sprites[id === null ? '1m' : spriteName(id)];
  const s = w / (TW * SETS.hand.pxPerMm);
  const e = document.createElement('span');
  e.className = 't';
  Object.assign(e.style, {
    width: sp.w * s + 'px', height: sp.h * s + 'px',
    marginLeft: -(sp.ax * s - w / 2) + 'px', marginRight: -((sp.w - sp.ax) * s - w / 2) + 'px',
    backgroundImage: `url(${ATLAS.images.hand})`,
    backgroundPosition: `${-sp.x * s}px ${-sp.y * s}px`,
    backgroundSize: `${IMG.hand.width * s}px ${IMG.hand.height * s}px`,
  });
  e.setAttribute('role', 'img'); e.setAttribute('aria-label', TILE_TEXT(id));
  return e;
}
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
const signed = (n) => (n > 0 ? '+' : n < 0 ? '−' : '±') + Math.abs(n);

function deltaTable(ev) {
  const t = el('table');
  for (const s of view.seats) {
    const tr = el('tr');
    tr.append(el('td', `${WIND[view.windOf(s)]} ${NAMES[s]}`), el('td', signed(ev.deltas[s]), 'num'), el('td', String(ev.scores[s]), 'num'));
    t.append(tr);
  }
  return t;
}

function showOverlay(build) {
  const ov = $('overlay');
  return new Promise((done) => {
    const card = el('div', null, 'card');
    build(card, () => { ov.hidden = true; ov.replaceChildren(); done(); });
    ov.replaceChildren(card); ov.hidden = false;
    // 主なボタン(最後の行の右端)に選択を当て、表示は一番上から
    (card.querySelector('.row:last-of-type button:last-child') || card.querySelector('button'))?.focus({ preventScroll: true });
    card.scrollTop = 0;
  });
}

// voice: 役を声で読み上げるか(牌譜の再生では読まない)。next: 閉じるボタンの文字
function showResult(ev, { voice = true, next = '次へ' } = {}) {
  // 和了した人の声で役を読み上げる(ダブロンは順に)
  if (ev.type === 'agari' && voice) (async () => { for (const w of ev.wins) await speak(w.seat, readoutKeys(w)); })();
  return showOverlay((card, close) => {
    if (ev.type === 'agari') {
      for (const w of ev.wins) {
        const r = w.result;
        card.append(el('h2', `${NAMES[w.seat]} ${w.from === null ? 'ツモ' : 'ロン'}`));
        if (w.from !== null) card.append(el('div', `${NAMES[w.from]}から`, 'who'));
        const tiles = el('div', null, 'tiles');
        const hand = w.from === null ? w.hand.filter((id, i, a) => a.indexOf(w.tile) !== i) : w.hand;
        for (const id of [...hand].sort((a, b) => kindOf(a) - kindOf(b))) tiles.append(tileEl(id, 22));
        tiles.append(el('span', null, 'gap'), tileEl(w.tile, 22));
        for (const m of w.melds) { tiles.append(el('span', null, 'gap')); for (const id of m.tiles) tiles.append(tileEl(id, 18)); }
        card.append(tiles);
        const ul = el('ul');
        for (const y of r.yaku) { const li = el('li'); li.append(el('span', y.name), el('span', y.yakuman ? (y.yakuman > 1 ? '二倍役満' : '役満') : `${y.han}翻`)); ul.append(li); }
        for (const [k, label] of [['dora', 'ドラ'], ['aka', '赤ドラ'], ['ura', '裏ドラ'], ['nuki', '花牌']]) if (r.dora[k]) { const li = el('li'); li.append(el('span', label), el('span', `${r.dora[k]}翻`)); ul.append(li); }
        card.append(ul);
        const main = r.yakuman ? (r.yakuman > 1 ? `${r.yakuman}倍役満` : '役満') : `${r.fu}符 ${r.han}翻${r.limit ? ' ' + r.limit : ''}`;
        const pays = r.payments.ron ? `${r.payments.ron}点` : r.payments.dealer === null ? `${r.payments.child}点オール` : `${r.payments.child}・${r.payments.dealer}点`;
        card.append(el('div', `${main}  ${pays}`, 'total'));
        if (w.pao !== null) card.append(el('div', `包: ${NAMES[w.pao]}`, 'who'));
      }
    } else {
      if (ev.reason === '切断') {
        card.append(el('h2', '局の打ち切り(切断)'));
        card.append(el('div', `${NAMES[ev.dropped]}さんの接続が切れたので、この局はなかったことにして、同じ局をやり直します。${NAMES[ev.dropped]}さんは罰として満貫払いです(リーチ棒は持ち主に戻ります)。`, 'who'));
      } else card.append(el('h2', ev.reason === '荒牌平局' ? '流局' : `途中流局(${ev.reason})`));
      if (ev.tenpai) card.append(el('div', '聴牌: ' + (ev.tenpai.map((t, s) => (t ? NAMES[s] : null)).filter(Boolean).join('、') || 'なし'), 'who'));
      if (ev.nagashi?.length) card.append(el('div', '流し満貫: ' + ev.nagashi.map((s) => NAMES[s]).join('、'), 'who'));
      ev.hands?.forEach((h, s) => {
        if (!h || s === view.seat) return;
        const row = el('div', null, 'tiles');
        row.append(el('span', NAMES[s] + ' ', 'who'));
        for (const id of [...h].sort((a, b) => kindOf(a) - kindOf(b))) row.append(tileEl(id, 20));
        card.append(row);
      });
    }
    card.append(deltaTable(ev));
    if (ev.chips?.some((c) => c !== 0)) card.append(el('div', 'チップ: ' + ev.chips.map((c, s) => (c ? `${NAMES[s]} ${c > 0 ? '+' : '−'}${Math.abs(c)}枚` : null)).filter(Boolean).join('、'), 'who'));
    const row = el('div', null, 'row');
    const b = el('button', next); b.type = 'button'; b.addEventListener('click', close);
    row.append(b); card.append(row);
  });
}

// ---- 設定と成績表(この端末のブラウザに保存) ---------------------------------------------
// 保存できない環境(プライベートブラウズなど)でも、その場では動くようにする
const store = {
  get(key, fallback) { try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 保存できなくても続ける */ } },
};
const settings = {
  length: 'hanchan', uma: DEFAULT_GAME_RULES.uma, southNoRotate: false, ryanhanShibari: false, yakitori: 0, chips: false,
  flowers: 0, flowerSeatBonus: false, time: '5+20', noCall: false, sound: true, myVoice: null, narration: true, players: 4, uma3: SANMA_RULES.uma,
  ...store.get('ft.settings', {}),
};
if (!['none', '5+10', '5+20', '10+30'].includes(settings.time)) settings.time = '5+20';
// アイコン: まだ選んでいなければ、暗号用乱数で1つ決めておく(あとで変えられる)
if (iconIndex(settings.icon) === null) { settings.icon = randomInt(ICONS.length); store.set('ft.settings', settings); }
if (settings.chips === true) settings.chips = { ura: 1 }; // 以前の形(裏ドラだけ)
if (![0, 4, 8].includes(settings.flowers)) settings.flowers = 0;
if (!UMA[settings.uma]) settings.uma = DEFAULT_GAME_RULES.uma;
if (![3, 4].includes(settings.players)) settings.players = 4;
if (!UMA3[settings.uma3]) settings.uma3 = SANMA_RULES.uma;
let records = store.get('ft.records', []);
if (!Array.isArray(records)) records = [];
const LENGTH_LABEL = { hanchan: '半荘', tonpuu: '東風戦' };
// チップの項目: [キー, 名前, 1回あたりの枚数]
const CHIP_ITEMS = [['ura', '裏ドラ', 1], ['ippatsu', '一発', 1], ['aka', '赤ドラ', 1], ['flower', '花牌', 1], ['yakuman', '役満5枚', 5]];

function ruleSummary(r) {
  const parts = [(r.players === 3 ? '三人打ち ' : '') + LENGTH_LABEL[r.length], `${r.startPoints}点持ち${r.returnPoints}点返し`, `オカ${r.oka ? 'あり' : 'なし'}`, `ウマ${UMA_LABEL[r.uma]}`];
  if (r.southNoRotate) parts.push('南場親流れなし');
  if (r.ryanhanShibari) parts.push('二翻縛り');
  if (r.yakitori) parts.push(`焼き鳥${r.yakitori}`);
  if (r.timeLimit) parts.push(`持ち時間${r.timeLimit.base}秒+${r.timeLimit.bank}秒`);
  if (r.flowers) parts.push(`花牌${r.flowers}枚${r.flowerSeatBonus ? '(自分の花2倍)' : ''}`);
  const c = r.chips === true ? { ura: 1 } : r.chips;
  if (c) parts.push('チップ(' + CHIP_ITEMS.filter(([k]) => c[k]).map(([k, label]) => label).join('・') + ')');
  return parts.join('・');
}
const fmtScore = (x) => (x > 0 ? '+' : x < 0 ? '−' : '±') + Math.abs(x).toFixed(1);

function onMatchEnd(ev) {
  records.push(makeRecord(ev, NAMES));
  store.set('ft.records', records);
}

// 選択肢を並べたボタン列(押されている方を aria-pressed と枠で示す)
function choiceRow(label, options, current, onPick) {
  const wrap = el('div', null, 'choice');
  wrap.append(el('span', label, 'who'));
  const btns = [];
  for (const [value, text] of options) {
    const b = el('button', text, 'chip'); b.type = 'button';
    b.setAttribute('aria-pressed', String(value === current));
    b.addEventListener('click', () => { for (const x of btns) x.setAttribute('aria-pressed', String(x === b)); onPick(value); });
    btns.push(b); wrap.append(b);
  }
  return wrap;
}

// 複数選べるボタン列(押されているものを aria-pressed と枠で示す)
function toggleRow(label, options, current, onChange) {
  const wrap = el('div', null, 'choice');
  wrap.append(el('span', label, 'who'));
  const on = new Set(current);
  for (const [value, text] of options) {
    const b = el('button', text, 'chip'); b.type = 'button';
    b.setAttribute('aria-pressed', String(on.has(value)));
    b.addEventListener('click', () => { if (on.has(value)) on.delete(value); else on.add(value); b.setAttribute('aria-pressed', String(on.has(value))); onChange([...on]); });
    wrap.append(b);
  }
  return wrap;
}

function showFinal(ev) {
  return showOverlay((card) => {
    card.append(el('h2', '終局'));
    card.append(el('div', `${ruleSummary(ev.rules)}・${ev.rounds}局`, 'who'));
    const chips = ev.rules.chips;
    const t = el('table');
    const head = el('tr');
    for (const h of ['順位', '名前', '素点', '成績', ...(chips ? ['チップ'] : [])]) head.append(el('td', h, h === '順位' || h === '名前' ? 'who' : 'num who'));
    t.append(head);
    for (const s of ev.ranking) {
      const r = ev.results[s];
      const tr = el('tr');
      const name = el('td', NAMES[s]);
      if (r.yakitori) name.append(' ', el('span', '焼き鳥', 'tag'));
      tr.append(el('td', `${r.rank + 1}位`), name, el('td', String(r.points), 'num'), el('td', fmtScore(r.score), 'num'));
      if (chips) tr.append(el('td', signed(ev.stats[s].chips), 'num'));
      t.append(tr);
    }
    card.append(t);
    const row = el('div', null, 'row');
    const rec = el('button', onlineMatch ? '部屋の成績表' : '成績表', 'sub'); rec.type = 'button';
    rec.addEventListener('click', () => { $('overlay').hidden = true; (onlineMatch ? online.roomRecords() : showRecords()).then(() => showFinal(ev)); });
    const exit = el('button', '退出', 'sub'); exit.type = 'button';
    exit.addEventListener('click', () => { $('overlay').hidden = true; showTitle(); });
    row.append(rec, exit);
    // 牌譜を見る: 新しいタブで開く(この画面の部屋はそのまま)
    if (onlineMatch && replayLink) {
      const rp = el('button', '牌譜を見る', 'sub'); rp.type = 'button';
      rp.addEventListener('click', () => window.open(replayLink, '_blank', 'noopener'));
      row.append(rp);
    }
    if (onlineMatch) {
      // 続けて対局: 部屋の画面に戻り、部屋を作った人が次の対局を始める
      const back = el('button', '部屋に戻る'); back.type = 'button';
      back.addEventListener('click', () => { $('overlay').hidden = true; online.backToRoom(); });
      row.append(back);
    } else {
      const again = el('button', '同じルールでもう一度'); again.type = 'button';
      again.addEventListener('click', () => { $('overlay').hidden = true; startMatch(); });
      row.append(again);
    }
    card.append(row);
  });
}

// 持ち時間の選択肢
const TIME_LIMITS = { none: null, '5+10': { base: 5, bank: 10 }, '5+20': { base: 5, bank: 20 }, '10+30': { base: 10, bank: 30 } };
const TIME_LABEL = { none: 'なし', '5+10': '5秒+10秒', '5+20': '5秒+20秒', '10+30': '10秒+30秒' };
// 三人打ちは 35000点持ち40000点返し・3人用のウマ・花牌なし(SANMA_RULES)
const rulesFromSettings = () => {
  const r = { ...DEFAULT_GAME_RULES, ...settings, timeLimit: TIME_LIMITS[settings.time] ?? null };
  return settings.players === 3 ? { ...r, ...SANMA_RULES, uma: settings.uma3, flowerSeatBonus: false } : r;
};

// ルールの設定欄(この端末に覚えておく)
function ruleBox(open, { onPlayers = () => {} } = {}) {
  const box = el('details');
  box.open = open;
  const summary = () => 'ルール: ' + ruleSummary(rulesFromSettings());
  box.append(el('summary', summary()));
  const rows = el('div');
  box.append(rows);
  const pick = (key) => (v) => { settings[key] = v; store.set('ft.settings', settings); box.querySelector('summary').textContent = summary(); };
  // 人数を変えると、ウマの選択肢と花牌の欄が変わるので、欄を作り直す
  const build = () => {
    const sanma = settings.players === 3;
    rows.replaceChildren(
      choiceRow('人数', [[4, '四人打ち'], [3, '三人打ち']], settings.players, (v) => { pick('players')(v); build(); onPlayers(v); }),
      choiceRow('長さ', [['hanchan', '半荘'], ['tonpuu', '東風戦']], settings.length, pick('length')),
      choiceRow('持ち時間', Object.keys(TIME_LIMITS).map((k) => [k, TIME_LABEL[k]]), settings.time, pick('time')),
      sanma ? choiceRow('ウマ', Object.keys(UMA3).map((k) => [k, UMA_LABEL[k]]), settings.uma3, pick('uma3'))
        : choiceRow('ウマ', Object.keys(UMA).map((k) => [k, UMA_LABEL[k]]), settings.uma, pick('uma')),
      choiceRow('南場親流れ', [[false, '聴牌連荘'], [true, '親流れなし']], settings.southNoRotate, pick('southNoRotate')),
      choiceRow('二翻縛り', [[false, 'なし'], [true, '5本場から']], settings.ryanhanShibari, pick('ryanhanShibari')),
      choiceRow('焼き鳥', [[0, 'なし'], [5, '5'], [10, '10'], [20, '20']], settings.yakitori, pick('yakitori')),
      ...(sanma ? [] : [
        choiceRow('花牌', [[0, 'なし'], [4, '春夏秋冬'], [8, '8枚']], settings.flowers, pick('flowers')),
        choiceRow('自分の花', [[false, '1枚分'], [true, '2枚分']], settings.flowerSeatBonus, pick('flowerSeatBonus')),
      ]),
      toggleRow('チップ', CHIP_ITEMS.filter(([k]) => !sanma || k !== 'flower').map(([k, label]) => [k, label]), Object.keys(settings.chips || {}), (keys) => {
        const c = {}; for (const [k, , n] of CHIP_ITEMS) if (keys.includes(k)) c[k] = n;
        pick('chips')(keys.length ? c : false);
      }),
    );
    if (sanma) rows.append(el('div', '三人打ち: 萬子の2〜8なしの108枚・チーなし・北は抜きドラ・赤ドラは5筒と5索・ツモ損あり・35000点持ち40000点返し', 'who'));
  };
  build();
  return box;
}

// 声の割り当て: 自分は選んだ声、CPU には自分と重ならない声を、既定の順に割り当てる
function assignVoices() {
  const all = voicePacks().map((p) => p.style);
  if (!all.length) { setSeatVoices([null, null, null, null]); return; }
  const order = [...new Set([...defaultVoices(), ...all])];
  const mine = all.includes(settings.myVoice) ? settings.myVoice : order[0];
  const others = order.filter((v) => v !== mine);
  setSeatVoices([mine, others[0] ?? mine, others[1] ?? others[0] ?? mine, others[2] ?? others[0] ?? mine]);
}
function voiceBox() {
  const box = el('details');
  const packs = voicePacks();
  const name = (id) => packs.find((p) => p.style === id)?.name ?? '端末の読み上げ';
  const summary = () => `声: 自分 ${name(settings.myVoice ?? defaultVoices()[0])}・ナレーション ${settings.narration ? 'あり' : 'なし'}`;
  box.append(el('summary', summary()));
  const pick = (key) => (v) => { settings[key] = v; store.set('ft.settings', settings); assignVoices(); box.querySelector('summary').textContent = summary(); };
  if (packs.length) {
    box.append(choiceRow('自分の声', packs.map((p) => [p.style, p.name]), settings.myVoice ?? defaultVoices()[0], (v) => { pick('myVoice')(v); speak(0, ['ron']); }));
  }
  box.append(choiceRow('ナレーション', [[true, 'あり'], [false, 'なし']], settings.narration, pick('narration')));
  box.append(el('div', 'CPU には、自分と重ならない声を割り当てます。', 'who'));
  return box;
}

// 入り口の画面(段階4の部屋の入り口の試作)
// アイコンを選ぶ欄(押されているものを枠の太さと ✓ で示す)
function iconPicker() {
  const box = el('details');
  const summary = el('summary');
  const sync = () => { summary.replaceChildren('アイコン: ', iconEl(settings.icon, 20), ' ' + ICONS[settings.icon].name); };
  sync();
  box.append(summary);
  const grid = el('div', null, 'icons');
  ICONS.forEach((ic, i) => {
    const b = el('button', null, 'pick'); b.type = 'button';
    b.setAttribute('aria-label', ic.name);
    b.setAttribute('aria-pressed', String(settings.icon === i));
    b.append(iconEl(i, 34));
    b.addEventListener('click', () => {
      settings.icon = i; store.set('ft.settings', settings); account?.profileChanged();
      for (const x of grid.children) x.setAttribute('aria-pressed', String(x === b));
      SEAT_ICONS[0] = onlineMatch ? SEAT_ICONS[0] : i;
      sync();
    });
    grid.append(b);
  });
  box.append(grid);
  return box;
}

// ランダム戦の欄(ログインしているときだけ): 成績と、探すボタン
function randomBox() {
  const wrap = el('div');
  wrap.append(el('h2', 'ランダム戦'));
  wrap.append(el('div', 'ログインした人どうしで、自動で卓を組みます(東風戦・持ち時間5秒+20秒)。人がそろうまで待ちます(CPU では埋めません)。', 'who'));
  for (const x of account.stats) {
    if (!x.games && !x.drops) continue;
    const n = x.lobby === 'p3' ? 3 : 4;
    const avg = x.games ? (x.ranks.slice(0, n).reduce((a, c, i) => a + c * (i + 1), 0) / x.games).toFixed(2) : '—';
    const label = x.lobby === 'p3' ? '三人打ち' : '四人打ち';
    wrap.append(el('div', `${label}: ${x.games}戦・平均順位 ${avg}・${x.ranks.slice(0, n).map((c, i) => `${i + 1}位 ${c}回`).join('・')}・成績 ${fmtScore(x.tenths / 10)}・切断 ${x.drops}回`, 'who'));
  }
  const row = el('div', null, 'row');
  for (const [lobby, label] of [['p3', '三人打ちで探す'], ['p4', '四人打ちで探す']]) {
    const b = el('button', label, lobby === 'p4' ? null : 'sub'); b.type = 'button';
    b.addEventListener('click', () => { $('overlay').hidden = true; online.findMatch(lobby); });
    row.append(b);
  }
  wrap.append(row);
  return wrap;
}

let titleNo = 0;
function showTitle({ fresh = false } = {}) {
  matchNo++; // 進行中の対局があれば、その表示を止める
  const no = ++titleNo;
  // ログイン中なら、ランダム戦の成績を読み直してから描き直す(タイトルのままなら)
  if (account?.account && !fresh) account.refresh().then(() => { if (no === titleNo && !$('overlay').hidden) showTitle({ fresh: true }); });
  online?.stopFinding();
  if (online?.active) { online.leave(); history.replaceState(null, '', location.pathname); }
  onlineMatch = false; NAMES = PRACTICE_NAMES.slice(); SEAT_ICONS = [settings.icon, ...CPU_ICONS]; setBadge(PRACTICE_BADGE);
  view.started = false; clearUi(); render();
  return showOverlay((card) => {
    const fs = fullscreenButton('sub');
    if (fs) { const r = el('div', null, 'row'); r.append(fs); card.append(r); }
    card.append(iconPicker());
    if (SITE) {
      card.append(el('h2', 'オンラインの部屋'));
      card.append(el('div', '部屋を作って招待リンクを送ると、友達と打てます。空き席は CPU で埋められます。牌山は全員の端末が暗号で混ぜて作り、局が終わるたびに自動で検証します。', 'who'));
      const nameRow = el('div', null, 'choice');
      nameRow.append(el('span', '名前', 'who'));
      const input = document.createElement('input');
      input.maxLength = 12; input.value = settings.name || ''; input.placeholder = '12文字まで'; input.setAttribute('aria-label', '名前');
      input.addEventListener('change', () => { settings.name = cleanName(input.value, ''); input.value = settings.name; store.set('ft.settings', settings); account?.profileChanged(); });
      nameRow.append(input);
      const orow = el('div', null, 'row');
      const make = el('button', '部屋を作る'); make.type = 'button';
      make.addEventListener('click', () => { settings.name = cleanName(input.value, ''); store.set('ft.settings', settings); $('overlay').hidden = true; online.createRoom(); });
      orow.append(make);
      // 招待リンクを貼り付けて入る(ホーム画面から開いたアプリにはアドレス欄がないため)
      const joinRow = el('div', null, 'row');
      const linkIn = document.createElement('input');
      linkIn.className = 'link'; linkIn.placeholder = '招待リンクを貼り付け'; linkIn.setAttribute('aria-label', '招待リンク');
      const join = el('button', '入る', 'sub'); join.type = 'button';
      const joinMsg = el('div', '', 'who'); joinMsg.setAttribute('aria-live', 'polite');
      join.addEventListener('click', () => {
        const m = linkIn.value.trim().match(/(?:#|^)([A-Za-z0-9_-]{22})$/);
        if (!m) { joinMsg.textContent = '招待リンクの形ではありません'; return; }
        settings.name = cleanName(input.value, ''); store.set('ft.settings', settings);
        $('overlay').hidden = true;
        history.replaceState(null, '', '#' + m[1]);
        online.enter(m[1]);
      });
      joinRow.append(linkIn, join);
      card.append(nameRow, orow, joinRow, joinMsg);
      card.append(account.box(() => showTitle({ fresh: true }), { withName: false }));
      if (account.account) card.append(randomBox());
      // iPhone のブラウザ: 全画面にする機能がないので、バーを小さくする方法とホーム画面に追加する方法を案内する
      if (IOS_BROWSER) card.append(el('div', IOS_HINT, 'who'));
    }
    card.append(el('h2', '練習卓'));
    card.append(el('div', 'あなたと CPU で打つ練習用の卓です(四人打ちは CPU 3人、三人打ちは CPU 2人。この端末の中だけで動き、山の暗号は使いません)。', 'who'));
    // 始めるボタンを先に置き、ルールはその下で選ぶ
    const row = el('div', null, 'row');
    const rec = el('button', '成績表', 'sub'); rec.type = 'button';
    rec.addEventListener('click', () => { $('overlay').hidden = true; showRecords().then(showTitle); });
    const go = el('button', '対局を始める'); go.type = 'button';
    go.addEventListener('click', () => { $('overlay').hidden = true; startMatch(); });
    row.append(rec, go);
    card.append(row, ruleBox(true), voiceBox());
    const credits = voiceCredits();
    card.append(el('div', credits.length ? '音声: ' + credits.join('、') : '音声: 端末の読み上げ機能(VOICEVOX の声は準備中)', 'who'));
    // 説明ページ(サーバーから配るページだけ。web/pages)
    if (SITE) {
      const links = el('nav', null, 'links');
      links.setAttribute('aria-label', '説明ページ');
      for (const [href, label] of [['/fairness', '公平性のしくみ'], ['/verify', '検証する'], ['/terms', '利用規約'], ['/privacy', 'プライバシーポリシー'], ['https://github.com/kinoski-glitch/fairly-tiles', 'ソースコード']]) {
        const a = el('a', label); a.href = href;
        if (href.startsWith('https:')) { a.target = '_blank'; a.rel = 'noopener'; }
        links.append(a);
      }
      card.append(links);
    }
  });
}

// 成績表。練習卓はこの端末のブラウザに保存した記録(消せる)、オンラインは部屋の記録(ログの結果から作る)
function showRecords({ records: recs = records, title = '成績表', note = (n) => `この端末のブラウザに保存した ${n} 対局の記録です。`, local = recs === records } = {}) {
  return showOverlay((card, close) => {
    card.append(el('h2', title));
    card.append(el('div', note(recs.length), 'who'));
    if (recs.length) {
      // プレイヤーごとの集計(列が多いので、表だけ横にスクロールできる)
      const pct = (x) => (x === null ? '—' : (x * 100).toFixed(1) + '%');
      const num = (x, d = 0) => (x === null ? '—' : x.toFixed(d));
      const cols = [
        ['名前', (x) => x.name, false], ['対局', (x) => String(x.games)], ['成績', (x) => fmtScore(x.total)],
        ['平均順位', (x) => num(x.avgRank, 2)], ['1位', (x) => String(x.ranks[0])], ['2位', (x) => String(x.ranks[1])],
        ['3位', (x) => String(x.ranks[2])], ['4位', (x) => String(x.ranks[3])], ['局数', (x) => String(x.stats.rounds)],
        ['和了率', (x) => pct(x.agariRate)], ['ツモ率', (x) => pct(x.tsumoRate)], ['放銃率', (x) => pct(x.houjuuRate)],
        ['立直率', (x) => pct(x.riichiRate)], ['副露率', (x) => pct(x.furoRate)], ['平均和了点', (x) => num(x.avgAgari)],
        ['平均放銃点', (x) => num(x.avgHoujuu)], ['平均ドラ', (x) => num(x.avgDora, 2)], ['流局時聴牌率', (x) => pct(x.tenpaiRate)], ['焼き鳥', (x) => String(x.stats.yakitori)], ['チップ', (x) => signed(x.stats.chips)],
      ];
      const sum = totals(recs);
      const wrap = el('div', null, 'scroll');
      const t = el('table');
      const head = el('tr'); for (const [h, , isNum] of cols) head.append(el('td', h, isNum === false ? 'who' : 'num who'));
      t.append(head);
      for (const x of sum) {
        const tr = el('tr');
        for (const [, f, isNum] of cols) tr.append(el('td', f(x), isNum === false ? '' : 'num'));
        t.append(tr);
      }
      wrap.append(t);
      card.append(wrap);
      // 役の回数(多い順)
      for (const x of sum) {
        const list = Object.entries(x.stats.yaku).sort((a, b) => b[1] - a[1]);
        if (!list.length) continue;
        const line = el('div', null, 'yaku');
        line.append(el('b', x.name), el('span', list.map(([n, c]) => `${n} ${c}`).join('・')));
        card.append(line);
      }
      // 対局ごと(新しい順に20対局)。練習卓は席の名前が決まっているので列にし、部屋は順位の順に並べる
      const g = el('table');
      const when = (iso) => { const d = new Date(iso); return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
      const gh = el('tr'); for (const h of ['#', '終了', ...(local ? PRACTICE_NAMES : ['順位と成績'])]) gh.append(el('td', h, h === '#' || h === '終了' || !local ? 'who' : 'num who'));
      g.append(gh);
      recs.slice().reverse().slice(0, 20).forEach((rec) => {
        const tr = el('tr');
        tr.append(el('td', String(rec.n ?? recs.indexOf(rec) + 1)), el('td', when(rec.endedAt)));
        if (local) for (const n of PRACTICE_NAMES) { const p = rec.players.find((x) => x.name === n); tr.append(el('td', p ? fmtScore(p.score) : '', 'num')); }
        else tr.append(el('td', rec.players.slice().sort((a, b) => a.rank - b.rank).map((p) => `${p.rank}位 ${p.name} ${fmtScore(p.score)}`).join('・')));
        g.append(tr);
      });
      card.append(g);
    }
    // CSV: コピーして表計算ソフトに貼り付ける(対局ごとの集計と、役の回数の2種類)
    const csvs = { game: toCsv(recs), yaku: yakuCsv(recs) };
    const area = el('textarea'); area.id = 'csv'; area.readOnly = true; area.value = csvs.game; area.rows = 4;
    area.setAttribute('aria-label', '成績表の CSV');
    const status = el('div', '', 'who'); status.setAttribute('aria-live', 'polite');
    const row = el('div', null, 'row');
    const copyBtn = (label, key) => {
      const b = el('button', label, 'sub'); b.type = 'button';
      b.addEventListener('click', () => {
        area.value = csvs[key];
        const fallback = () => { area.focus(); area.select(); status.textContent = 'コピーできなかったので、選択した文字をコピーしてください'; };
        try { navigator.clipboard.writeText(csvs[key]).then(() => { status.textContent = `${label.replace('をコピー', '')}をコピーしました`; }, fallback); } catch { fallback(); }
      });
      return b;
    };
    const copy = copyBtn('対局の CSV をコピー', 'game');
    const copyYaku = copyBtn('役の CSV をコピー', 'yaku');
    let armed = false;
    const clear = el('button', '記録を消す', 'sub'); clear.type = 'button';
    clear.addEventListener('click', () => {
      if (!armed) { armed = true; clear.textContent = 'もう一度押すと消えます'; return; }
      records = []; store.set('ft.records', records); close();
    });
    const back = el('button', '戻る'); back.type = 'button'; back.addEventListener('click', close);
    if (local) row.append(clear);
    row.append(copy, copyYaku, back);
    card.append(area, status, row);
  });
}

// ---- 人の席の受け取り口 ------------------------------------------------------------
// 届いた順に1つずつ処理する。ほかの人の打牌は少し間を置いて見せる
function attachHuman(client, no) {
  const queue = [];
  const cancelled = new Set();
  let busy = false, currentAsk = null;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const live = () => no === matchNo; // 退出したら、古い対局の表示はしない
  async function pump() {
    if (busy) return;
    busy = true;
    while (queue.length && live()) {
      const m = queue.shift();
      if (m.t === 'event') {
        const ev = m.ev;
        if (ev.type === 'verified') { onVerified(ev); continue; }
        if (onlineEvent(ev)) continue;
        // 読み直し(リロード)などで出来事がたまっているときは、間を置かずに進める
        const behind = queue.length > 6;
        const wait = (ms) => (behind ? Promise.resolve() : sleep(ms));
        view.apply(ev);
        if (ev.type === 'roundStart') { view.started = true; ui.selected = null; }
        idle();
        render();
        announce(ev);
        if (ev.type === 'discard' && ev.seat !== view.seat) await wait(420);
        else if (ev.type === 'call') await wait(600);
        else if (ev.type === 'roundStart') await Promise.race([narrateRound(ev), wait(settings.sound ? 2200 : 300)]);
        else if (ev.type === 'agari') { await wait(1200); if (!behind) await showResult(ev); }
        else if (ev.type === 'ryuukyoku') { await wait(600); if (!behind) await showResult(ev); }
        else if (ev.type === 'matchEnd') { onMatchEnd(ev); await showFinal(ev); }
      } else if (m.t === 'ask') {
        if (cancelled.has(m.id)) continue; // 着く前に時間切れになった問い
        currentAsk = m.id;
        const action = m.type === 'turn' ? await askTurn(m) : await askCall(m);
        currentAsk = null;
        if (action) client.send({ t: 'answer', id: m.id, action });
      }
    }
    busy = false;
  }
  client.onMessage((m) => {
    if (m.t === 'cancel') { // 時間切れ: 答えている途中の問いを閉じる
      if (currentAsk === m.id && ui.cancel) ui.cancel(); else cancelled.add(m.id);
      return;
    }
    queue.push(m); pump();
  });
}

// #auto: 自分の席も CPU が打ち、結果もすぐ閉じる(画面の通し確認用)
const AUTO = location.hash === '#auto';
const REPLAY = SITE ? replayFromUrl() : null;
function autoClient(client) {
  // 画面の受け取り口(view の更新と描画)を通してから CPU に渡す
  attachCpu({
    onMessage: (fn) => client.onMessage((m) => {
      if (m.t === 'event' && m.ev.type === 'verified') { onVerified(m.ev); return; }
      if (m.t === 'event' && onlineEvent(m.ev)) return;
      if (m.t === 'event') { view.apply(m.ev); if (m.ev.type === 'roundStart') view.started = true; render(); if (m.ev.type === 'matchEnd') { window.__matchEnd = m.ev; onMatchEnd(m.ev); showFinal(m.ev); } }
      fn(m);
    }),
    send: (m) => client.send(m),
  });
}

let matchNo = 0;
let currentRules = null;
function startMatch() {
  const no = ++matchNo;
  currentRules = rulesFromSettings();
  const n = playersOf(currentRules); // 三人打ちは CPU 2人
  onlineMatch = false; NAMES = PRACTICE_NAMES.slice(0, n); SEAT_ICONS = [settings.icon, ...CPU_ICONS].slice(0, n); setBadge(PRACTICE_BADGE);
  assignVoices();
  const links = Array.from({ length: n }, () => createLocalLink());
  if (AUTO) autoClient(links[0].client); else attachHuman(links[0].client, no);
  for (let s = 1; s < n; s++) attachCpu(links[s].client);
  view.started = false;
  clearUi(); ui.selected = null;
  playMatch({ conns: links.map((l) => l.host), rules: currentRules })
    .catch((e) => { if (no === matchNo) { console.error(e); setPrompt('エラーが起きました: ' + e.message); } });
}

// 画面右上の切り替え: 鳴かない・音
function setupToggles() {
  const box = $('toggles');
  const make = (key, label, apply) => {
    const b = el('button', label, 'toggle'); b.type = 'button';
    const sync = () => { b.setAttribute('aria-pressed', String(!!settings[key])); b.textContent = `${label}: ${settings[key] ? 'オン' : 'オフ'}`; };
    b.addEventListener('click', () => { settings[key] = !settings[key]; store.set('ft.settings', settings); sync(); apply?.(); });
    sync(); box.append(b);
  };
  // 牌譜の再生は静かにする(鳴かない・音の切り替えは出さない)
  if (REPLAY) setSoundEnabled(false);
  else {
    make('noCall', '鳴かない');
    make('sound', '音', () => setSoundEnabled(settings.sound));
    setSoundEnabled(settings.sound);
  }
  const fs = fullscreenButton('toggle');
  if (fs) box.append(fs);
}
// 全画面の切り替えボタン(Android の Chrome・パソコン・iPad。iPhone の Safari にはこの機能がないので、ボタンを出さない)
async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else {
      await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      try { await screen.orientation?.lock?.('landscape'); } catch { /* 向きを固定できない端末 */ }
    }
  } catch { /* 全画面にできなかった */ }
}
const fsSyncs = new Set();
document.addEventListener('fullscreenchange', () => { for (const f of fsSyncs) f(); fit(); });
function fullscreenButton(cls) {
  if (!document.fullscreenEnabled || /iPhone|iPod/.test(navigator.userAgent)) return null;
  const b = el('button', '全画面', cls); b.type = 'button';
  const sync = () => { const on = !!document.fullscreenElement; b.setAttribute('aria-pressed', String(on)); b.textContent = on ? '全画面をやめる' : '全画面にする'; };
  b.addEventListener('click', toggleFullscreen);
  fsSyncs.add(sync); sync();
  return b;
}
// パソコンでは、鳴きの選択が出ているとき右クリックで「スキップ」
stage.addEventListener('contextmenu', (e) => { if (ui.skip) { e.preventDefault(); ui.skip(); } });
// スマホは画面を触るまで音を出せないので、最初の操作で音を準備する
window.addEventListener('pointerdown', unlock, { capture: true });
window.addEventListener('keydown', unlock, { capture: true });

// ---- オンライン(サーバーから配るページだけ) ----
const PRACTICE_BADGE = '練習卓(CPU戦・山の暗号は使っていません)';
let onlineMatch = false, verifiedCount = 0, onlineBadge = '';
let replayLink = null; // いまの対局の牌譜を見るアドレス(終局の画面の「牌譜を見る」)
let proxyNote = '';
function setBadge(text) { $('badge').textContent = text + proxyNote; }
// 待っている相手などの知らせ(null で隠す)
function setWait(text) { const w = $('wait'); w.hidden = !text; w.textContent = text || ''; }
// オンラインだけの出来事: 代走の席・局後の切断の罰・対局の中断。扱ったら true
function onlineEvent(ev) {
  switch (ev.type) {
    case 'members': {
      const names = ev.proxy.map((s) => NAMES[s]);
      proxyNote = names.length ? `・代走: ${names.join('、')}` : '';
      setBadge(onlineBadgeText());
      if (ev.proxy.includes(view.seat)) setWait('接続が切れていたため、この局はあなたの席を代走(ツモ切り)しています。次の局から戻ります');
      else if ($('wait').textContent.startsWith('接続が切れていたため')) setWait(null);
      return true;
    }
    case 'penalty':
      flash(`${NAMES[ev.seat]}さんが局の終わったあとに切断したので、局の結果はそのままにして、満貫払いの罰を足しました`);
      return true;
    case 'matchAborted': return true; // 画面の表示は online.js(中断の知らせ)
    default: return false;
  }
}
// しばらく出してから消す知らせ
function flash(text, ms = 6000) {
  setPrompt(text);
  setTimeout(() => { if (prompt.textContent === text) setPrompt(null); }, ms);
}
const onlineBadgeText = () => (verifiedCount ? `${onlineBadge}・検証OK(${verifiedCount}局)` : onlineBadge);
function onVerified(ev) {
  if (ev.ok === null) { flash(`この局は検証できませんでした: ${ev.reason}`); return; }
  if (ev.ok) { verifiedCount++; setBadge(onlineBadgeText()); }
  else {
    const who = ev.seat === null || ev.seat === undefined ? '' : `${NAMES[ev.seat]} の`;
    setBadge(`${onlineBadge}・検証NG`);
    setPrompt(`局後の検証で${who}ルール違反が見つかりました: ${ev.reason}`);
  }
}
const online = SITE ? createOnline({
  el, settings, showOverlay, showTitle, ruleBox, rulesFromSettings, showRecords,
  // 招待リンクから直接入った人も、部屋の画面からアカウントを作れるように
  accountBox: (rerender) => account?.box(rerender, { heading: false }),
  iosHint: IOS_BROWSER ? IOS_HINT : null,
  myVoice: () => settings.myVoice ?? defaultVoices()[0] ?? null,
  toast: (text) => setPrompt(text),
  setWait,
  fatal: (text) => { setPrompt(text); setBadge(`${onlineBadge}・中断`); },
  // 通しの確認用: この端末に ft.auto を入れておくと、自分の席も CPU が打つ(練習卓の #auto と同じ)
  attachHuman: (client) => (store.get('ft.auto', false) ? autoClient(client) : attachHuman(client, matchNo)),
  getAuto: () => store.get('ft.auto', false) === true,
  setAuto: (on) => store.set('ft.auto', !!on),
  beginOnline({ names, voices, icons = [], seat, cpu, rules, drawn, replay = null }) {
    SEAT_ICONS = names.map((_, s) => iconIndex(icons[s]));
    replayLink = replay ? replayUrl(replay.room, replay.match) : null;
    matchNo++;
    onlineMatch = true; verifiedCount = 0;
    NAMES = names.map((n, s) => (s === seat ? `${n}(あなた)` : n));
    // 声: 各自が選んだ声。選んでいない席(CPU など)には、ほかと重ならない声を割り当てる
    const all = voicePacks().map((p) => p.style);
    const used = voices.filter((v) => all.includes(v));
    const spare = [...new Set([...defaultVoices(), ...all])].filter((v) => !used.includes(v));
    setSeatVoices(voices.map((v) => (all.includes(v) ? v : spare.shift() ?? all[0] ?? null)));
    currentRules = rules;
    onlineBadge = `${names.length}人で混ぜた山` + (cpu ? '(CPU入り)' : '');
    proxyNote = '';
    setBadge(onlineBadge);
    view.started = false; clearUi(); ui.selected = null; render();
    // 場決めの結果(席の番号 = 東南西北)
    if (drawn) flash(`場決め: ${names.map((n, s) => `${WIND[s]} ${n}`).join('・')}(あなたは${WIND[seat]}家)`, 5000);
  },
}) : null;
// アカウント(パスキーでのログイン。サーバーから配るページだけ)
const account = SITE ? createAccount({
  el, settings, showOverlay,
  saveSettings: () => store.set('ft.settings', settings),
  devicePubProof: (id) => online.deviceProof(id),
}) : null;
if (SITE) window.addEventListener('hashchange', () => { const r = roomFromHash(); if (r) online.enter(r); });

// 牌譜の再生(サーバーから配るページだけ。/?replay=<部屋の番号>&m=<対局>&r=<局>)
const replay = REPLAY ? createReplay({
  el, tileEl, showOverlay, showResult, setBadge,
  stage, toggles: $('toggles'),
  hideOverlay: () => { const ov = $('overlay'); ov.hidden = true; ov.replaceChildren(); },
  overlayOpen: () => !$('overlay').hidden,
  setTable({ view: v, names, icons, open }) {
    view = v; NAMES = names.slice(); SEAT_ICONS = icons.map((x) => iconIndex(x)); openHands = open;
    ui.selected = null; ui.selectable = null; ui.dim = null;
    render();
  },
}) : null;

loadAtlas().then(async () => {
  setupToggles(); assignVoices(); fit();
  if (replay) { replay.start(REPLAY); return; }
  if (account) await account.init(); // ログイン中なら、名前とアイコンはアカウントのもの
  if (AUTO) startMatch();
  else if (SITE && roomFromHash()) online.enter(roomFromHash());
  else showTitle();
});

