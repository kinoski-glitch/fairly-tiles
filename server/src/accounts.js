// アカウント(パスキーでのログイン)のサーバーの中身(設計書「ログイン(パスキー)」「ログインの実装の細部」)。
// Cloudflare の Durable Object(worker.js の Accounts)から使うが、Cloudflare に依存しない形にして、手元のテストでも動かす。
//
// 預かるもの: アカウントの番号(乱数)・表示名・アイコン、パスキーの公開鍵、ログインの合言葉と復旧用コードのハッシュ、
// アカウントにつないだ端末の公開鍵。メールアドレスやパスワードは預からない。対局の鍵(山の暗号)には関わらない。
//
// 通信(すべて JSON。書き換えは POST だけ):
//   GET  /api/auth/me                   ログイン中ならアカウントとパスキーの一覧
//   POST /api/auth/register/options     { name, icon }  アカウントを作る問いかけ
//   POST /api/auth/register/verify      { flow, response }  パスキーを確かめてアカウントを作る(復旧用コードを1回だけ返す)
//   POST /api/auth/login/options        ログインの問いかけ(パスキーを選ぶだけ。名前は要らない)
//   POST /api/auth/login/verify         { flow, response }
//   POST /api/auth/passkeys/options     ログイン中: 別の端末用のパスキーを足す問いかけ
//   POST /api/auth/passkeys/verify      { flow, response }
//   POST /api/auth/passkeys/remove      { id }  パスキーを外す(最後の1本は外せない)
//   POST /api/auth/recover              { code }  復旧用コードでログイン(コードは新しくなる)
//   POST /api/auth/recovery             ログイン中: 復旧用コードを作り直す
//   POST /api/auth/profile              { name, icon }
//   POST /api/auth/device               { pub, t, sig }  この端末の対局の鍵をアカウントにつなぐ
//   POST /api/auth/logout
//   POST /api/auth/delete               アカウントを消す
import * as webauthn from '@simplewebauthn/server';
import { b64u, fromB64u, verifyBindProof } from '../../core/src/online/device.js';
import { cleanName } from '../../core/src/online/names.js';
import { randomBytes, randomInt } from '../../core/src/random.js';

export const SESSION_COOKIE = 'ft_session';
export const LIMITS = Object.freeze({ bodyBytes: 16 * 1024, sessionDays: 180, challengeMs: 5 * 60000, passkeys: 20 });
const DAY = 86400000;
const RP_NAME = 'fairly-tiles';
// 復旧用コードの文字: 紛らわしい I・L・O・U を除いた32種類(1文字5ビット。20文字で100ビット)
const CODE_ABC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function initSchema(sql) {
  sql.exec(`CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, name TEXT NOT NULL, icon INTEGER, created INTEGER NOT NULL, recovery TEXT NOT NULL)`);
  sql.exec(`CREATE TABLE IF NOT EXISTS passkeys (id TEXT PRIMARY KEY, account TEXT NOT NULL, public_key TEXT NOT NULL, counter INTEGER NOT NULL,
    transports TEXT NOT NULL, created INTEGER NOT NULL, last_used INTEGER)`);
  sql.exec('CREATE INDEX IF NOT EXISTS passkeys_account ON passkeys (account)');
  sql.exec('CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, account TEXT NOT NULL, expires INTEGER NOT NULL)');
  sql.exec('CREATE TABLE IF NOT EXISTS challenges (flow TEXT PRIMARY KEY, kind TEXT NOT NULL, challenge TEXT NOT NULL, account TEXT, data TEXT, expires INTEGER NOT NULL)');
  sql.exec('CREATE TABLE IF NOT EXISTS devices (pub TEXT PRIMARY KEY, account TEXT NOT NULL, created INTEGER NOT NULL)');
  // ランダム戦の戦績(待合室ごと)と、記録した対局(同じ対局を2回入れない)
  sql.exec(`CREATE TABLE IF NOT EXISTS stats (account TEXT NOT NULL, lobby TEXT NOT NULL, games INTEGER NOT NULL DEFAULT 0,
    r1 INTEGER NOT NULL DEFAULT 0, r2 INTEGER NOT NULL DEFAULT 0, r3 INTEGER NOT NULL DEFAULT 0, r4 INTEGER NOT NULL DEFAULT 0,
    tenths INTEGER NOT NULL DEFAULT 0, drops INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (account, lobby))`);
  sql.exec('CREATE TABLE IF NOT EXISTS recorded (match_id TEXT PRIMARY KEY, t INTEGER NOT NULL)');
}

