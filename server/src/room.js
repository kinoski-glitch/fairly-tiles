// 部屋のサーバーの中身(設計書「サーバーと公開」)。Cloudflare の Durable Object(worker.js)から使うが、
// Cloudflare に依存しない形にして、手元のテストでも同じものを動かす。
//
// サーバーの仕事は中継と記録だけ: 届いた通信に通し番号を付けてログに積み、全員に配る。鍵は持たない。
// ただし、壊れた通信をログに載せると全員の端末がそこで止まってしまうので、載せる前に
// 署名・送り手ごとの通し番号・ログの要約を確かめる(端末の側でも同じことを確かめ直す)。
//
// 端末とのやり取り(JSON):
//   サーバー → 端末: { t: 'challenge', room, nonce }   つないだ直後。本人確認の問い
//                    { t: 'entry', e }                 ログの1件
//                    { t: 'reject', by, n, reason }    載せなかった通信
//                    { t: 'synced', length }           本人確認のあと、持っていなかった分のログを送り終えた
//                    { t: 'presence', online }         いまつながっている人(本人確認の公開鍵)
//   端末 → サーバー: { t: 'hello', pub, sig, since }   本人確認(nonce への署名)と、すでに持っているログの件数
//                    { t: 'post', by, msg, sig }       ログに載せたい通信(by は署名した人)
//                    { t: 'ping' }
import { chainNext, genesis } from '../../core/src/online/log.js';
import { verify, b64u } from '../../core/src/online/device.js';

export const LIMITS = Object.freeze({ messageBytes: 512 * 1024, entries: 200000, connections: 24 });
export const ROOM_ID = /^[A-Za-z0-9_-]{22}$/;

// 部屋の番号: 16バイトの暗号用乱数(推測できない)
export function newRoomId() {
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  return b64u(b);
}

export class RoomCore {
  /**
   * room: 部屋の番号。store: { load() → [{ json, h }], append(seq, json, h) }(ログの保存先)
   * now(): いまの時刻(ミリ秒。ログに書くだけで、ゲームの判断には使わない)
   * onEntry(e): ログに1件積んだとき(ランダム戦の戦績を集めるのに使う)
   */
  constructor({ room, store, now = () => Date.now(), onEntry = () => {} }) {
    Object.assign(this, { room, store, now, onEntry });
    this.conns = new Set();
    this.ready = null;
    this.queue = Promise.resolve(); // 通信は1件ずつ順に処理する
  }

  async init() {
    if (!this.ready) {
      this.ready = (async () => {
        const rows = await this.store.load();
        this.json = rows.map((r) => r.json);
        this.hashes = [genesis(this.room), ...rows.map((r) => r.h)];
        this.lastN = new Map();
        this.table = null; // ランダム戦の卓の知らせ(ログの最初)。あれば、書き込めるのは卓の参加者だけ
        for (const j of this.json) {
          const e = JSON.parse(j);
          if (e.by) this.lastN.set(e.by, e.msg.n);
          else if (e.seq === 0 && e.msg?.kind === 'table') this.table = e.msg.body;
        }
      })();
    }
    return this.ready;
  }

  // ---- つなぐ ----
  // conn: { send(text), close(), state }(state は本人確認の状態。Durable Object では休止をまたいで保存する)
  open(conn) {
    if (this.conns.size >= LIMITS.connections) { conn.close(); return; }
    const nonce = new Uint8Array(16);
    globalThis.crypto.getRandomValues(nonce);
    conn.state = { nonce: b64u(nonce), pub: null };
    this.conns.add(conn);
    conn.send(JSON.stringify({ t: 'challenge', room: this.room, nonce: conn.state.nonce }));
  }
  close(conn) {
    this.conns.delete(conn);
    this.presence();
  }
  // 休止から戻ったとき、残っていた接続を登録し直す
  restore(conn) { this.conns.add(conn); }

  message(conn, text) {
    this.queue = this.queue.then(() => this.handle(conn, text)).catch(() => {});
    return this.queue;
  }

  async handle(conn, text) {
    if (typeof text !== 'string' || text.length > LIMITS.messageBytes) return conn.send(JSON.stringify({ t: 'reject', reason: '通信が大きすぎる' }));
    let m;
    try { m = JSON.parse(text); } catch { return; }
    await this.init();
    switch (m?.t) {
      case 'hello': {
        const ok = typeof m.pub === 'string' && await verify(m.pub, { kind: 'hello-auth', room: this.room, nonce: conn.state?.nonce }, m.sig);
        if (!ok) return conn.send(JSON.stringify({ t: 'reject', reason: '本人確認ができない' }));
        conn.state = { ...conn.state, pub: m.pub };
        // 持っていない分のログを送る
        const since = Number.isSafeInteger(m.since) && m.since >= 0 ? m.since : 0;
        for (let i = since; i < this.json.length; i++) conn.send(`{"t":"entry","e":${this.json[i]}}`);
        conn.send(JSON.stringify({ t: 'synced', length: this.json.length }));
        this.presence();
        return;
      }
      case 'post': return this.post(conn, m);
      case 'ping': return conn.send('{"t":"pong"}');
      default: return;
    }
  }

  async post(conn, m) {
    const reject = (reason) => conn.send(JSON.stringify({ t: 'reject', by: m.by ?? null, n: m.msg?.n ?? null, reason }));
    if (!conn.state?.pub) return reject('本人確認の前');
    if (this.json.length >= LIMITS.entries) return reject('部屋のログがいっぱい');
    const { by, msg, sig } = m;
    if (typeof by !== 'string' || !msg || typeof msg !== 'object' || msg.room !== this.room) return reject('形が正しくない');
    if (this.table && !this.table.players.some((p) => p.pub === by)) return reject('この卓の参加者ではない');
    if (msg.n !== (this.lastN.get(by) ?? 0) + 1) return reject('送り手の通し番号が合わない');
    const at = msg.prev?.at;
    if (!Number.isSafeInteger(at) || at < 0 || at > this.json.length || msg.prev.h !== this.hashes[at]) return reject('ログの要約が合わない');
    if (!(await verify(by, msg, sig))) return reject('署名が正しくない');
    const e = { seq: this.json.length, t: this.now(), by, msg, sig };
    const h = chainNext(this.hashes[this.json.length], e);
    const json = JSON.stringify(e);
    await this.store.append(e.seq, json, h);
    this.json.push(json); this.hashes.push(h); this.lastN.set(by, msg.n);
    const out = `{"t":"entry","e":${json}}`;
    for (const c of this.conns) if (c.state?.pub) c.send(out);
    try { await this.onEntry(e); } catch { /* 記録に失敗しても、ログは続ける */ }
  }

  // ランダム戦の卓の知らせを、ログの最初に書く(待合室が部屋を作ったとき。署名のないサーバーの知らせ)
  async writeTable(table) {
    await this.init();
    if (this.json.length) throw new Error('もう始まっている部屋');
    const e = { seq: 0, t: this.now(), by: null, msg: { room: this.room, kind: 'table', body: table } };
    const h = chainNext(this.hashes[0], e);
    const json = JSON.stringify(e);
    await this.store.append(0, json, h);
    this.json.push(json); this.hashes.push(h);
    this.table = table;
  }

  presence() {
    const online = [...new Set([...this.conns].map((c) => c.state?.pub).filter(Boolean))];
    const out = JSON.stringify({ t: 'presence', online });
    for (const c of this.conns) if (c.state?.pub) c.send(out);
  }
}

export function memoryRoomStore() {
  const rows = [];
  return { rows, load: async () => rows.slice(), append: async (seq, json, h) => { rows[seq] = { json, h }; } };
}
