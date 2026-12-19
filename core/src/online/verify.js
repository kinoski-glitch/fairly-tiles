// 部屋のログだけから、対局をまるごと検証する(設計書「独立した検証(誰でもできる)」)。
// 対局に参加していない人でも、ログさえあれば同じことができる。鍵を持たず、サーバーと同じ立場で確かめる。
//
// やり方: プレイヤーの端末と同じ進行役(playOnlineMatch)を「席を持たない見物人」として動かし、ログを読ませる。
// 見物人は何も送らず、プレイヤーの端末と同じ規則で、場決め・局の進行・切断の打ち切り・代走・局後の検証をなぞる。
// 1. ログ: 署名・送り手ごとの通し番号・要約の連鎖
// 2. 暗号: 鍵・混ぜ方・持ち分の証明(進行役が取り込むたびに確かめる)
// 3. 局の途中に、ログだけで開けられた牌の枚数(全員に公開された牌だけのはず)
// 4. 局後: 山全体を開け、途中で開いた牌と一致するか。段階2の進行役を審判にした、全員の操作のなぞり直し
import { LogView } from './log.js';
import { connectRoom } from './socket.js';
import { Session } from './session.js';
import { createDevice, canon } from './device.js';
import { RoomState, resultMsg, abortedMsg } from './roomstate.js';
import { sanitizeRules } from './rules.js';
import { drawSeats } from './seating.js';
import { playOnlineMatch, MatchAborted } from './table.js';

const WIND = '東南西北';

/**
 * entries: サーバーのログ(1件ずつ { seq, t, by, msg, sig })。結果は人が読める形の報告。
 * 1つの部屋で続けた対局は、すべて順に検証する(matches)。rounds・seats・final は最初の対局のもの(古い使い方のため)
 */
// onRound(row, match): 局を1つ確かめるたびに呼ぶ(検証のページで、進み具合を見せるため)
// replay: 検証OKの局に牌譜(row.replay)を付ける(設計書「段階7: 牌譜の再生」)。match.players に席ごとの名前とアイコン
export async function verifyRoomLog(entries, { idleMs = 300, onRound = () => {}, replay = false } = {}) {
  const report = { log: null, seats: null, rounds: [], ok: false, final: null, problems: [], matches: [] };
  if (!entries.length) { report.problems.push('ログが空'); return report; }
  const room = entries[0].msg.room;
  const view = new LogView(room);
  try { for (const e of entries) await view.append(e); } catch (e) { report.problems.push('ログ: ' + e.message); return report; }
  report.log = `${entries.length}件。署名・送り手ごとの通し番号・要約の連鎖はすべて正しい`;

  // 見物人: ログを順に読ませる(送るものはない)。部屋の出来事は全員の端末と同じ規則で読み、開始ごとに区切る
  const state = new RoomState();
  const session = new Session({ room, post: () => {} });
  session.onEntry = (e) => { if (state.apply(e) === 'start') state.current.epoch = session.newEpoch(); };
  const observer = await createDevice();
  for (const e of entries) session.receive(e);
  await session.rx;
  if (session.failed) { report.problems.push('ログ: ' + session.failed.message); return report; }
  if (!state.matches.length) { report.problems.push('まだ始まっていない'); return report; }
  const names = new Map([...state.joins.values()].map((j) => [j.pub, j.name]));
  const joins = state.joins;

  for (const m of state.matches) {
    const mr = await verifyMatch({ m, channel: session.channel(m.epoch), observer, names, joins, idleMs, onRound, replay });
    // 各端末が送った結果が、ログから計算し直した結果と一致するか
    if (mr.computed) {
      for (const [pub, body] of m.results) {
        if (canon(stripResult(body)) !== canon(stripResult(mr.computed))) mr.problems.push(`${names.get(pub)} が送った結果が、ログから計算し直した結果と一致しない`);
      }
      mr.results = m.results.size;
    }
    mr.ok = !mr.problems.length && mr.rounds.every((x) => x.ok !== false) && mr.rounds.some((x) => x.ok === true);
    report.matches.push(mr);
    for (const p of mr.problems) report.problems.push(state.matches.length > 1 ? `対局${m.n + 1}: ${p}` : p);
  }
  const first = report.matches[0];
  Object.assign(report, { seats: first.seats, rounds: first.rounds, final: first.final });
  report.ok = report.matches.every((x) => x.ok);
  return report;
}

const stripResult = ({ matchId, tag, ...rest }) => rest;

