import * as C from '../../core/src/crypto.js';
import { simulateHand } from '../../core/src/hand.js';

const $ = (id) => document.getElementById(id);
const REF = window.__REF__ || null; // reference numbers measured on the development server
const HOP = 0.1; // assumed seconds per relay through the server
const state = { result: null, bg: [], wake: '未確認', reloaded: false };

const ms = (v) => (v >= 1000 ? (v / 1000).toFixed(2) + ' 秒' : Math.round(v) + ' ms');
const kb = (b) => (b / 1024).toFixed(0) + ' KB';
const sec = (v) => (v / 1000).toFixed(1) + ' 秒';

function derive(t, bytes) {
  const shuffle = t.reencrypt + t.prove;
  const deal = t.dealShares + t.dealOpen;
  return {
    shuffle, verify: t.verify, deal,
    drawSelf: t.drawOpen, drawOther: t.drawShare + t.revealOpen,
    post: t.postHand,
    start: 4 * shuffle + t.verify + deal,
    startPre: deal,
    up: bytes.up, down: bytes.down,
  };
}

const ROWS = [
  ['shuffle', 'シャッフル1回', '自分の番の再暗号化と、正しく混ぜた証明', ms],
  ['verify', '証明の検証1回', 'ほかの人のシャッフルを確かめる', ms],
  ['deal', '配牌', '他家13枚ずつの持ち分づくりと、自分の13枚を開く', ms],
  ['drawSelf', 'ツモ1回(ツモる人)', '3人の持ち分の確認と、牌を開く', ms],
  ['drawOther', 'ツモ1回(ほかの人)', '持ち分づくりと、捨て牌を開く', ms],
  ['post', '局後の検証', '公開された鍵で山全体を開いて確かめる', ms],
];

function renderTable() {
  const d = state.result && state.result.d, r = REF && REF.d;
  $('rows').innerHTML = ROWS.map(([k, name, note, f]) => `
    <tr><th scope="row"><span class="name">${name}</span><span class="note">${note}</span></th>
    <td class="num ${d ? '' : 'empty'}">${d ? f(d[k]) : '—'}</td>
    <td class="num ref">${r ? f(r[k]) : '—'}</td></tr>`).join('');
  const box = (dd) => dd ? `
      <div class="est-line"><span>計算</span><b>${sec(dd.start)}</b></div>
      <div class="est-line"><span>通信の待ち(目安)</span><b>${(HOP * 5).toFixed(1)} 秒</b></div>
      <div class="est-line sub"><span>前の局の間に次の山を作っておく場合</span><b>${sec(dd.startPre + HOP * 1000)}</b></div>
      <div class="est-line sub"><span>1局の通信量(送信 / 受信)</span><b>${kb(dd.up)} / ${kb(dd.down)}</b></div>` : '<p class="muted">計測すると表示されます</p>';
  $('est-me').innerHTML = box(d);
  $('est-ref').innerHTML = box(r);
  renderSummary();
}

function chipFor(s) {
  if (s.startsWith('鍵')) return 0;
  const m = s.match(/^(\d)人目/); if (m) return Number(m[1]);
  return { '配牌': 5, 'ツモと捨て牌': 6, '局後の検証': 7 }[s] ?? -1;
}
function setChip(i) {
  [...$('steps').children].forEach((li, k) => {
    li.className = i < 0 ? '' : k < i ? 'done' : k === i ? 'now' : '';
    if (k === i) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
  });
}
async function runBench() {
  const btn = $('run'); btn.disabled = true;
  const step = $('step');
  const tick = () => new Promise((res) => requestAnimationFrame(() => setTimeout(res, 0)));
  try {
    step.textContent = '準備中(固定の計算表を作成)'; await tick();
    const t0 = performance.now(); C.fixedBases(); C.generators(136);
    const prep = performance.now() - t0;
    step.textContent = '1回目(慣らし)'; await tick();
    await simulateHand({ mode: 'proof', yieldFn: tick, onStep: (s) => { step.textContent = '1回目(慣らし):' + s; setChip(chipFor(s)); } });
    const res = await simulateHand({ mode: 'proof', yieldFn: tick, onStep: (s) => { step.textContent = '2回目(計測):' + s; setChip(chipFor(s)); } });
    state.result = { t: res.t, d: derive(res.t, res.bytesPerPlayer), prep };
    step.textContent = '計測が終わりました。2局とも、すべての証明と局後の検証がOKでした';
    [...$('steps').children].forEach((li) => { li.className = 'done'; li.removeAttribute('aria-current'); });
    renderTable();
  } catch (e) {
    step.textContent = '途中で止まりました:' + (e && e.message ? e.message : e);
  } finally { btn.disabled = false; btn.textContent = 'もう一度計測する'; }
}

