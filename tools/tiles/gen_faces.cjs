// Face artwork (SVG, the approved "伝統C もう少し白く" design) → high-res PNG textures
const fs = require('fs');
const path = require('path');
const { STYLES, tileInner, ALL_IDS } = require('./tiles.js');
const { chromium } = require('playwright');
STYLES.tex = Object.assign({}, STYLES.t3, { face: '#faf6ea', body: '#fffdf6', edge: '#faf6ea', flatFace: true, flower: 'pict' }); // 花牌は A 案(絵柄)
const OUT = path.join(__dirname, 'faces');
fs.mkdirSync(OUT, { recursive: true });
(async () => {
  const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {}); // CHROMIUM: 入っている Chromium の場所(任意)
  const page = await browser.newPage({ viewport: { width: 600, height: 780 }, deviceScaleFactor: 1 });
  for (const id of [...ALL_IDS, 'back']) {
    const inner = id === 'back' ? '' : tileInner('tex', id);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="2 2 60 78" width="600" height="780" preserveAspectRatio="none"><rect x="0" y="0" width="64" height="88" fill="#faf6ea"/>${inner}</svg>`;
    await page.setContent(`<html><body style="margin:0;background:#faf6ea">${svg}</body></html>`);
    await page.screenshot({ path: path.join(OUT, `${id}.png`), clip: { x: 0, y: 0, width: 600, height: 780 } });
  }
  await browser.close();
  console.log('faces', ALL_IDS.length);
})();
