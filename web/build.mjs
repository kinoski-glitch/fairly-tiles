// 画面をまとめる。牌の画像はスクリプトの中に埋め込む。
//   web/dist/play.html  練習卓(claude.ai の試作ページ。1つのファイル)
//   web/dist/site/      サーバーから配るページ(オンラインの部屋も使える。wrangler.jsonc の assets)
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const atlasDir = path.join(here, '..', 'assets', 'tiles', 'atlas');

// 'atlas' という名前で、sprites.json と画像(data: URI)を読み込めるようにする
const atlasPlugin = {
  name: 'atlas',
  setup(b) {
    b.onResolve({ filter: /^atlas$/ }, () => ({ path: 'atlas', namespace: 'atlas' }));
    b.onLoad({ filter: /.*/, namespace: 'atlas' }, () => {
      const sprites = JSON.parse(fs.readFileSync(path.join(atlasDir, 'sprites.json'), 'utf8'));
      const images = {};
      for (const f of fs.readdirSync(atlasDir)) if (f.endsWith('.webp')) {
        images[f.replace(/\.webp$/, '')] = 'data:image/webp;base64,' + fs.readFileSync(path.join(atlasDir, f)).toString('base64');
      }
      return { contents: 'export default ' + JSON.stringify({ sprites, images }), loader: 'js' };
    });
  },
};

// 'voices' という名前で、声の一覧(クレジット・既定の割り当て・言葉の読み)を読み込めるようにする。
// 声のまとまりは別ファイル(dist/voices/<スタイルID>.json、ナレーションは n.json)にして、使う分だけ読み込む。
// 声の一覧(assets/voice/voices.json)は公開リポジトリにあり、音声(mp3)は非公開のリポジトリにある(設計書「声の置き場所」)。
// 音声の場所は VOICE_AUDIO_DIR で変えられる(既定は assets/voice)。音声がなくても、スクリプト(app.js)は同じものができる
const voiceDir = path.join(here, '..', 'assets', 'voice');
const audioDir = process.env.VOICE_AUDIO_DIR ? path.resolve(process.env.VOICE_AUDIO_DIR) : voiceDir;
const voiceOut = path.join(here, 'dist', 'voices');
let voicesMissing = 0;
const voicesPlugin = {
  name: 'voices',
  setup(b) {
    b.onResolve({ filter: /^voices$/ }, () => ({ path: 'voices', namespace: 'voices' }));
    b.onLoad({ filter: /.*/, namespace: 'voices' }, () => {
      // 言葉の読みは、声がなくても入れる(端末の読み上げで代わりに喋るときに使う)
      const vocab = JSON.parse(fs.readFileSync(path.join(here, '..', 'tools', 'voice', 'vocab.json'), 'utf8'));
      const mf = path.join(voiceDir, 'voices.json');
      const meta = { packs: {}, defaults: [], narrator: null, vocab };
      if (fs.existsSync(mf)) {
        const manifest = JSON.parse(fs.readFileSync(mf, 'utf8'));
        // 音声のまとまりを作る。音声が1つでも足りない声は作らない(画面では端末の読み上げで代わりに喋る)
        const pack = (id, files) => {
          const data = {};
          for (const [key, fn] of Object.entries(files)) {
            const f = path.join(audioDir, fn);
            if (!fs.existsSync(f)) { voicesMissing++; return; }
            data[key] = `data:audio/${fn.endsWith('.wav') ? 'wav' : 'mpeg'};base64,` + fs.readFileSync(f).toString('base64');
          }
          fs.writeFileSync(path.join(voiceOut, `${id}.json`), JSON.stringify(data));
        };
        for (const [id, p] of Object.entries(manifest.packs || {})) {
          pack(id, p.files);
          meta.packs[id] = { style: p.style, name: p.name, styleName: p.styleName, credit: p.credit };
        }
        if (manifest.narrator) {
          pack('n', manifest.narrator.files);
          const { files, ...rest } = manifest.narrator;
          meta.narrator = rest;
        }
        meta.defaults = manifest.defaults || [];
      }
      return { contents: 'export default ' + JSON.stringify(meta), loader: 'js' };
    });
  },
};

fs.rmSync(voiceOut, { recursive: true, force: true });
fs.mkdirSync(voiceOut, { recursive: true });

// 1. 練習卓(claude.ai で見る試作のページ。1つのファイルにまとめる)
const bundle = async (site) => (await build({
  entryPoints: [path.join(here, 'src', 'main.js')], bundle: true, format: 'iife', minify: true, write: false,
  target: 'es2020', legalComments: 'inline', plugins: [atlasPlugin, voicesPlugin], define: { __SITE__: String(site) },
})).outputFiles[0].text;
const js = await bundle(false);
if (js.includes('</script')) throw new Error('bundle contains </script');
const page = fs.readFileSync(path.join(here, 'page.html'), 'utf8');
const html = page.replace('/*BUNDLE*/', () => js);
fs.mkdirSync(path.join(here, 'dist'), { recursive: true });
fs.writeFileSync(path.join(here, 'dist', 'play.html'), html);
console.log('page', (html.length / 1024).toFixed(1), 'KB');

