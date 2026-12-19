// 部屋の出来事(入室・開始・結果)をログの順に読んで、部屋の様子と成績表を組み立てる(設計書「友達部屋の仕上げ」)。
// 全員が同じログを同じ規則で読むので、全員の部屋の様子が同じになる。検証の道具もこれを使う。
//
//   join   { name, icon, voice, cpu }                         入室(署名した人がその名前で入る)。最初に入った人が部屋を作った人
//   start  { matchId, tag, players, rules, firstDealer, draw }  開始(部屋を作った人だけが送れる)。players は入室順の参加者の公開鍵
//   result { matchId, tag, seats, ... }                        終局の結果(対局に参加した人の端末が、自分の鍵で署名して送る)
// 開始の通信が載った位置から先が、その対局の区切り(Session.newEpoch)。読む側は、受け付けた開始の通信の対局に
// その区切りの番号を付ける(m.epoch = session.newEpoch())。
import { canon } from './device.js';
import { NAME_MAX, cleanName } from './names.js';
import { sanitizeRules } from './rules.js';
import { drawSeats } from './seating.js';
import { playOnlineMatch, MatchAborted } from './table.js';

export const MAX_JOINS = 16; // 1つの部屋に入れる人数(CPU を含む。入れ替わりながら続けて遊ぶ分の余裕)
export { NAME_MAX, cleanName };
const WIND = ['東', '南', '西', '北'];
const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const seatsOf = (rules) => (rules?.players === 3 ? 3 : 4); // 開始の通信のルールの人数

// 終局の結果(playMatch の戻り値)を、署名して送れる形にする(数はすべて整数。成績は0.1単位の整数 tenths)。
// drops: 席ごとの切断の回数(局の途中の切断で打ち切った回数と、局のあとの切断で罰を払った回数)
export function resultMsg(matchId, seats, final) {
  const drops = seats.map(() => 0);
  for (const h of final.history || []) {
    if (h.result?.reason === '切断' && Number.isInteger(h.result.dropped)) drops[h.result.dropped]++;
    if (Number.isInteger(h.result?.penalty?.seat)) drops[h.result.penalty.seat]++;
  }
  return {
    matchId, tag: matchId, seats,
    firstDealer: final.firstDealer, length: final.rules.length, uma: final.rules.uma, rounds: final.rounds,
    players: final.results.map((r) => ({
      seat: r.seat, rank: r.rank, points: r.points, tenths: Math.round(r.score * 10), yakitori: !!r.yakitori, stats: final.stats[r.seat],
    })),
    drops,
  };
}
// 2人以上の切断で中断した対局の結果(aborted は切断した席。seats は場決めのあとの席の順の公開鍵)
export const abortedMsg = (matchId, dropped, seats) => ({ matchId, tag: matchId, aborted: dropped.slice(), seats });

export class RoomState {
  constructor() {
    this.joins = new Map(); // 公開鍵 → { pub, name, icon, voice, cpu, seq }
    this.host = null; // 部屋を作った人(最初に入室した人)
    this.matches = []; // 対局 { n, matchId, start, seq, epoch, results: Map(公開鍵 → 結果), endedAt }
    this.table = null; // ランダム戦の卓の知らせ(サーバーが決めた参加者とルール)。友達部屋は null
  }
  get current() { return this.matches.at(-1) ?? null; }

