// Cloudflare Workers の入り口と、部屋ごとの Durable Object(設計書「サーバーと公開」)。
//   POST /api/rooms              新しい部屋の番号を返す
//   GET  /api/rooms/<番号>/ws    部屋の WebSocket(休止 API。待っている間は課金されない)
//   /api/auth/...                アカウント(パスキーでのログイン。accounts.js)。アカウント用の Durable Object は1つ(main)
//   GET  /api/lobby/<p4|p3>/ws   ランダム戦の待合室の WebSocket(lobby.js)。Cookie からアカウントを調べて待合室に渡す
//   それ以外                      画面のページ(web/dist/site。CSP などのヘッダーは _headers で付ける)
import { DurableObject } from 'cloudflare:workers';
import { RoomCore, newRoomId, ROOM_ID } from './room.js';
import { AccountsCore, LIMITS as ACCOUNT_LIMITS, sessionCookie, readSessionCookie } from './accounts.js';
import { LobbyCore } from './lobby.js';
import { tallyResults } from './records.js';

const accountsOf = (env) => env.ACCOUNTS.get(env.ACCOUNTS.idFromName('main'));
const ACCOUNT_HEADER = 'X-FT-Account'; // Worker が待合室に渡すアカウント(外から来た同じ名前のヘッダーは捨てる)
const RECORD_WAIT_MS = 10 * 60000; // ランダム戦の結果がそろわないとき、記録するまで待つ時間
// 部屋の記録は、最後の書き込みから1年で消す(設計書「段階5: 公開準備」の「作者が決めたこと」)。
// 手元で試すときだけ、環境変数 ROOM_RETAIN_MS で短くできる(wrangler dev --var ROOM_RETAIN_MS:60000)
const RETAIN_MS = 365 * 86400000;

