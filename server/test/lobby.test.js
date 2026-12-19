// 段階4: ランダム戦の待合室(組み方・直近の同卓を避ける・60秒の決まり・入れる人)と、戦績のまとめ、名前の禁止語
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { LobbyCore, AVOID_MS } from '../src/lobby.js';
import { tallyResults } from '../src/records.js';
import { AccountsCore } from '../src/accounts.js';
import { maskName } from '../src/words.js';
import { createDevice, sign } from '../../core/src/online/device.js';
import { lobbyAuth } from '../../core/src/online/lobby.js';

function fakeConn() {
  const got = [];
  return { got, closed: null, state: null, send(t) { got.push(JSON.parse(t)); }, close(code, reason) { this.closed = { code, reason }; } };
}
function setup(lobby = 'p4') {
  let t = 1_800_000_000_000;
  const tables = [];
  const core = new LobbyCore({ lobby, now: () => t, createTable: async (table) => { tables.push(table); return 'room' + tables.length; } });
  return { core, tables, add: (ms) => { t += ms; } };
}
// ログインして端末をつないだ人が、待合室に入って並ぶ
async function arrive(s, id, { bound = true } = {}) {
  const device = await createDevice();
  const conn = fakeConn();
  s.core.open(conn, { id, name: id, icon: 1, devices: bound ? [device.pub] : [] });
  const ch = conn.got.find((m) => m.t === 'challenge');
  await s.core.message(conn, JSON.stringify({ t: 'hello', pub: device.pub, sig: await sign(device, lobbyAuth(s.core.lobby, ch.nonce)) }));
  if (conn.got.some((m) => m.t === 'ready')) await s.core.message(conn, '{"t":"join"}');
  return { conn, device, id };
}
const matched = (p) => p.conn.got.find((m) => m.t === 'matched');

test('待合室: 4人そろったら卓を組み、全員に同じ部屋の番号を知らせる。卓の知らせに参加者とルールが入る', async () => {
  const s = setup();
  const ps = [];
  for (const id of ['a', 'b', 'c']) ps.push(await arrive(s, id));
  assert.equal(s.tables.length, 0);
  assert.deepEqual(ps[0].conn.got.filter((m) => m.t === 'waiting').at(-1), { t: 'waiting', count: 3, need: 4 });
  ps.push(await arrive(s, 'd'));
  await s.core.matching;
  assert.equal(s.tables.length, 1);
  const room = matched(ps[0]).room;
  for (const p of ps) assert.equal(matched(p).room, room);
  const tb = s.tables[0];
  assert.equal(tb.lobby, 'p4');
  assert.equal(tb.rules.length, 'tonpuu');
  assert.deepEqual(tb.players.map((p) => p.pub).sort(), ps.map((p) => p.device.pub).sort());
  assert.ok(tb.players.every((p) => p.icon === 1));
});

test('待合室: ログインしていない人・アカウントにつないでいない端末・署名の合わない人は入れない', async () => {
  const s = setup();
  const c = fakeConn();
  s.core.open(c, null);
  assert.equal(c.got[0].t, 'error'); assert.equal(c.closed.code, 4001);
  const u = await arrive(s, 'x', { bound: false });
  assert.match(u.conn.got.at(-1).reason, /つながっていません/);
  const dev = await createDevice(), other = await createDevice();
  const c2 = fakeConn();
  s.core.open(c2, { id: 'y', name: 'y', devices: [dev.pub] });
  await s.core.message(c2, JSON.stringify({ t: 'hello', pub: dev.pub, sig: await sign(other, lobbyAuth('p4', c2.got[0].nonce)) }));
  assert.equal(c2.got.at(-1).t, 'error');
  assert.equal(s.core.queue().length, 0);
});

test('待合室: 同じアカウントは1つしか並べない(後から並んだ方が残る)', async () => {
  const s = setup();
  const first = await arrive(s, 'a');
  const second = await arrive(s, 'a');
  assert.equal(s.core.queue().length, 1);
  assert.equal(first.conn.closed.code, 4001);
  assert.ok(!second.conn.closed);
});

test('待合室: 直近に同卓した人どうしは避けて組む。避けられないまま60秒たったら避けずに組む', async () => {
  const s = setup('p3');
  // 1卓目: a b c
  const t1 = [];
  for (const id of ['a', 'b', 'c']) t1.push(await arrive(s, id));
  await s.core.matching;
  assert.equal(s.tables.length, 1);
  // a〜f が順に並ぶと、e が来た時点で「a・b・c のうち1人 + d + e」の卓ができる(a・b・c のうち2人は同じ卓にならない)。
  // 残りの2人 + f は避けられないので待ち、60秒たったら組む
  for (let k = 0; k < 20; k++) {
    const s2 = setup('p3');
    s2.core.recent = new Map(s.core.recent);
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) await arrive(s2, id);
    await s2.core.matching;
    assert.equal(s2.tables.length, 1);
    const ids = s2.tables[0].players.map((p) => p.name);
    assert.equal(ids.filter((x) => ['a', 'b', 'c'].includes(x)).length, 1, JSON.stringify(ids));
    s2.add(AVOID_MS);
    await s2.core.tick();
    assert.equal(s2.tables.length, 2);
  }
  // a b c だけが並ぶと、避けられないので組まない。60秒たつと組む
  const s3 = setup('p3');
  s3.core.recent = new Map(s.core.recent);
  for (const id of ['a', 'b', 'c']) await arrive(s3, id);
  await s3.core.matching;
  assert.equal(s3.tables.length, 0);
  s3.add(AVOID_MS);
  await s3.core.tick();
  assert.equal(s3.tables.length, 1);
});