  /** ログの1件を読む。受け付けた部屋の出来事の種類('join' | 'start' | 'result')を返す。ほかは null */
  apply(e) {
    if (!e || !e.msg) return null;
    const { kind, body } = e.msg;
    // ランダム戦の卓の知らせ(サーバーの知らせ。ログの最初だけ)。開始の通信の代わりになる
    if (e.by === null) {
      if (kind !== 'table' || e.seq !== 0 || !validTable(body)) return null;
      this.table = body;
      body.players.forEach((p, i) => this.joins.set(p.pub, { pub: p.pub, name: cleanName(p.name), icon: isInt(p.icon, 0, 1000) ? p.icon : null, voice: null, cpu: false, seq: i }));
      const start = { matchId: body.matchId, tag: body.matchId, players: body.players.map((p) => p.pub), rules: body.rules, firstDealer: 0, draw: true };
      this.matches.push({ n: 0, matchId: body.matchId, start, seq: e.seq, epoch: null, results: new Map(), endedAt: null });
      return 'start';
    }
    if (kind === 'join') {
      // ランダム戦の部屋では、名前とアイコンは卓の知らせのもの。入室では声だけを受け付ける
      if (this.table) { const j = this.joins.get(e.by); if (j && j.voice === null && Number.isInteger(body?.voice)) { j.voice = body.voice; return 'join'; } return null; }
      if (this.joins.has(e.by) || this.joins.size >= MAX_JOINS) return null;
      this.joins.set(e.by, {
        pub: e.by, name: cleanName(body?.name), icon: isInt(body?.icon, 0, 1000) ? body.icon : null,
        voice: Number.isInteger(body?.voice) ? body.voice : null, cpu: !!body?.cpu, seq: e.seq,
      });
      this.host ??= e.by;
      return 'join';
    }
    if (kind === 'start') {
      if (e.by !== this.host || !this.validStart(body)) return null;
      this.matches.push({ n: this.matches.length, matchId: body.matchId, start: body, seq: e.seq, epoch: null, results: new Map(), endedAt: null });
      return 'start';
    }
    if (kind === 'result') {
      const m = this.matches.find((x) => x.matchId === body?.matchId);
      if (!m || !m.start.players.includes(e.by) || m.results.has(e.by) || !validResult(body, m.start)) return null;
      m.results.set(e.by, body);
      m.endedAt ??= new Date(e.t ?? 0).toISOString();
      return 'result';
    }
    return null;
  }

  validStart(b) {
    return !!b && typeof b.matchId === 'string' && b.matchId.length > 0 && b.matchId.length <= 64
      && !this.matches.some((m) => m.matchId === b.matchId)
      && !!b.rules && typeof b.rules === 'object' && Array.isArray(b.players) && b.players.length === seatsOf(b.rules)
      && new Set(b.players).size === b.players.length && b.players.every((p) => this.joins.has(p))
      && isInt(b.firstDealer, 0, b.players.length - 1);
  }

  /** 対局の結果のまとめ: 送られた結果がすべて同じなら { status: 'ok', result }、食い違えば 'conflict'、まだなら 'none' */
  outcome(m) {
    const all = [...m.results.values()];
    if (!all.length) return { status: 'none' };
    const strip = ({ matchId, tag, ...rest }) => canon(rest);
    const first = strip(all[0]);
    if (all.some((r) => strip(r) !== first)) return { status: 'conflict', count: all.length };
    return { status: all[0].aborted ? 'aborted' : 'ok', result: all[0], count: all.length };
  }

  /** 部屋の成績表(結果が一致した対局だけ)。練習卓の成績表と同じ形に、プレイヤーの見分け(id = 公開鍵)を足したもの */
  records() {
    const out = [];
    for (const m of this.matches) {
      const o = this.outcome(m);
      if (o.status !== 'ok') continue;
      const r = o.result;
      out.push({
        n: m.n + 1, matchId: m.matchId, endedAt: m.endedAt, length: r.length, uma: r.uma, sanma: r.players.length === 3,
        players: r.players.map((p) => ({
          id: r.seats[p.seat], name: this.joins.get(r.seats[p.seat])?.name ?? '?', seat: WIND[(p.seat - r.firstDealer + r.players.length) % r.players.length],
          rank: p.rank + 1, points: p.points, score: p.tenths / 10, stats: p.stats,
        })),
      });
    }
    return out;
  }
}

function validTable(b) {
  if (!b || typeof b.matchId !== 'string' || !b.matchId || b.matchId.length > 64 || !b.rules || typeof b.rules !== 'object') return false;
  if (!Array.isArray(b.players) || b.players.length !== seatsOf(b.rules)) return false;
  return b.players.every((p) => p && typeof p.pub === 'string') && new Set(b.players.map((p) => p.pub)).size === b.players.length;
}

