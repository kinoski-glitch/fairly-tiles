// 段階4: アカウント(パスキーでのログイン)のサーバーの中身。
// パスキーの確かめ(SimpleWebAuthn)は、ここでは偽物に差し替えて、アカウント・ログインの状態・復旧用コード・端末のつなぎを確かめる。
// 本物のパスキーでの通しは、ブラウザの仮想の認証器で確かめる(画面の確認)
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { AccountsCore, normalizeCode, sessionCookie, readSessionCookie } from '../src/accounts.js';
import { createDevice, bindProof, b64u } from '../../core/src/online/device.js';
import { randomBytes } from '../../core/src/random.js';

// パスキーの部品の偽物: 問いかけをそのまま返してきたら正しいとみなす
const fakeAuth = {
  async generateRegistrationOptions(o) { return { challenge: b64u(randomBytes(16)), rp: { id: o.rpID }, user: { id: b64u(o.userID), name: o.userName }, excludeCredentials: o.excludeCredentials }; },
  async verifyRegistrationResponse(o) {
    const ok = o.response?.challenge === o.expectedChallenge && o.expectedOrigin === 'https://example.test';
    return ok ? { verified: true, registrationInfo: { credential: { id: o.response.id, publicKey: new Uint8Array([1, 2, 3]), counter: 0, transports: ['internal'] } } } : { verified: false };
  },
  async generateAuthenticationOptions() { return { challenge: b64u(randomBytes(16)) }; },
  async verifyAuthenticationResponse(o) {
    return { verified: o.response?.challenge === o.expectedChallenge && o.credential.id === o.response.id, authenticationInfo: { newCounter: o.credential.counter + 1 } };
  },
};

function setup() {
  const db = new DatabaseSync(':memory:');
  let t = 1_800_000_000_000;
  const clock = { now: () => t, add: (ms) => { t += ms; } };
  const core = new AccountsCore({ sql: { exec: (q, ...p) => db.prepare(q).all(...p) }, now: clock.now, auth: fakeAuth });
  let cookie = null;
  const call = async (method, path, body, { keepCookie = true } = {}) => {
    const res = await core.handle({ method, path, origin: 'https://example.test', rpID: 'example.test', cookie, body: body ? JSON.stringify(body) : '' });
    if (keepCookie && res.session !== undefined) cookie = res.session || null;
    return res;
  };
  return { core, call, clock, setCookie: (c) => { cookie = c; }, getCookie: () => cookie };
}
// パスキーを作る(偽物の認証器: 問いかけをそのまま返す)
async function register(s, name = 'たろう', credId = 'cred-' + b64u(randomBytes(6))) {
  const o = await s.call('POST', '/api/auth/register/options', { name, icon: 3 });
  assert.equal(o.status, 200);
  return s.call('POST', '/api/auth/register/verify', { flow: o.json.flow, response: { id: credId, challenge: o.json.options.challenge } });
}
async function login(s, credId, userHandle) {
  const o = await s.call('POST', '/api/auth/login/options');
  return s.call('POST', '/api/auth/login/verify', { flow: o.json.flow, response: { id: credId, challenge: o.json.options.challenge, response: { userHandle } } });
}

test('アカウント: パスキーで作ると、ログインした状態になり、復旧用コードが1回だけ返る', async () => {
  const s = setup();
  const r = await register(s, 'たろう', 'cred-A');
  assert.equal(r.status, 200);
  assert.equal(r.json.account.name, 'たろう');
  assert.equal(r.json.account.icon, 3);
  assert.match(r.json.recoveryCode, /^[0-9A-Z]{4}(-[0-9A-Z]{4}){4}$/);
  assert.ok(r.session && r.session.length >= 40);
  const me = await s.call('GET', '/api/auth/me');
  assert.equal(me.json.account.id, r.json.account.id);
  assert.equal(me.json.recoveryCode, undefined);
  assert.equal(me.json.passkeys.length, 1);
  // サーバーには合言葉も復旧用コードもそのままは残らない(ハッシュだけ)
  const rows = JSON.stringify(s.core.q('SELECT * FROM sessions')) + JSON.stringify(s.core.q('SELECT * FROM accounts'));
  assert.ok(!rows.includes(r.session));
  assert.ok(!rows.includes(r.json.recoveryCode));
});

test('アカウント: ログアウトしてからパスキーでログインし直せる。問いかけは使い捨てで、5分で切れる', async () => {
  const s = setup();
  const r = await register(s, 'はなこ', 'cred-B');
  await s.call('POST', '/api/auth/logout');
  assert.equal((await s.call('GET', '/api/auth/me')).json.account, null);
  const l = await login(s, 'cred-B', r.json.account.id);
  assert.equal(l.status, 200);
  assert.equal(l.json.account.id, r.json.account.id);
  // 同じ問いかけは2回使えない
  const o = await s.call('POST', '/api/auth/login/options');
  const body = { flow: o.json.flow, response: { id: 'cred-B', challenge: o.json.options.challenge } };
  assert.equal((await s.call('POST', '/api/auth/login/verify', body)).status, 200);
  assert.equal((await s.call('POST', '/api/auth/login/verify', body)).status, 400);
  // 5分を過ぎた問いかけは使えない
  const o2 = await s.call('POST', '/api/auth/login/options');
  s.clock.add(5 * 60000 + 1);
  assert.equal((await s.call('POST', '/api/auth/login/verify', { flow: o2.json.flow, response: { id: 'cred-B', challenge: o2.json.options.challenge } })).status, 400);
  // 知らないパスキー・アカウントの番号が合わないパスキーは断る
  assert.equal((await login(s, 'cred-unknown')).status, 404);
  assert.equal((await login(s, 'cred-B', 'someone-else')).status, 400);
});