const sha256 = async (s) => b64u(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))));
const token = () => b64u(randomBytes(32));
export function newRecoveryCode() {
  const chars = Array.from({ length: 20 }, () => CODE_ABC[randomInt(32)]).join('');
  return chars.match(/.{4}/g).join('-');
}
// 入力された復旧用コードを決まった形にする(小文字・区切り・紛らわしい文字を許す)
export function normalizeCode(s) {
  const t = String(s ?? '').toUpperCase().replace(/[IL]/g, '1').replace(/O/g, '0').replace(/[^0-9A-Z]/g, '');
  return t.length === 20 && [...t].every((c) => CODE_ABC.includes(c)) ? t.match(/.{4}/g).join('-') : null;
}
const iconOf = (v) => (Number.isInteger(v) && v >= 0 && v < 1000 ? v : null);

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export class AccountsCore {
  /**
   * sql: { exec(文, ...値) → 行の配列 }(Durable Object の SQLite、テストでは node:sqlite)
   * now(): いまの時刻(ミリ秒)。auth: パスキーの部品(テストで差し替えられる。既定は SimpleWebAuthn)
   */
  constructor({ sql, now = () => Date.now(), auth = webauthn }) {
    Object.assign(this, { sql, now, auth });
    initSchema(sql);
  }
  q(text, ...params) { return this.sql.exec(text, ...params); }
  one(text, ...params) { return this.q(text, ...params)[0] ?? null; }

  /**
   * req: { method, path, origin(ページのオリジン), rpID(サイトのホスト名), cookie(ft_session の値), body(JSON の文字) }
   * 返り値: { status, json, session?(新しい合言葉。'' は消す) }
   */
  async handle(req) {
    try {
      if (req.method === 'POST' && (req.body?.length ?? 0) > LIMITS.bodyBytes) throw new HttpError(413, '通信が大きすぎる');
      let body = {};
      if (req.method === 'POST' && req.body) { try { body = JSON.parse(req.body); } catch { throw new HttpError(400, 'JSON でない'); } }
      if (!body || typeof body !== 'object') body = {};
      const ctx = { ...req, body, account: await this.sessionAccount(req.cookie) };
      const route = ROUTES[`${req.method} ${req.path}`];
      if (!route) throw new HttpError(404, 'not found');
      if (route.auth && !ctx.account) throw new HttpError(401, 'ログインしていない');
      return await route.run.call(this, ctx);
    } catch (e) {
      if (e instanceof HttpError) return { status: e.status, json: { error: e.message } };
      return { status: 400, json: { error: '確かめられなかった' } };
    }
  }

  // ---- ログインの状態 ----
  async sessionAccount(cookie) {
    if (!cookie || cookie.length > 100) return null;
    const row = this.one('SELECT account, expires FROM sessions WHERE hash = ?', await sha256(cookie));
    if (!row || row.expires < this.now()) return null;
    return this.one('SELECT * FROM accounts WHERE id = ?', row.account);
  }
  async newSession(account) {
    const t = token();
    this.q('DELETE FROM sessions WHERE expires < ?', this.now());
    this.q('INSERT INTO sessions (hash, account, expires) VALUES (?, ?, ?)', await sha256(t), account, this.now() + LIMITS.sessionDays * DAY);
    return t;
  }

  // ---- 問いかけ(使い捨て・5分) ----
  saveChallenge(kind, challenge, account = null, data = null) {
    const flow = b64u(randomBytes(16));
    this.q('DELETE FROM challenges WHERE expires < ?', this.now());
    this.q('INSERT INTO challenges (flow, kind, challenge, account, data, expires) VALUES (?, ?, ?, ?, ?, ?)', flow, kind, challenge, account, data, this.now() + LIMITS.challengeMs);
    return flow;
  }
  takeChallenge(flow, kind) {
    if (typeof flow !== 'string') throw new HttpError(400, '問いかけがない');
    const row = this.one('SELECT * FROM challenges WHERE flow = ?', flow);
    this.q('DELETE FROM challenges WHERE flow = ?', flow);
    if (!row || row.kind !== kind || row.expires < this.now()) throw new HttpError(400, '問いかけが古いか、ない');
    return row;
  }

  me(account) {
    const passkeys = this.q('SELECT id, created, last_used FROM passkeys WHERE account = ? ORDER BY created', account.id)
      .map((p) => ({ id: p.id, created: p.created, lastUsed: p.last_used }));
    const devices = this.q('SELECT pub FROM devices WHERE account = ?', account.id).map((d) => d.pub);
    const stats = this.q('SELECT * FROM stats WHERE account = ? ORDER BY lobby DESC', account.id)
      .map((x) => ({ lobby: x.lobby, games: x.games, ranks: [x.r1, x.r2, x.r3, x.r4], tenths: x.tenths, drops: x.drops }));
    return { account: { id: account.id, name: account.name, icon: account.icon, created: account.created }, passkeys, devices, stats };
  }

  // ---- サーバーの中から使う(Worker と部屋の Durable Object。外からは呼べない) ----
  // Cookie の合言葉 → アカウント(待合室に渡す)
  async sessionInfo(cookie) {
    const a = await this.sessionAccount(cookie);
    if (!a) return null;
    return { id: a.id, name: a.name, icon: a.icon, devices: this.q('SELECT pub FROM devices WHERE account = ?', a.id).map((d) => d.pub) };
  }
  // ランダム戦の対局を戦績に入れる(records.js の tallyResults の record)。同じ対局は1回だけ
  record(rec) {
    if (!rec?.matchId || this.one('SELECT match_id FROM recorded WHERE match_id = ?', rec.matchId)) return false;
    this.q('INSERT INTO recorded (match_id, t) VALUES (?, ?)', rec.matchId, this.now());
    const accountOf = (pub) => this.one('SELECT account FROM devices WHERE pub = ?', pub)?.account ?? null;
    const row = (account) => {
      this.q('INSERT OR IGNORE INTO stats (account, lobby) VALUES (?, ?)', account, rec.lobby);
      return account;
    };
    for (const pub of rec.aborted || []) {
      const a = accountOf(pub);
      if (a) this.q('UPDATE stats SET drops = drops + 1 WHERE account = ? AND lobby = ?', row(a), rec.lobby);
    }
    for (const p of rec.players || []) {
      const a = accountOf(p.pub);
      if (!a || !Number.isInteger(p.rank) || p.rank < 0 || p.rank > 3) continue;
      this.q(`UPDATE stats SET games = games + 1, r${p.rank + 1} = r${p.rank + 1} + 1, tenths = tenths + ?, drops = drops + ? WHERE account = ? AND lobby = ?`,
        p.tenths | 0, p.drops | 0, row(a), rec.lobby);
    }
    return true;
  }

  // パスキーを作る問いかけ(新しいアカウント、または今のアカウントに足す)
  async registrationOptions(ctx, accountId, name, exclude = []) {
    return this.auth.generateRegistrationOptions({
      rpName: RP_NAME, rpID: ctx.rpID, userID: fromB64u(accountId), userName: name, userDisplayName: name,
      attestationType: 'none', excludeCredentials: exclude.map((id) => ({ id })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
    });
  }
  async verifyRegistration(ctx, row) {
    const v = await this.auth.verifyRegistrationResponse({
      response: ctx.body.response, expectedChallenge: row.challenge, expectedOrigin: ctx.origin, expectedRPID: ctx.rpID, requireUserVerification: false,
    });
    if (!v.verified) throw new HttpError(400, 'パスキーを確かめられなかった');
    const c = v.registrationInfo.credential;
    if (this.one('SELECT id FROM passkeys WHERE id = ?', c.id)) throw new HttpError(409, 'このパスキーはもう使われている');
    return c;
  }
  addPasskey(account, c) {
    this.q('INSERT INTO passkeys (id, account, public_key, counter, transports, created) VALUES (?, ?, ?, ?, ?, ?)',
      c.id, account, b64u(c.publicKey), c.counter ?? 0, JSON.stringify(c.transports ?? []), this.now());
  }
}

const ROUTES = {
  'GET /api/auth/me': {
    async run(ctx) {
      if (!ctx.account) return { status: 200, json: { account: null } };
      return { status: 200, json: this.me(ctx.account) };
    },
  },

  'POST /api/auth/register/options': {
    async run(ctx) {
      const name = cleanName(ctx.body.name, 'プレイヤー');
      const id = b64u(randomBytes(16));
      const options = await this.registrationOptions(ctx, id, name);
      const flow = this.saveChallenge('register', options.challenge, id, JSON.stringify({ name, icon: iconOf(ctx.body.icon) }));
      return { status: 200, json: { flow, options } };
    },
  },
  'POST /api/auth/register/verify': {
    async run(ctx) {
      const row = this.takeChallenge(ctx.body.flow, 'register');
      const c = await this.verifyRegistration(ctx, row);
      const { name, icon } = JSON.parse(row.data);
      const code = newRecoveryCode();
      this.q('INSERT INTO accounts (id, name, icon, created, recovery) VALUES (?, ?, ?, ?, ?)', row.account, name, icon, this.now(), await sha256(code));
      this.addPasskey(row.account, c);
      const session = await this.newSession(row.account);
      const account = this.one('SELECT * FROM accounts WHERE id = ?', row.account);
      return { status: 200, json: { ...this.me(account), recoveryCode: code }, session };
    },
  },

  'POST /api/auth/login/options': {
    async run(ctx) {
      const options = await this.auth.generateAuthenticationOptions({ rpID: ctx.rpID, userVerification: 'preferred', allowCredentials: [] });
      return { status: 200, json: { flow: this.saveChallenge('login', options.challenge), options } };
    },
  },
  'POST /api/auth/login/verify': {
    async run(ctx) {
      const row = this.takeChallenge(ctx.body.flow, 'login');
      const res = ctx.body.response;
      const pk = typeof res?.id === 'string' ? this.one('SELECT * FROM passkeys WHERE id = ?', res.id) : null;
      if (!pk) throw new HttpError(404, 'このパスキーのアカウントがない(消したアカウントかもしれません)');
      const handle = res.response?.userHandle;
      if (handle && handle !== pk.account) throw new HttpError(400, 'パスキーとアカウントが合わない');
      const v = await this.auth.verifyAuthenticationResponse({
        response: res, expectedChallenge: row.challenge, expectedOrigin: ctx.origin, expectedRPID: ctx.rpID, requireUserVerification: false,
        credential: { id: pk.id, publicKey: fromB64u(pk.public_key), counter: pk.counter, transports: JSON.parse(pk.transports) },
      });
      if (!v.verified) throw new HttpError(400, 'パスキーを確かめられなかった');
      this.q('UPDATE passkeys SET counter = ?, last_used = ? WHERE id = ?', v.authenticationInfo.newCounter, this.now(), pk.id);
      const session = await this.newSession(pk.account);
      return { status: 200, json: this.me(this.one('SELECT * FROM accounts WHERE id = ?', pk.account)), session };
    },
  },

  'POST /api/auth/passkeys/options': {
    auth: true,
    async run(ctx) {
      const ids = this.q('SELECT id FROM passkeys WHERE account = ?', ctx.account.id).map((p) => p.id);
      if (ids.length >= LIMITS.passkeys) throw new HttpError(400, `パスキーは${LIMITS.passkeys}本まで`);
      const options = await this.registrationOptions(ctx, ctx.account.id, ctx.account.name, ids);
      return { status: 200, json: { flow: this.saveChallenge('add', options.challenge, ctx.account.id), options } };
    },
  },
  'POST /api/auth/passkeys/verify': {
    auth: true,
    async run(ctx) {
      const row = this.takeChallenge(ctx.body.flow, 'add');
      if (row.account !== ctx.account.id) throw new HttpError(400, '問いかけのアカウントが違う');
      this.addPasskey(ctx.account.id, await this.verifyRegistration(ctx, row));
      return { status: 200, json: this.me(ctx.account) };
    },
  },
  'POST /api/auth/passkeys/remove': {
    auth: true,
    async run(ctx) {
      const n = this.q('SELECT id FROM passkeys WHERE account = ?', ctx.account.id).length;
      if (n <= 1) throw new HttpError(400, '最後のパスキーは外せない');
      this.q('DELETE FROM passkeys WHERE id = ? AND account = ?', String(ctx.body.id), ctx.account.id);
      return { status: 200, json: this.me(ctx.account) };
    },
  },

  'POST /api/auth/recover': {
    async run(ctx) {
      const code = normalizeCode(ctx.body.code);
      const account = code ? this.one('SELECT * FROM accounts WHERE recovery = ?', await sha256(code)) : null;
      if (!account) throw new HttpError(404, '復旧用コードが合わない');
      const fresh = newRecoveryCode(); // 使ったコードは使えなくする
      this.q('UPDATE accounts SET recovery = ? WHERE id = ?', await sha256(fresh), account.id);
      const session = await this.newSession(account.id);
      return { status: 200, json: { ...this.me(account), recoveryCode: fresh }, session };
    },
  },
  'POST /api/auth/recovery': {
    auth: true,
    async run(ctx) {
      const fresh = newRecoveryCode();
      this.q('UPDATE accounts SET recovery = ? WHERE id = ?', await sha256(fresh), ctx.account.id);
      return { status: 200, json: { recoveryCode: fresh } };
    },
  },
  'POST /api/auth/profile': {
    auth: true,
    async run(ctx) {
      const name = cleanName(ctx.body.name, ctx.account.name);
      this.q('UPDATE accounts SET name = ?, icon = ? WHERE id = ?', name, iconOf(ctx.body.icon), ctx.account.id);
      return { status: 200, json: this.me(this.one('SELECT * FROM accounts WHERE id = ?', ctx.account.id)) };
    },
  },
  'POST /api/auth/device': {
    auth: true,
    async run(ctx) {
      if (!(await verifyBindProof(ctx.body, ctx.account.id, this.now()))) throw new HttpError(400, '端末の鍵の証明が正しくない');
      const row = this.one('SELECT account FROM devices WHERE pub = ?', ctx.body.pub);
      if (row && row.account !== ctx.account.id) throw new HttpError(409, 'この端末はほかのアカウントにつながっている');
      if (!row) this.q('INSERT INTO devices (pub, account, created) VALUES (?, ?, ?)', ctx.body.pub, ctx.account.id, this.now());
      return { status: 200, json: this.me(ctx.account) };
    },
  },
  'POST /api/auth/logout': {
    async run(ctx) {
      if (ctx.cookie) this.q('DELETE FROM sessions WHERE hash = ?', await sha256(ctx.cookie));
      return { status: 200, json: { account: null }, session: '' };
    },
  },
  'POST /api/auth/delete': {
    auth: true,
    async run(ctx) {
      const id = ctx.account.id;
      for (const t of ['passkeys', 'sessions', 'devices', 'stats']) this.q(`DELETE FROM ${t} WHERE account = ?`, id);
      this.q('DELETE FROM accounts WHERE id = ?', id);
      return { status: 200, json: { account: null }, session: '' };
    },
  },
};

// Cookie の文字(Set-Cookie)。合言葉が '' なら消す
export function sessionCookie(value) {
  const base = `${SESSION_COOKIE}=${value}; Path=/api; HttpOnly; Secure; SameSite=Strict`;
  return value ? `${base}; Max-Age=${LIMITS.sessionDays * 86400}` : `${base}; Max-Age=0`;
}
export function readSessionCookie(header) {
  for (const part of String(header ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === SESSION_COOKIE) return v.join('=');
  }
  return null;
}
