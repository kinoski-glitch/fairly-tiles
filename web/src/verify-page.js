// 検証のページ(/verify)。招待リンクの部屋のログを受け取り、見る人のブラウザの中で全対局を検証し直す。
// 中身は core/src/online/verify.js(検証の道具 tools/audit/verify.mjs と同じ)。この画面は表示だけを受け持つ。
// ログの名前は利用者が入力した文字なので、すべて textContent で表示する(HTML として解釈しない)。
import { fetchRoomLog, verifyRoomLog } from '../../core/src/online/verify.js';

const $ = (id) => document.getElementById(id);
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
const ROOM = /^[A-Za-z0-9_-]{22}$/;

// 招待リンク(…/#部屋の番号)か、部屋の番号だけを受け付ける
function roomOf(text) {
  const t = String(text || '').trim();
  const m = t.match(/#([A-Za-z0-9_-]{22})\s*$/) || t.match(/^([A-Za-z0-9_-]{22})$/);
  return m ? m[1] : null;
}

// names: 席の番号 → 名前(場決めの結果「東 たろう」から)。結果の文の「席0」を名前にする
// replay: 検証OKの局を再生するアドレス(設計書「段階7: 牌譜の再生」)
function roundRow(x, names = [], replay = null) {
  const row = el('div', null, 'round');
  const mark = x.ok === true ? ['検証OK', 'ok'] : x.ok === false ? ['検証NG', 'ng'] : ['検証なし', ''];
  const [kyoku, honba] = x.label.split(' ');
  row.append(el('span', `${x.n}局目 ${kyoku}${honba && honba !== '0本場' ? ' ' + honba : ''}`), el('span', mark[0], mark[1]));
  let text = (x.result || '').replace(/席(\d)/g, (all, s) => names[s] ?? all);
  if (x.ok === true && x.openDuringRound !== undefined) text += `(局の途中に記録だけで開けられた牌 ${x.openDuringRound}/${x.size}枚)`;
  if (x.ok === false) text = String(x.reason).replace(/席 ?(\d)/g, (all, s) => names[s] ?? all);
  if (x.ok === null && x.reason) text += `(${x.reason})`;
  const last = el('span', text);
  if (x.ok === true && replay) {
    const a = el('a', '再生', 'replay'); a.href = replay;
    a.setAttribute('aria-label', `${x.n}局目を再生する`);
    last.append(' ', a);
  }
  row.append(last);
  return row;
}

const namesOf = (m) => (m.seats || []).map((s) => s.replace(/^\S+ /, ''));
const replayOf = (room, m, x) => `/?replay=${room}&m=${m.n}&r=${x.n}`;

async function run(room) {
  const status = $('status'), report = $('report'), go = $('go');
  report.replaceChildren();
  go.disabled = true;
  try {
    status.textContent = '記録を受け取っています…';
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const entries = await fetchRoomLog({ wsUrl: `${proto}//${location.host}/api/rooms/${room}/ws`, room });
    if (!entries.length) { status.textContent = 'この部屋には、まだ記録がありません(部屋の番号を確かめてください)'; return; }
    status.textContent = `記録 ${entries.length}件を受け取りました。検証しています…`;
    // 局を1つ確かめるたびに表示する
    let shown = null, done = 0;
    const rep = await verifyRoomLog(entries, {
      onRound: (row, mr) => {
        if (shown !== mr) { shown = mr; report.append(el('h3', `対局${mr.n}`)); if (mr.seats) report.append(el('p', '場決め: ' + mr.seats.join('・'), 'note')); }
        report.append(roundRow(row, namesOf(mr), replayOf(room, mr, row)));
        status.textContent = `検証しています…(${++done}局)`;
      },
    });
    // まとめ(局ごとの行のあとに、対局ごとの終局と結果)
    report.replaceChildren();
    if (rep.log) report.append(el('p', '記録: ' + rep.log, 'note'));
    for (const m of rep.matches) {
      report.append(el('h3', rep.matches.length > 1 ? `対局${m.n}` : '対局'));
      if (m.seats) report.append(el('p', '場決め: ' + m.seats.join('・'), 'note'));
      for (const x of m.rounds) report.append(roundRow(x, namesOf(m), replayOf(room, m, x)));
      if (m.final) report.append(el('p', `終局: ${m.final.rounds}局、点数 ${m.final.scores.join(' / ')}`));
      if (m.results !== undefined) report.append(el('p', `各端末が送った結果: ${m.results}件(記録から計算し直した結果と見比べた)`, 'note'));
    }
    const sum = el('div', rep.ok ? 'すべて検証OK' : '検証できなかった、または問題があります', 'summary ' + (rep.ok ? 'ok' : 'ng'));
    report.prepend(sum);
    if (rep.problems.length) {
      const ul = el('ul');
      for (const p of rep.problems) ul.append(el('li', p));
      sum.after(ul);
    }
    status.textContent = '';
  } catch (e) {
    status.textContent = '検証できませんでした: ' + (e?.message || e);
  } finally {
    go.disabled = false;
  }
}

const form = $('form'), input = $('link');
form.addEventListener('submit', (ev) => {
  ev.preventDefault();
  const room = roomOf(input.value);
  if (!room) { $('status').textContent = '招待リンク(…/#部屋の番号)の形ではありません'; return; }
  history.replaceState(null, '', '#' + room);
  run(room);
});
// …/verify#部屋の番号 で開いたら、すぐに検証する
const fromHash = location.hash.slice(1);
if (ROOM.test(fromHash)) { input.value = `${location.origin}/#${fromHash}`; run(fromHash); }