function validResult(b, start) {
  if (!b || typeof b !== 'object') return false;
  try { canon(b); } catch { return false; }
  const n = start.players.length;
  if (Array.isArray(b.aborted)) return b.aborted.every((s) => isInt(s, 0, n - 1));
  if (!Array.isArray(b.seats) || b.seats.length !== n || !b.seats.every((p) => start.players.includes(p)) || new Set(b.seats).size !== n) return false;
  if (!isInt(b.firstDealer, 0, n - 1) || typeof b.length !== 'string' || typeof b.uma !== 'string' || !Number.isInteger(b.rounds)) return false;
  if (!Array.isArray(b.players) || b.players.length !== n) return false;
  if (b.drops !== undefined && !(Array.isArray(b.drops) && b.drops.length === n && b.drops.every((x) => isInt(x, 0, 1000)))) return false;
  return b.players.every((p, i) => p && p.seat === i && isInt(p.rank, 0, n - 1) && Number.isInteger(p.points) && Number.isInteger(p.tenths) && p.stats && typeof p.stats === 'object');
}

/**
 * 部屋の対局を1つ、この端末で進める: 場決め → 対局 → 結果を送る(設計書「友達部屋の仕上げ」)。
 * session: Session。m: RoomState の対局(m.epoch が付いたもの)。
 * locals: この端末が受け持つ参加者 [{ device, human, connect(seat) → 卓との接続 }](自分と、部屋を作った人の端末なら CPU)
 * state: RoomState(CPU の席の接続状況を、CPU を動かす部屋を作った人の接続状況で見るため)
 * onSeats(seats, firstDealer, channel): 席が決まったとき(画面の準備。卓との接続はこのあと作る)
 * 返り値: { seats, final }。2人以上の切断なら、中断の結果を送ってから MatchAborted を投げる
 */
export async function playRoomMatch({ session, state = null, m, locals, onSeats = () => {}, onRound, dropAfterMs, voteEveryMs, signal }) {
  const b = m.start;
  const channel = session.channel(m.epoch);
  const mine = locals.filter((l) => b.players.includes(l.device.pub));
  if (!mine.length) throw new Error('この端末はこの対局の参加者ではない');
  const send = (l) => session.sender(l.device, m.epoch);
  // 場決め: 東南西北の4枚を全員で混ぜて、席と起家を決める(古い部屋は開始の通信の席のまま)
  let seats = b.players, firstDealer = b.firstDealer;
  if (b.draw) {
    const draws = await Promise.all(mine.map((l) => drawSeats({ device: l.device, players: b.players, inbox: channel.pubMailbox(), send: send(l), matchId: b.matchId })));
    seats = draws[0].seats; firstDealer = 0;
  }
  if (signal?.aborted) throw new Error('止めた');
  channel.setSeats(seats);
  onSeats(seats, firstDealer, channel);
  const rules = sanitizeRules(b.rules);
  // 接続状況: CPU はサーバーにつながらず、部屋を作った人の端末の中で動く。その端末がつながっていれば CPU もつながっている
  const presence = state ? { offlineFor: (pub) => session.offlineFor(state.joins.get(pub)?.cpu ? state.host : pub) } : session;
  const results = (msg) => { for (const l of mine) if (l.human) send(l)('result', msg); };
  try {
    const finals = await Promise.all(mine.map((l, i) => {
      const seat = seats.indexOf(l.device.pub);
      return playOnlineMatch({
        device: l.device, seat, conn: l.connect(seat), inbox: channel.mailbox(seat), send: send(l), matchId: b.matchId, rules, firstDealer,
        pubs: seats, presence, dropAfterMs, voteEveryMs, signal, onRound: i === 0 ? onRound : undefined,
      });
    }));
    results(resultMsg(b.matchId, seats, finals[0]));
    return { seats, firstDealer, final: finals[0] };
  } catch (e) {
    if (e instanceof MatchAborted) results(abortedMsg(b.matchId, e.dropped, seats));
    throw e;
  }
}