test('待合室: 組み方は到着順ではなく乱数(同じ顔ぶれでも、最初に組まれる人が変わる)', async () => {
  const firsts = new Set();
  for (let k = 0; k < 12; k++) {
    const s = setup('p3');
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) {
      const dev = await createDevice(); const conn = fakeConn();
      // まだ組まないように、並ぶのは全員が入ってから
      s.core.open(conn, { id, name: id, devices: [dev.pub] });
      await s.core.message(conn, JSON.stringify({ t: 'hello', pub: dev.pub, sig: await sign(dev, lobbyAuth('p3', conn.got[0].nonce)) }));
      conn.state = { ...conn.state, queued: true, since: 0 };
    }
    await s.core.tryMatch();
    firsts.add(s.tables[0].players.map((p) => p.name).sort().join(''));
  }
  assert.ok(firsts.size > 2, [...firsts].join(' '));
});

test('戦績: 全員の結果がそろって一致したら入れる。時間切れなら2人以上の一致で入れる。食い違えば入れない', () => {
  const table = { matchId: 'm', lobby: 'p3', players: [{ pub: 'A' }, { pub: 'B' }, { pub: 'C' }] };
  const body = { matchId: 'm', tag: 'm', seats: ['B', 'A', 'C'], players: [0, 1, 2].map((s) => ({ seat: s, rank: [1, 0, 2][s], points: [40000, 50000, 15000][s], tenths: [0, 400, -400][s] })), drops: [0, 0, 1] };
  assert.equal(tallyResults(table, new Map([['A', body], ['B', body]])).status, 'wait');
  const r = tallyResults(table, new Map([['A', body], ['B', body], ['C', body]]));
  assert.equal(r.status, 'record');
  assert.deepEqual(r.record.players, [
    { pub: 'B', rank: 1, points: 40000, tenths: 0, drops: 0 },
    { pub: 'A', rank: 0, points: 50000, tenths: 400, drops: 0 },
    { pub: 'C', rank: 2, points: 15000, tenths: -400, drops: 1 },
  ]);
  assert.equal(tallyResults(table, new Map([['A', body], ['B', body]]), { timeout: true }).status, 'record');
  assert.equal(tallyResults(table, new Map([['A', body]]), { timeout: true }).status, 'wait');
  assert.equal(tallyResults(table, new Map([['A', body], ['B', { ...body, drops: [0, 0, 0] }]])).status, 'conflict');
  assert.equal(tallyResults(table, new Map([['X', body]])).status, 'wait'); // 参加者でない人の結果は数えない
  const ab = tallyResults(table, new Map([['A', { matchId: 'm', aborted: [1, 2], seats: ['B', 'A', 'C'] }], ['B', { matchId: 'm', aborted: [1, 2], seats: ['B', 'A', 'C'] }], ['C', { matchId: 'm', aborted: [1, 2], seats: ['B', 'A', 'C'] }]]));
  assert.deepEqual(ab.record.aborted, ['A', 'C']);
});

test('戦績: アカウントにつないだ端末の結果を、待合室ごとの戦績に入れる(同じ対局は1回だけ)', () => {
  const db = new DatabaseSync(':memory:');
  const acc = new AccountsCore({ sql: { exec: (q, ...p) => db.prepare(q).all(...p) } });
  acc.q("INSERT INTO accounts (id, name, icon, created, recovery) VALUES ('u1', 'U1', 1, 0, 'x'), ('u2', 'U2', 2, 0, 'y')");
  acc.q("INSERT INTO devices (pub, account, created) VALUES ('A', 'u1', 0), ('B', 'u2', 0)");
  const rec = { matchId: 'm1', lobby: 'p3', aborted: null, players: [{ pub: 'A', rank: 0, tenths: 400, drops: 0 }, { pub: 'B', rank: 2, tenths: -400, drops: 1 }, { pub: 'C', rank: 1, tenths: 0, drops: 0 }] };
  assert.equal(acc.record(rec), true);
  assert.equal(acc.record(rec), false);
  acc.record({ matchId: 'm2', lobby: 'p3', aborted: ['A'], players: [] });
  const me1 = acc.me(acc.one("SELECT * FROM accounts WHERE id = 'u1'"));
  assert.deepEqual(me1.stats, [{ lobby: 'p3', games: 1, ranks: [1, 0, 0, 0], tenths: 400, drops: 1 }]);
  const me2 = acc.me(acc.one("SELECT * FROM accounts WHERE id = 'u2'"));
  assert.deepEqual(me2.stats, [{ lobby: 'p3', games: 1, ranks: [0, 0, 1, 0], tenths: -400, drops: 1 }]);
});

test('名前の禁止語: 全角・カタカナ・大文字・間の記号をならして見つけ、その部分だけ「*」にする', () => {
  assert.equal(maskName('たろう'), 'たろう');
  assert.equal(maskName('死ね死ね団'), '****団');
  assert.equal(maskName('ヨシネ'), 'ヨシネ'); // 「しね」は禁止語にしない
  assert.equal(maskName('ＦＵＣＫman'), '****man');
  assert.equal(maskName('ち・ん・こ'), '*****');
  assert.equal(maskName('麻雀好き'), '麻雀好き');
});