test('アカウント: 別の端末用のパスキーを足して、どちらでもログインできる。最後の1本は外せない', async () => {
  const s = setup();
  const r = await register(s, 'じろう', 'cred-C1');
  const o = await s.call('POST', '/api/auth/passkeys/options');
  assert.deepEqual(o.json.options.excludeCredentials, [{ id: 'cred-C1' }]);
  const v = await s.call('POST', '/api/auth/passkeys/verify', { flow: o.json.flow, response: { id: 'cred-C2', challenge: o.json.options.challenge } });
  assert.equal(v.json.passkeys.length, 2);
  await s.call('POST', '/api/auth/logout');
  assert.equal((await login(s, 'cred-C2', r.json.account.id)).json.account.id, r.json.account.id);
  assert.equal((await s.call('POST', '/api/auth/passkeys/remove', { id: 'cred-C1' })).json.passkeys.length, 1);
  assert.equal((await s.call('POST', '/api/auth/passkeys/remove', { id: 'cred-C2' })).status, 400);
  // ログインしていなければ足せない
  await s.call('POST', '/api/auth/logout');
  assert.equal((await s.call('POST', '/api/auth/passkeys/options')).status, 401);
});

test('アカウント: 復旧用コードでログインでき、使ったコードは使えなくなる(新しいコードが1回だけ返る)', async () => {
  const s = setup();
  const r = await register(s, 'さぶろう', 'cred-D');
  await s.call('POST', '/api/auth/logout');
  // 小文字・区切りなし・紛らわしい文字(O と 0)でも受け付ける
  const typed = r.json.recoveryCode.toLowerCase().replace(/-/g, '').replace(/0/g, 'o');
  assert.equal(normalizeCode(typed), r.json.recoveryCode);
  const rec = await s.call('POST', '/api/auth/recover', { code: typed });
  assert.equal(rec.status, 200);
  assert.equal(rec.json.account.id, r.json.account.id);
  assert.notEqual(rec.json.recoveryCode, r.json.recoveryCode);
  await s.call('POST', '/api/auth/logout');
  assert.equal((await s.call('POST', '/api/auth/recover', { code: r.json.recoveryCode })).status, 404);
  assert.equal((await s.call('POST', '/api/auth/recover', { code: rec.json.recoveryCode })).status, 200);
  assert.equal((await s.call('POST', '/api/auth/recover', { code: 'short' })).status, 404);
});

test('アカウント: 端末の鍵をつなぐには、その鍵での署名が要る。ほかのアカウントの端末はつなげない', async () => {
  const s = setup();
  const a = await register(s, 'A', 'cred-E1');
  const dev = await createDevice();
  // 時刻はサーバーの時計に合わせる
  const proof = await bindProof(dev, a.json.account.id, s.clock.now());
  const ok = await s.call('POST', '/api/auth/device', proof);
  assert.deepEqual(ok.json.devices, [dev.pub]);
  // 別のアカウントあての証明・古い証明・鍵が違う証明は断る
  assert.equal((await s.call('POST', '/api/auth/device', await bindProof(dev, 'other', s.clock.now()))).status, 400);
  assert.equal((await s.call('POST', '/api/auth/device', await bindProof(dev, a.json.account.id, s.clock.now() - 10 * 60000))).status, 400);
  const other = await createDevice();
  assert.equal((await s.call('POST', '/api/auth/device', { ...proof, pub: other.pub })).status, 400);
  // 別のアカウントが同じ端末をつなごうとしても断る
  const cookieA = s.getCookie();
  const b = await register(s, 'B', 'cred-E2');
  assert.equal((await s.call('POST', '/api/auth/device', await bindProof(dev, b.json.account.id, s.clock.now()))).status, 409);
  s.setCookie(cookieA);
  assert.equal((await s.call('GET', '/api/auth/me')).json.account.name, 'A');
});

test('アカウント: 名前とアイコンを変えられる。名前は決まりどおりに整える。アカウントを消すと全部消える', async () => {
  const s = setup();
  await register(s, 'X', 'cred-F');
  const p = await s.call('POST', '/api/auth/profile', { name: '  ‮とても長い名前のプレイヤーです  ', icon: 7 });
  assert.equal(p.json.account.name, 'とても長い名前のプレイヤー'.slice(0, 12));
  assert.equal(p.json.account.icon, 7);
  const del = await s.call('POST', '/api/auth/delete');
  assert.equal(del.session, '');
  assert.equal(s.core.q('SELECT * FROM accounts').length, 0);
  assert.equal(s.core.q('SELECT * FROM passkeys').length, 0);
  assert.equal((await login(s, 'cred-F')).status, 404);
});

test('アカウント: 壊れた通信・大きすぎる通信・知らない道は断る。Cookie は HttpOnly・Secure・SameSite=Strict', async () => {
  const s = setup();
  assert.equal((await s.core.handle({ method: 'POST', path: '/api/auth/recover', origin: 'https://example.test', rpID: 'example.test', body: '{' })).status, 400);
  assert.equal((await s.core.handle({ method: 'POST', path: '/api/auth/recover', origin: 'https://example.test', rpID: 'example.test', body: 'x'.repeat(20000) })).status, 413);
  assert.equal((await s.call('GET', '/api/auth/nothing')).status, 404);
  const c = sessionCookie('abc');
  for (const part of ['ft_session=abc', 'HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/api']) assert.ok(c.includes(part), part);
  assert.match(sessionCookie(''), /Max-Age=0/);
  assert.equal(readSessionCookie('a=1; ft_session=xyz; b=2'), 'xyz');
  // 期限の切れたログインの状態は使えない
  await register(s, 'Y', 'cred-G');
  s.clock.add(181 * 86400000);
  assert.equal((await s.call('GET', '/api/auth/me')).json.account, null);
});
