// 花牌の絵柄見本(A: 絵柄、B: 大きな字)を1枚のページにする: tools/tiles/dist/flowers-sample.html
// 平面の原画(SVG)で並べる。採用が決まったら Blender で描き出す。
const fs = require('fs');
const path = require('path');
const T = require('./tiles.js');
const base = Object.assign({}, T.STYLES.t3, { face: '#faf6ea', body: '#fffdf6' });
T.STYLES.sampleA = Object.assign({}, base, { flower: 'pict' });
T.STYLES.sampleB = Object.assign({}, base, { flower: 'kanji' });
const FL = ['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'H7', 'H8'];
const svg = (style, id, w) => T.tileSVG(style, id).replace('<svg ', `<svg width="${w}" height="${Math.round(w * 88 / 64)}" role="img" aria-label="${T.FLOWER[id] || id}" `);
const big = (style) => FL.map((id) => `<figure>${svg(style, id, 72)}<figcaption>${T.FLOWER[id]}</figcaption></figure>`).join('');
const small = (style) => ['1m', '2p', 'E', 'C', ...FL].map((id) => svg(style, id, 38)).join('');

const html = `<title>花牌の絵柄見本</title>
<meta name="claude:viewport-fit-sides" content="cover">
<style>
/* layout: A と B を上下に並べ、それぞれ大きな見本と実際の大きさ(手牌1枚38px)を見せる */
:root {
  --bg: #eef0ea; --surface: #ffffff; --ink: #1e2622; --muted: #5a675f; --line: #d4dad3; --felt: #1f3c42; --accent: #9b6a34;
  --f-body: 'Hiragino Sans', 'Hiragino Kaku Gothic ProN', 'Noto Sans JP', 'Yu Gothic', system-ui, sans-serif;
}
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --bg: #121816; --surface: #1a2320; --ink: #e5ece7; --muted: #a2b2a9; --line: #2c3a34; --felt: #183034; --accent: #d9a86a; color-scheme: dark } }
:root[data-theme="dark"] { --bg: #121816; --surface: #1a2320; --ink: #e5ece7; --muted: #a2b2a9; --line: #2c3a34; --felt: #183034; --accent: #d9a86a; color-scheme: dark }
body { background: var(--bg); color: var(--ink); font-family: var(--f-body); font-size: 15px; line-height: 1.7;
  padding-left: max(16px, env(safe-area-inset-left, 0px)); padding-right: max(16px, env(safe-area-inset-right, 0px)); padding-block: 0; }
main { max-width: 760px; margin: 0 auto; padding-block: 24px 40px; display: grid; gap: 18px; }
h1 { font-size: 22px; margin: 0; text-wrap: balance; }
h2 { font-size: 17px; margin: 0; display: flex; gap: 10px; align-items: baseline; flex-wrap: wrap; text-wrap: balance; }
h2 .tag { font-size: 13px; font-weight: 500; color: var(--muted); }
p { margin: 0; max-width: 40em; }
.muted { color: var(--muted); font-size: 13px; }
section { background: var(--surface); border: 1px solid var(--line); border-radius: 12px; padding: 16px; display: grid; gap: 12px; min-width: 0; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(76px, 1fr)); gap: 8px 6px; }
figure { margin: 0; display: grid; justify-items: center; gap: 2px; }
figcaption { font-size: 13px; color: var(--muted); }
.felt { background: var(--felt); border-radius: 10px; padding: 10px; display: flex; flex-wrap: wrap; gap: 2px; align-items: flex-end; }
.felt svg { flex: none; }
.label { font-size: 12px; color: var(--muted); letter-spacing: .04em; }
dl { margin: 0; display: grid; grid-template-columns: auto 1fr; gap: 4px 12px; font-size: 14px; }
dt { font-weight: 700; } dd { margin: 0; min-width: 0; }
svg { max-width: 100%; height: auto; }
</style>
<main>
  <header style="display:grid;gap:6px">
    <h1>花牌の絵柄見本</h1>
    <p>季節(春夏秋冬)と四君子(梅蘭菊竹)の8枚を、2つの描き方で並べました。平面の原画で、採用が決まったら3Dの牌として描き出します。</p>
  </header>
  <section aria-labelledby="rule">
    <h2 id="rule">肩の決まり(A・B 共通)</h2>
    <dl>
      <dt>季節</dt><dd>左肩に数字(赤)。A は右肩に名前</dd>
      <dt>四君子</dt><dd>右肩に数字(青緑)。A は左肩に名前</dd>
      <dt>数字</dt><dd>対応する席。1 東・2 南・3 西・4 北(東家の花は春と梅)</dd>
    </dl>
  </section>
  <section aria-labelledby="a">
    <h2 id="a">A 絵柄<span class="tag">中央に絵柄(オリジナル)、肩に名前と数字</span></h2>
    <div class="grid">${big('sampleA')}</div>
    <div class="label">実際の大きさ(手牌1枚38px)。左の4枚はほかの牌との比較</div>
    <div class="felt">${small('sampleA')}</div>
  </section>
  <section aria-labelledby="b">
    <h2 id="b">B 大きな字<span class="tag">中央に名前の字、肩に数字</span></h2>
    <div class="grid">${big('sampleB')}</div>
    <div class="label">実際の大きさ(手牌1枚38px)。左の4枚はほかの牌との比較</div>
    <div class="felt">${small('sampleB')}</div>
  </section>
  <p class="muted">絵柄は春が蝶、夏が蓮、秋が紅葉と月、冬が雪の結晶、梅・蘭・菊・竹はそれぞれの植物です。勝負に関わる情報(どの花か・どの席か)は字と位置でも分かるので、色だけには頼っていません。</p>
</main>
`;
const out = path.join(__dirname, 'dist', 'flowers-sample.html');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, html);
console.log(out, (html.length / 1024).toFixed(1) + ' KB');
