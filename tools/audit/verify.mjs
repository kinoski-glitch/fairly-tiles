// 部屋のログを受け取って、対局をまるごと検証する(参加していなくてもよい。鍵は要らない)。
//   node tools/audit/verify.mjs https://<公開先>/#<部屋の番号>   部屋につないでログを受け取り、検証する
//   node tools/audit/verify.mjs room-log.json                     保存したログ(1件ずつの配列)を検証する
// 検証の中身は core/src/online/verify.js。サーバーと同じ立場で、ログと暗号の証明と、全員の操作のルールを確かめる。
import fs from 'node:fs';
import { fetchRoomLog, verifyRoomLog } from '../../core/src/online/index.js';

async function fetchLog(link) {
  const u = new URL(link);
  const room = u.hash.slice(1);
  if (!/^[A-Za-z0-9_-]{22}$/.test(room)) throw new Error('招待リンク(…/#部屋の番号)を渡してください');
  return fetchRoomLog({ wsUrl: `${u.protocol === 'https:' ? 'wss:' : 'ws:'}//${u.host}/api/rooms/${room}/ws`, room });
}

const arg = process.argv[2];
if (!arg) { console.log('使い方: node tools/audit/verify.mjs <招待リンク または ログの JSON>'); process.exit(2); }
const entries = /^https?:/.test(arg) ? await fetchLog(arg) : JSON.parse(fs.readFileSync(arg, 'utf8'));
const rep = await verifyRoomLog(entries);
if (rep.log) console.log('ログ: ' + rep.log);
for (const m of rep.matches) {
  if (rep.matches.length > 1) console.log(`\n── 対局${m.n} ──`);
  if (m.seats) console.log('場決め: ' + m.seats.join('・'));
  for (const x of m.rounds) {
    const head = `${x.n}局目 ${x.label}: `;
    if (x.ok === true) console.log(head + `検証OK — ${x.result}。局の途中にログだけで開けられた牌 ${x.openDuringRound}/${x.size}枚(全員に公開された牌)`);
    else if (x.ok === false) console.log(head + `検証NG — ${x.reason}`);
    else console.log(head + `検証なし — ${x.result}${x.reason ? '(' + x.reason + ')' : ''}`);
  }
  if (m.final) console.log(`終局: ${m.final.rounds}局、点数 ${m.final.scores.join(' / ')}`);
  if (m.results !== undefined) console.log(`各端末が送った結果: ${m.results}件(ログから計算し直した結果と見比べた)`);
}
if (rep.matches.length > 1) console.log('');
for (const p of rep.problems) console.log('問題: ' + p);
console.log(rep.ok ? '結果: すべて検証OK' : '結果: 検証できなかった、または問題がある');
process.exit(rep.ok ? 0 : 1);