// 1つの対局を見物人として最後まで(またはログの終わりまで)なぞる
async function verifyMatch({ m, channel, observer, names, joins, idleMs, onRound, replay }) {
  const start = m.start;
  const mr = { n: m.n + 1, matchId: m.matchId, seats: null, rounds: [], final: null, problems: [], computed: null, ok: false };
  const rules = sanitizeRules(start.rules);
  // 場決め(全員で混ぜた風牌)。古いログ(場決めがない)では、開始の通信の席と起家を使う
  let seats = start.players, firstDealer = start.firstDealer;
  if (start.draw) {
    try {
      const box = channel.pubMailbox();
      const d = await withIdle(drawSeats({ device: observer, players: start.players, inbox: box, send: () => {}, matchId: start.matchId }), box, idleMs);
      if (!d) { mr.problems.push('場決めが終わっていない'); return mr; }
      seats = d.seats; firstDealer = 0;
    } catch (e) { mr.problems.push('場決め: ' + e.message); return mr; }
  }
  mr.seats = seats.map((p, w) => `${WIND[w]} ${names.get(p)}`);
  mr.players = seats.map((p) => { const j = joins.get(p); return { name: j?.name ?? '?', icon: j?.icon ?? null, cpu: !!j?.cpu }; });
  channel.setSeats(seats);

  // 局ごとの結果を集めながら、最後まで(またはログの終わりまで)進める
  const box = channel.mailbox(-1);
  const run = playOnlineMatch({
    device: observer, seat: -1, conn: null, inbox: box, send: () => {}, matchId: start.matchId, rules, firstDealer, countOpen: true, replay,
    onRound: (res, params, info) => {
      const row = { n: mr.rounds.length + 1, label: `${WIND[params.roundWind]}${params.roundNumber + 1}局 ${params.honba}本場`, members: info.members };
      if (info.cut) { row.ok = null; row.result = `打ち切り(席${res.dropped}の切断。満貫払いでやり直し)`; } else {
        row.ok = info.verdict?.ok ?? null;
        if (row.ok === false) { row.reason = info.verdict.reason; row.seat = info.verdict.seat ?? null; }
        if (row.ok === null) row.reason = info.verdict?.reason;
        row.result = res.type === 'agari'
          ? res.wins.map((w) => `席${w.seat} ${w.from === null ? 'ツモ' : `ロン(席${w.from}から)`} ${w.result.total}点`).join('・')
          : `流局(${res.reason})`;
        if (res.penalty) row.result += `。席${res.penalty.seat}が局後に切断(満貫払い)`;
        if (info.openBeforeSecret !== undefined) { row.openDuringRound = info.openBeforeSecret; row.size = info.size; }
        if (row.ok === true && info.replay) row.replay = info.replay;
      }
      const proxy = start.players.map((_, s) => s).filter((s) => !info.members.includes(s));
      if (proxy.length) row.result += `。代走: ${proxy.map((s) => '席' + s).join('・')}`;
      mr.rounds.push(row);
      onRound(row, mr);
    },
  });
  try {
    const res = await withIdle(run, box, idleMs);
    if (res) { mr.final = { scores: res.scores, rounds: mr.rounds.length }; mr.computed = resultMsg(start.matchId, seats, res); } else mr.problems.push('対局の途中(ログが終わっていない)');
  } catch (e) {
    if (e instanceof MatchAborted) {
      mr.problems.push(`対局は中断された(席${e.dropped.join('・席')}の切断)`);
      mr.computed = abortedMsg(start.matchId, e.dropped, seats);
    } else mr.problems.push('検証が進められない: ' + e.message);
  }
  return mr;
}

// ログを読み終えたのに進まなくなったら(続きのログがない)、null で終わる。
// ログはすべて先に受け取り口に入れてあるので、進行役が「まだない通信」を待ち始めたら、そこがログの終わり
function withIdle(promise, box, ms) {
  return new Promise((resolve, reject) => {
    let done = false, waitingSince = null;
    const t = setInterval(() => {
      if (done) return;
      if (!box.waiting().length) { waitingSince = null; return; }
      waitingSince ??= Date.now();
      if (Date.now() - waitingSince >= ms) { done = true; clearInterval(t); resolve(null); }
    }, 50);
    promise.then((v) => { done = true; clearInterval(t); resolve(v); }, (e) => { done = true; clearInterval(t); reject(e); });
  });
}

/**
 * 部屋のログを受け取る(入室はしない)。本人確認だけに、その場限りの鍵を使う。
 * wsUrl: 部屋の WebSocket の URL(…/api/rooms/<部屋の番号>/ws)。room: 部屋の番号
 */
export async function fetchRoomLog({ wsUrl, room, WebSocketImpl = globalThis.WebSocket, timeoutMs = 60000 }) {
  const entries = [];
  const session = new Session({ room, post: () => {} });
  session.receive = (e) => { entries.push(e); return Promise.resolve(); };
  const device = await createDevice();
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { conn.close(); reject(new Error('サーバーからログを受け取れなかった')); }, timeoutMs);
    const conn = connectRoom({
      url: wsUrl, session, device, WebSocketImpl,
      onStatus: (s) => { if (s === 'wrong-room') { clearTimeout(timer); conn.close(); reject(new Error('部屋の番号が合わない')); } },
      onSynced: () => { clearTimeout(timer); conn.close(); resolve(); },
    });
  });
  return entries;
}