const API_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/rooms') {
      if (request.method !== 'POST') return new Response('POST で', { status: 405, headers: API_HEADERS });
      return Response.json({ room: newRoomId() }, { headers: API_HEADERS });
    }
    const m = url.pathname.match(/^\/api\/rooms\/([^/]+)\/ws$/);
    if (m) {
      if (!ROOM_ID.test(m[1])) return new Response('部屋の番号が正しくない', { status: 400, headers: API_HEADERS });
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('WebSocket でつないでください', { status: 426, headers: API_HEADERS });
      // ほかのサイトのページからはつながせない
      const origin = request.headers.get('Origin');
      if (origin && origin !== url.origin) return new Response('forbidden', { status: 403, headers: API_HEADERS });
      return env.ROOMS.get(env.ROOMS.idFromName(m[1])).fetch(request);
    }
    const lm = url.pathname.match(/^\/api\/lobby\/(p4|p3)\/ws$/);
    if (lm) {
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('WebSocket でつないでください', { status: 426, headers: API_HEADERS });
      const origin = request.headers.get('Origin');
      if (origin && origin !== url.origin) return new Response('forbidden', { status: 403, headers: API_HEADERS });
      const info = await accountsOf(env).sessionInfo(readSessionCookie(request.headers.get('Cookie')));
      const headers = new Headers(request.headers);
      headers.delete(ACCOUNT_HEADER);
      headers.set(ACCOUNT_HEADER, JSON.stringify(info));
      return env.LOBBY.get(env.LOBBY.idFromName(lm[1])).fetch(new Request(request, { headers }));
    }
    if (url.pathname.startsWith('/api/auth/')) {
      // 書き換えは、このサイトのページからだけ(ほかのサイトから送らせない)
      if (request.method !== 'GET' && request.headers.get('Origin') !== url.origin) return new Response('forbidden', { status: 403, headers: API_HEADERS });
      if (Number(request.headers.get('Content-Length') || 0) > ACCOUNT_LIMITS.bodyBytes) return new Response('too large', { status: 413, headers: API_HEADERS });
      return accountsOf(env).fetch(request);
    }
    if (url.pathname.startsWith('/api/')) return new Response('not found', { status: 404, headers: API_HEADERS });
    return env.ASSETS.fetch(request);
  },
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.initTables();
    this.core = null;
    this.conns = new WeakMap(); // WebSocket → RoomCore に渡す接続
  }

  initTables() {
    this.sql.exec('CREATE TABLE IF NOT EXISTS log (seq INTEGER PRIMARY KEY, json TEXT NOT NULL, h TEXT NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
  }
  metaGet(k) { return this.sql.exec('SELECT v FROM meta WHERE k = ?', k).toArray()[0]?.v ?? null; }
  metaSet(k, v) { this.sql.exec('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)', k, String(v)); }
  metaDel(k) { this.sql.exec('DELETE FROM meta WHERE k = ?', k); }
  room() { return this.metaGet('room'); }
  retainMs() { const v = Number(this.env?.ROOM_RETAIN_MS); return v > 0 ? v : RETAIN_MS; }

  getCore() {
    if (!this.core) {
      const room = this.room();
      if (!room) throw new Error('部屋の番号が分からない');
      const store = {
        load: async () => this.sql.exec('SELECT json, h FROM log ORDER BY seq').toArray().map((r) => ({ json: r.json, h: r.h })),
        append: async (seq, json, h) => { this.sql.exec('INSERT INTO log (seq, json, h) VALUES (?, ?, ?)', seq, json, h); },
      };
      this.core = new RoomCore({ room, store, onEntry: (e) => this.onEntry(e) });
      // 休止から戻ったときは、残っている接続を登録し直す
      for (const ws of this.ctx.getWebSockets()) this.core.restore(this.connOf(ws));
    }
    return this.core;
  }

  // ---- ランダム戦: 卓の知らせと戦績 ----
  // 待合室が部屋を作るとき(Durable Object どうしの呼び出し。外からは呼べない)
  async initTable(room, table) {
    if (!this.room()) this.metaSet('room', room);
    await this.getCore().writeTable(table);
    this.metaSet('expires', Date.now() + this.retainMs());
    await this.schedule();
  }
  // ログに1件積むたびに: 記録を消す日を1年先にずらす。ランダム戦の結果(result)なら、そろっていれば戦績に入れ、
  // そろわなければ10分後にもう一度見る
  async onEntry(e) {
    this.metaSet('expires', (e.t ?? Date.now()) + this.retainMs());
    const core = this.getCore();
    if (core.table && e.msg?.kind === 'result' && !this.recorded()) {
      const t = await this.tally(false);
      if (t.status === 'wait') { if (!this.metaGet('tallyDue')) this.metaSet('tallyDue', Date.now() + RECORD_WAIT_MS); } else this.metaDel('tallyDue');
    }
    await this.schedule();
  }
  // アラームは1つだけなので、「戦績をまとめる時刻」と「記録を消す日」の早い方に合わせる
  async schedule() {
    const times = [Number(this.metaGet('expires')), Number(this.metaGet('tallyDue'))].filter((x) => x > 0);
    if (!times.length) return;
    const next = Math.min(...times);
    if ((await this.ctx.storage.getAlarm()) !== next) await this.ctx.storage.setAlarm(next);
  }
  async alarm() {
    const now = Date.now();
    const due = Number(this.metaGet('tallyDue'));
    if (due && now >= due) {
      this.metaDel('tallyDue');
      if (this.getCore().table && !this.recorded()) await this.tally(true);
    }
    const exp = Number(this.metaGet('expires'));
    if (exp && now >= exp) {
      // 記録をすべて消す(つながっている人は切る)。同じ番号でつなぐと、空の部屋になる
      for (const ws of this.ctx.getWebSockets()) { try { ws.close(1000, 'expired'); } catch { /* 切れている */ } }
      await this.ctx.storage.deleteAll();
      this.initTables();
      this.core = null;
      return;
    }
    await this.schedule();
  }
  // この仕組みを入れる前からある部屋: 最後の書き込みの時刻から、消す日を決める
  async ensureExpiry() {
    if (this.metaGet('expires')) return;
    const core = this.getCore();
    await core.init();
    if (!core.json.length) return;
    this.metaSet('expires', (JSON.parse(core.json.at(-1)).t ?? Date.now()) + this.retainMs());
    await this.schedule();
  }
  recorded() { return this.metaGet('recorded') !== null; }
  async tally(timeout) {
    const core = this.getCore();
    await core.init();
    const results = new Map();
    for (const j of core.json) {
      const e = JSON.parse(j);
      if (e.by && e.msg?.kind === 'result' && !results.has(e.by)) results.set(e.by, e.msg.body);
    }
    const t = tallyResults(core.table, results, { timeout });
    if (t.status === 'record') {
      await accountsOf(this.env).record(t.record);
      this.metaSet('recorded', '1');
    }
    return t;
  }

  // 接続の本人確認の状態は WebSocket に付けて保存する(休止をまたいで残る)
  connOf(ws) {
    let c = this.conns.get(ws);
    if (!c) {
      c = {
        send: (t) => { try { ws.send(t); } catch { /* 切れている */ } },
        close: () => { try { ws.close(1000, 'bye'); } catch { /* 切れている */ } },
        get state() { return ws.deserializeAttachment(); },
        set state(v) { ws.serializeAttachment(v); },
      };
      this.conns.set(ws, c);
    }
    return c;
  }

  async fetch(request) {
    const id = new URL(request.url).pathname.split('/')[3];
    if (!this.room()) this.metaSet('room', id);
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    this.getCore().open(this.connOf(server));
    await this.ensureExpiry();
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    const text = typeof message === 'string' ? message : new TextDecoder().decode(message);
    await this.getCore().message(this.connOf(ws), text);
  }

  async webSocketClose(ws) { this.getCore().close(this.connOf(ws)); }
  async webSocketError(ws) { this.getCore().close(this.connOf(ws)); }
}