// ---- background behaviour ------------------------------------------------------
const STORE = 'mj-bench-bg-v1';
const bg = { on: false, last: 0, hiddenAt: 0, maxGap: 0, ticks: 0, events: [] };
function save() { try { localStorage.setItem(STORE, JSON.stringify({ on: bg.on, rows: state.bg, wake: state.wake, at: Date.now() })); } catch (e) { /* storage may be unavailable */ } }
function load() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE) || 'null');
    if (s && s.rows) { state.bg = s.rows; state.wake = s.wake || state.wake; }
    if (s && s.on) { state.reloaded = true; state.bg.push({ reload: true, at: s.at }); }
  } catch (e) { /* ignore */ }
}
function tickBg() {
  const now = Date.now();
  if (bg.last) { const gap = now - bg.last; if (gap > bg.maxGap) bg.maxGap = gap; }
  if (document.visibilityState === 'hidden') bg.ticks++;
  bg.last = now;
}
function onVisibility() {
  if (!bg.on) return;
  const now = Date.now();
  if (document.visibilityState === 'hidden') { bg.hiddenAt = now; bg.maxGap = 0; bg.ticks = 0; bg.events = []; }
  else if (bg.hiddenAt) {
    tickBg();
    state.bg.push({ away: now - bg.hiddenAt, maxGap: bg.maxGap, ticks: bg.ticks, events: bg.events.slice() });
    bg.hiddenAt = 0; renderBg(); save();
    if (state.wakeWanted) requestWake();
  }
}
function startBg() {
  bg.on = true; bg.last = Date.now();
  setInterval(tickBg, 250);
  $('bg-start').disabled = true; $('bg-start').textContent = '記録中';
  $('bg-status').textContent = '記録中です。画面ロックやアプリの切り替えをして、30秒ほどしたら戻ってください';
  save();
}
function renderBg() {
  const list = $('bg-log');
  if (!state.bg.length) { list.innerHTML = '<li class="muted">まだ記録はありません</li>'; renderSummary(); return; }
  let n = 0;
  list.innerHTML = state.bg.map((r) => {
    if (r.reload) return '<li class="warn"><b>ページが読み込み直されました。</b>離れている間にブラウザがページを閉じた可能性があります</li>';
    n++;
    const over = r.maxGap > 10000;
    return `<li class="${over ? 'warn' : ''}"><b>${n}回目</b> 離れていた ${sec(r.away)}・その間に動けた回数 ${r.ticks}回・いちばん長い停止 ${sec(r.maxGap)}${over ? '<span class="chip">切断判定(10秒)を超える停止</span>' : ''}${r.events.length ? '<span class="ev">' + r.events.join(' → ') + '</span>' : ''}</li>`;
  }).join('');
  renderSummary();
}
async function requestWake() {
  state.wakeWanted = true;
  if (!('wakeLock' in navigator)) { state.wake = '使えない(このブラウザは非対応)'; renderWake(); return; }
  try {
    const lock = await navigator.wakeLock.request('screen');
    state.wake = '使えた';
    lock.addEventListener('release', () => { if (state.wake === '使えた') { state.wake = '使えた(画面を離れると解除)'; renderWake(); } });
  } catch (e) { state.wake = '使えない(' + (e && e.name ? e.name : 'エラー') + ')'; }
  renderWake(); save();
}
function renderWake() { $('wake-status').textContent = state.wake; renderSummary(); }

// ---- summary ---------------------------------------------------------------------
function renderSummary() {
  const L = ['[暗号シャッフル実測 v1]', '端末: ' + navigator.userAgent, 'CPUコア: ' + (navigator.hardwareConcurrency || '不明')];
  const r = state.result;
  if (r) {
    const d = r.d;
    L.push('準備(起動時1回): ' + ms(r.prep));
    for (const [k, name, , f] of ROWS) L.push(name + ': ' + f(d[k]));
    L.push('局の開始までの計算: ' + sec(d.start) + '(事前に作る場合 ' + sec(d.startPre) + ')');
    L.push('1局の通信量: 送信 ' + kb(d.up) + ' / 受信 ' + kb(d.down));
  } else L.push('計算時間: 未計測');
  let n = 0;
  for (const b of state.bg) {
    if (b.reload) { L.push('バックグラウンド: ページの読み込み直しあり'); continue; }
    n++; L.push(`バックグラウンド${n}: 離れていた ${sec(b.away)} / 動けた回数 ${b.ticks} / 最長停止 ${sec(b.maxGap)}${b.events.length ? ' / ' + b.events.join('→') : ''}`);
  }
  if (!n && !state.reloaded) L.push('バックグラウンド: 未記録');
  L.push('Wake Lock: ' + state.wake);
  $('summary').value = L.join('\n');
}
async function copySummary() {
  const ta = $('summary'), msg = $('copy-status');
  try { await navigator.clipboard.writeText(ta.value); msg.textContent = 'コピーしました'; }
  catch (e) { ta.focus(); ta.select(); msg.textContent = '自動でコピーできなかったので、文字を選択しました。長押しでコピーしてください'; }
}

// page lifecycle events are recorded while away
for (const ev of ['freeze', 'resume', 'pagehide', 'pageshow']) {
  addEventListener(ev, () => { if (bg.on && bg.hiddenAt && !bg.events.includes(ev)) bg.events.push(ev); }, { capture: true });
}
document.addEventListener('visibilitychange', onVisibility);

load();
renderTable(); renderBg(); renderWake();
$('run').addEventListener('click', runBench);
$('bg-start').addEventListener('click', startBg);
$('wake').addEventListener('click', requestWake);
$('copy').addEventListener('click', copySummary);
$('bg-clear').addEventListener('click', () => { state.bg = []; state.reloaded = false; renderBg(); save(); });
if (state.reloaded) { startBg(); }
window.__bench = { runBench, state };