// 2. サーバー(Cloudflare Workers)から配るページ(web/dist/site)。オンラインの部屋も使える。
// 厳しい CSP(外部も、ページの中に書いたスクリプトも動かさない)に合わせて、スクリプトと見た目は別ファイルにする
const site = path.join(here, 'dist', 'site');
fs.rmSync(site, { recursive: true, force: true });
fs.mkdirSync(site, { recursive: true });
const css = page.slice(page.indexOf('<style>') + 7, page.indexOf('</style>'));
const body = page.slice(page.indexOf('</style>') + 8, page.indexOf('<script>')).trim();
const title = (page.match(/<title>(.*?)<\/title>/) || [])[1] || 'fairly-tiles';
fs.writeFileSync(path.join(site, 'app.css'), css);
fs.writeFileSync(path.join(site, 'app.js'), await bundle(true));
fs.writeFileSync(path.join(site, 'index.html'), `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#132629">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="fairly-tiles">
<link rel="manifest" href="manifest.webmanifest">
<link rel="apple-touch-icon" href="apple-touch-icon.png">
<title>${title.replace('練習卓', 'オンライン麻雀')}</title>
<link rel="stylesheet" href="app.css">
<script src="app.js" defer></script>
</head>
<body>
${body}
</body>
</html>
`);
fs.cpSync(voiceOut, path.join(site, 'voices'), { recursive: true });
if (voicesMissing) console.log(`声の音声が見つからないので、声のまとまりを作らなかった(${audioDir})。画面では端末の読み上げで喋る`);
// ホーム画面に追加したときの設定とアイコン(web/static)
fs.cpSync(path.join(here, 'static'), site, { recursive: true });
// 3. 説明ページ(web/pages/*.html。公平性のしくみ・検証・利用規約・プライバシーポリシー)。
// 各ファイルは本文だけ。先頭の <!-- title: … --> と <!-- description: … --> を読み、共通の頭と足を付けて site/ に書く。
// <!-- script: 名前 --> があれば web/src/名前-page.js をまとめて 名前.js として配る(ページに書いたスクリプトは CSP で動かないため)
const PAGES = [['fairness', '公平性のしくみ'], ['verify', '検証する'], ['terms', '利用規約'], ['privacy', 'プライバシーポリシー']];
const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const navOf = (cur) => [['/', '麻雀を打つ'], ...PAGES.map(([n, label]) => ['/' + n, label])]
  .map(([href, label]) => `<a href="${href}"${href === '/' + cur ? ' aria-current="page"' : ''}>${label}</a>`).join('\n');
// ソースコード(公開リポジトリ。設計書「段階6: コードの公開」)
const SOURCE_URL = 'https://github.com/kinoski-glitch/fairly-tiles';
fs.copyFileSync(path.join(here, 'pages', 'pages.css'), path.join(site, 'pages.css'));
for (const [name] of PAGES) {
  const file = path.join(here, 'pages', name + '.html');
  if (!fs.existsSync(file)) continue;
  const src = fs.readFileSync(file, 'utf8');
  const meta = (k) => (src.match(new RegExp(`<!-- ${k}: (.*?) -->`)) || [])[1] || '';
  const script = meta('script');
  if (script) {
    const out = (await build({
      entryPoints: [path.join(here, 'src', script + '-page.js')], bundle: true, format: 'iife', minify: true, write: false,
      target: 'es2020', legalComments: 'inline',
    })).outputFiles[0].text;
    fs.writeFileSync(path.join(site, script + '.js'), out);
  }
  fs.writeFileSync(path.join(site, name + '.html'), `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#132629">
<meta name="description" content="${esc(meta('description'))}">
<title>${esc(meta('title'))} — fairly-tiles</title>
<link rel="stylesheet" href="pages.css">
${script ? `<script src="${script}.js" defer></script>\n` : ''}</head>
<body>
<header class="top"><a class="home" href="/">fairly-tiles</a><nav>
${navOf(name)}
</nav></header>
<main>
${src.replace(/<!-- (title|description|script): .*? -->\n?/g, '').trim()}
</main>
<footer class="bottom"><nav>
${navOf(name)}
<a href="${SOURCE_URL}">ソースコード</a>
</nav>運営すら信用しなくていい、オンライン麻雀</footer>
</body>
</html>
`);
}

// 配るときに付けるヘッダー(Cloudflare の静的ファイルの _headers)
fs.writeFileSync(path.join(site, '_headers'), `/*
  Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Cross-Origin-Opener-Policy: same-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()
/app.js
  Cache-Control: no-cache
/app.css
  Cache-Control: no-cache
/index.html
  Cache-Control: no-cache
/pages.css
  Cache-Control: no-cache
/version.txt
  Cache-Control: no-cache
${PAGES.map(([n]) => `/${n}\n  Cache-Control: no-cache\n/${n}.js\n  Cache-Control: no-cache`).join('\n')}
`);
console.log('site', fs.readdirSync(site).join(' '));