// アカウント(パスキーでのログイン)。中身は accounts.js
export class Accounts extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    this.core = new AccountsCore({ sql: { exec: (q, ...p) => sql.exec(q, ...p).toArray() } });
  }
  // Durable Object どうしの呼び出し(外からは呼べない)
  sessionInfo(cookie) { return this.core.sessionInfo(cookie); }
  record(rec) { return this.core.record(rec); }

  async fetch(request) {
    const url = new URL(request.url);
    const body = request.method === 'POST' ? await request.text() : '';
    const res = await this.core.handle({
      method: request.method, path: url.pathname, origin: url.origin, rpID: url.hostname,
      cookie: readSessionCookie(request.headers.get('Cookie')), body,
    });
    const headers = new Headers({ ...API_HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
    if (res.session !== undefined) headers.append('Set-Cookie', sessionCookie(res.session));
    return new Response(JSON.stringify(res.json), { status: res.status, headers });
  }
}

// ランダム戦の待合室(4人用 p4・3人用 p3 に1つずつ)。中身は lobby.js
export class Lobby extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS recent (account TEXT PRIMARY KEY, list TEXT NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
    this.conns = new WeakMap();
    this.core = null;
  }
  getCore(lobby) {
    if (!this.core) {
      lobby ??= this.sql.exec("SELECT v FROM meta WHERE k = 'lobby'").toArray()[0]?.v;
      const sql = this.sql;
      // 直近の同卓は SQLite に残す(休止をまたいでも覚えておく)
      const recent = {
        get: (id) => { const r = sql.exec('SELECT list FROM recent WHERE account = ?', id).toArray()[0]; return r ? JSON.parse(r.list) : undefined; },
        set: (id, list) => { sql.exec('INSERT OR REPLACE INTO recent (account, list) VALUES (?, ?)', id, JSON.stringify(list)); },
      };
      this.core = new LobbyCore({ lobby, recent, createTable: (table) => this.createTable(table) });
      for (const ws of this.ctx.getWebSockets()) this.core.restore(this.connOf(ws));
    }
    return this.core;
  }
  async createTable(table) {
    const room = newRoomId();
    await this.env.ROOMS.get(this.env.ROOMS.idFromName(room)).initTable(room, table);
    return room;
  }
  connOf(ws) {
    let c = this.conns.get(ws);
    if (!c) {
      c = {
        send: (t) => { try { ws.send(t); } catch { /* 切れている */ } },
        close: (code = 1000, reason = 'bye') => { try { ws.close(code, reason); } catch { /* 切れている */ } },
        get state() { return ws.deserializeAttachment(); },
        set state(v) { ws.serializeAttachment(v); },
      };
      this.conns.set(ws, c);
    }
    return c;
  }
  async fetch(request) {
    const lobby = new URL(request.url).pathname.split('/')[3];
    if (!this.sql.exec("SELECT v FROM meta WHERE k = 'lobby'").toArray().length) this.sql.exec("INSERT INTO meta (k, v) VALUES ('lobby', ?)", lobby);
    let account = null;
    try { account = JSON.parse(request.headers.get(ACCOUNT_HEADER) || 'null'); } catch { account = null; }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    this.getCore(lobby).open(this.connOf(server), account);
    return new Response(null, { status: 101, webSocket: client });
  }
  async webSocketMessage(ws, message) {
    const text = typeof message === 'string' ? message : new TextDecoder().decode(message);
    await this.getCore().message(this.connOf(ws), text);
    await this.keepTicking();
  }
  async webSocketClose(ws) { this.getCore().close(this.connOf(ws)); }
  async webSocketError(ws) { this.getCore().close(this.connOf(ws)); }
  // 並んでいる人がいる間は、5秒ごとに組み直す(60秒待った人のため)
  async keepTicking() {
    if (this.getCore().queue().length && !(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(Date.now() + 5000);
  }
  async alarm() {
    await this.getCore().tick();
    await this.keepTicking();
  }
}
