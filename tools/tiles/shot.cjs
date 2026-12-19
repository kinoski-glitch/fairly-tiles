// Screenshot the preview page at phone-landscape width, both table angles
const { chromium } = require('playwright');
const fs = require('fs');
(async () => {
  const src = process.argv[2], outPrefix = process.argv[3];
  const html = '<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><style>:root{color-scheme:light}body{margin:0}[hidden]{display:none!important}</style></head><body>' + fs.readFileSync(src, 'utf8') + '</body></html>';
  const tmp = src.replace(/\.html$/, '.wrapped.html');
  fs.writeFileSync(tmp, html);
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: Number(process.env.VW || 900), height: 1400 }, deviceScaleFactor: Number(process.env.DPR || 2) });
  page.on('pageerror', (e) => console.log('pageerror:', e.message));
  page.on('console', (m) => { if (m.type() === 'error') console.log('console:', m.text()); });
  await page.goto('file://' + tmp);
  await page.waitForTimeout(800);
  for (const a of ['45', '60']) {
    await page.click('#a' + a);
    await page.waitForTimeout(300);
    const el = await page.$('#wrap');
    await el.screenshot({ path: `${outPrefix}-stage${a}.png` });
  }
  if (process.env.FULL) await page.screenshot({ path: `${outPrefix}-full.png`, fullPage: true });
  await browser.close();
})();
