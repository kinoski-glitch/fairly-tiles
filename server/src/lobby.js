// ランダム戦の待合室のサーバーの中身(設計書「ランダム戦の実装の細部」)。
// Cloudflare の Durable Object(worker.js の Lobby)から使うが、Cloudflare に依存しない形にして、手元のテストでも動かす。
//
// 仕事: ログインした人を並べ、人数がそろったら暗号用乱数で卓を組み(直近に同卓した人どうしは避ける)、
// 新しい部屋を作って、全員に部屋の番号を知らせる。卓の中のこと(山・対局)には関わらない。CPU では埋めない。
// 通信の形は core/src/online/lobby.js。
import { b64u } from '../../core/src/online/device.js';
import { cleanName } from '../../core/src/online/names.js';
import { LOBBIES, lobbyRules, verifyLobbyHello } from '../../core/src/online/lobby.js';
import { randomBytes, randomPermutation } from '../../core/src/random.js';
import { maskName } from './words.js';

export const RECENT_TABLES = 3; // 直近の何卓で同卓した人を避けるか
export const AVOID_MS = 60000; // 一番長く待っている人がこれだけ待ったら、避けずに組む

export class LobbyCore {
  /**
   * lobby: 'p4' | 'p3'。createTable(table) → 部屋の番号(新しい部屋を作り、卓の知らせを書く)
   * now(): いまの時刻(ミリ秒)。recent: 直近の同卓の記録(アカウント → 最近の卓の相手の一覧。Map と同じ形)
   */
  constructor({ lobby, createTable, now = () => Date.now(), recent = new Map() }) {
    if (!LOBBIES[lobby]) throw new Error('知らない待合室');
    Object.assign(this, { lobby, need: LOBBIES[lobby], createTable, now, recent });
    this.conns = new Set();
    this.matching = Promise.resolve();
  }

  // conn: { send(text), close(code, reason), state }。account: Worker が Cookie から調べたアカウント({ id, name, icon, devices })か null
  open(conn, account) {
    const nonce = b64u(randomBytes(16));
    conn.state = { nonce, account, pub: null, queued: false, since: null };
    this.conns.add(conn);
    if (!account) { this.refuse(conn, 'ランダム戦はログインしてから遊べます'); return; }
    conn.send(JSON.stringify({ t: 'challenge', lobby: this.lobby, nonce }));
  }
  refuse(conn, reason) {
    conn.send(JSON.stringify({ t: 'error', reason }));
    this.conns.delete(conn);
    conn.close(4001, 'refused');
  }
  // 休止から戻ったときに、残っている接続を登録し直す
  restore(conn) { this.conns.add(conn); }
  close(conn) {
    this.conns.delete(conn);
    if (conn.state?.queued) this.broadcast();
  }

  async message(conn, text) {
    let m;
    try { m = JSON.parse(text); } catch { return; }
    const st = conn.state;
    if (!st) return;
    if (m?.t === 'hello' && !st.pub) {
      if (!(await verifyLobbyHello(this.lobby, st.nonce, m))) return this.refuse(conn, '本人確認ができない');
      if (!st.account.devices.includes(m.pub)) return this.refuse(conn, 'この端末はアカウントにつながっていません(ログインし直してください)');
      conn.state = { ...st, pub: m.pub };
      conn.send('{"t":"ready"}');
    } else if (m?.t === 'join' && st.pub && !st.queued) {
      // 同じアカウントは1つしか並べない(前の分は抜ける)
      for (const c of this.queue()) if (c.state.account.id === st.account.id) { c.state = { ...c.state, queued: false }; this.refuse(c, 'ほかの画面で並び直しました'); }
      conn.state = { ...conn.state, queued: true, since: this.now() };
      this.broadcast();
      await this.tryMatch();
    } else if (m?.t === 'leave' && st.queued) {
      conn.state = { ...st, queued: false };
      this.broadcast();
    }
  }

  queue() { return [...this.conns].filter((c) => c.state?.queued); }
  broadcast() {
    const q = this.queue();
    const out = JSON.stringify({ t: 'waiting', count: q.length, need: this.need });
    for (const c of q) c.send(out);
  }

  // 卓を組めるだけ組む(1つずつ順に)。時間で決まること(60秒)があるので、定期的にも呼ぶ(tick)
  tryMatch() {
    this.matching = this.matching.then(async () => {
      for (;;) {
        const table = this.pick();
        if (!table) return;
        await this.seat(table);
      }
    }).catch(() => {});
    return this.matching;
  }
  tick() { return this.tryMatch(); }

  // 待っている人から卓の人を選ぶ。暗号用乱数で並べ替え、直近に同卓した人どうしを避ける
  pick() {
    const q = this.queue();
    if (q.length < this.need) return null;
    const order = randomPermutation(q.length).map((i) => q[i]);
    const pairOk = (a, b) => !(this.recent.get(a.state.account.id) || []).includes(b.state.account.id) && !(this.recent.get(b.state.account.id) || []).includes(a.state.account.id);
    // 並べた順に、それまでに選んだ人と最近同卓していない人を足していく(始める人を変えて試す)
    for (let s = 0; s < order.length; s++) {
      const chosen = [];
      for (let k = 0; k < order.length && chosen.length < this.need; k++) {
        const c = order[(s + k) % order.length];
        if (chosen.every((x) => pairOk(x, c))) chosen.push(c);
      }
      if (chosen.length === this.need) return chosen;
    }
    // 避けられない: 一番長く待っている人が60秒を過ぎたら、避けずに組む
    const oldest = Math.min(...q.map((c) => c.state.since));
    return this.now() - oldest >= AVOID_MS ? order.slice(0, this.need) : null;
  }

  async seat(chosen) {
    for (const c of chosen) c.state = { ...c.state, queued: false };
    const matchId = b64u(randomBytes(12));
    const table = {
      matchId, lobby: this.lobby, rules: lobbyRules(this.lobby), draw: true,
      players: chosen.map((c) => ({ pub: c.state.pub, name: maskName(cleanName(c.state.account.name, 'プレイヤー')), icon: c.state.account.icon ?? null })),
    };
    let room;
    try { room = await this.createTable(table); } catch {
      // 部屋を作れなかった: 並び直してもらう
      for (const c of chosen) { c.state = { ...c.state, queued: true }; }
      this.broadcast();
      throw new Error('部屋を作れなかった');
    }
    for (const c of chosen) c.send(JSON.stringify({ t: 'matched', room, matchId }));
    // 直近の同卓を覚える(アカウントごとに、最近 RECENT_TABLES 卓の相手)
    for (const c of chosen) {
      const id = c.state.account.id;
      const others = chosen.filter((x) => x !== c).map((x) => x.state.account.id);
      const list = [...others, ...(this.recent.get(id) || [])].slice(0, (this.need - 1) * RECENT_TABLES);
      this.recent.set(id, list);
    }
    this.broadcast();
    return { room, table };
  }
}
