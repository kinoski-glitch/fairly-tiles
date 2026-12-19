// 配っているコードを確かめる(設計書「段階6: コードの公開」の「配っているコードを確かめる」)。
// 本番(など)が配っているファイルを取ってきて、手元で作ったファイル(web/dist/site)とハッシュで比べる。
//
//   npm ci && npm run web:build
//   node tools/audit/check-site.mjs [サイトのアドレス]
//
// 同じコミットからは、いつ誰が作っても同じファイルができる。サイトの /version.txt に、本番を作ったコミットの番号がある。
// 声の音声(voices/)は公開リポジトリにないので比べない。_headers はサーバーの設定で、ファイルとしては配られない。
// 確かめられるのは、この道具を使った人に届いたファイルだけ(サーバーが人によって違うファイルを配ると、ほかの人の分は分からない)。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const siteDir = path.join(root, 'web', 'dist', 'site');
const base = (process.argv[2] || 'https://fairly-tiles.kinoski.workers.dev').replace(/\/+$/, '');
const SKIP = (rel) => rel.startsWith('voices/') || rel === '_headers' || rel === 'version.txt';

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const git = (...args) => { try { return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };

// 手元で作ったファイルの一覧(web/dist/site の中を全部)
function listFiles(dir, prefix = '') {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const rel = prefix + ent.name;
    if (ent.isDirectory()) out.push(...listFiles(path.join(dir, ent.name), rel + '/'));
    else out.push(rel);
  }
  return out;
}
// ファイルの置き場所 → 配られるアドレス(Cloudflare は x.html を /x で、index.html を / で配る)
const urlOf = (rel) => {
  if (rel === 'index.html') return base + '/';
  if (rel.endsWith('/index.html')) return base + '/' + rel.slice(0, -'index.html'.length);
  if (rel.endsWith('.html')) return base + '/' + rel.slice(0, -'.html'.length);
  return base + '/' + rel;
};
async function get(url) {
  const res = await fetch(url, { redirect: 'follow', cache: 'no-store', headers: { 'cache-control': 'no-cache' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

if (!fs.existsSync(siteDir)) {
  console.error('web/dist/site がない。先に npm ci と npm run web:build をする');
  process.exit(2);
}

console.log(`比べる相手: ${base}`);
// 1. どのコミットから作られたか
let deployed = null;
try { deployed = (await get(base + '/version.txt')).toString('utf8').trim(); } catch (e) { console.log(`/version.txt を取れなかった(${e.message})`); }
const head = git('rev-parse', 'HEAD');
const dirty = git('status', '--porcelain', '--untracked-files=no');
if (deployed) console.log(`本番を作ったコミット: ${deployed}`);
if (head) console.log(`手元のコミット:       ${head}${dirty ? '(手元に変更あり)' : ''}`);
if (deployed && head && deployed !== head) console.log(`※ コミットが違う。git checkout ${deployed} をして作り直してから比べる`);
if (dirty) console.log('※ 手元に変更があるので、本番と違って当然のファイルがありうる');
console.log('');

// 2. ファイルごとに比べる
let same = 0, diff = 0, fail = 0;
for (const rel of listFiles(siteDir)) {
  if (SKIP(rel)) continue;
  const mine = sha256(fs.readFileSync(path.join(siteDir, rel)));
  let mark;
  try {
    const theirs = sha256(await get(urlOf(rel)));
    if (theirs === mine) { same++; mark = '一致  '; } else { diff++; mark = '違う  '; }
  } catch (e) {
    fail++; mark = `取れない(${e.message})`;
  }
  console.log(`${mark} ${rel}  ${mine.slice(0, 16)}`);
}
console.log('');
console.log(`一致 ${same}・違う ${diff}・取れない ${fail}(声の音声は比べていない)`);
if (diff || fail) {
  console.log('一致しないファイルがある。コミットが同じで手元に変更がないなら、配っているものが公開したコードと違う');
  process.exit(1);
}
console.log('配っているファイルは、すべて手元で作ったものと同じ');
