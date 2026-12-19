// 段階4: 1つの部屋で対局を続ける(対局ごとの区切り・場決めのやり直し・結果の通信・部屋の成績表・ログからの検証)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDevice } from '../src/online/device.js';
import { Session, createLocalRelay } from '../src/online/session.js';
import { RoomState, playRoomMatch } from '../src/online/roomstate.js';
import { verifyRoomLog } from '../src/online/verify.js';
import { createLocalLink } from '../src/game/link.js';
import { attachCpu } from '../src/game/cpu.js';
import { DEFAULT_GAME_RULES } from '../src/game/match.js';
import { toCsv, totals } from '../src/game/record.js';
import { randomBytes, hex } from '../src/crypto.js';

const until = (cond) => new Promise((resolve) => { const t = setInterval(() => { if (cond()) { clearInterval(t); resolve(); } }, 5); });

// 部屋の1人(1台の端末)。画面(web/src/online.js)と同じように、開始の通信を読んだら区切りを作り、前の対局が終わってから次を打つ
function member(relay, device) {
  const state = new RoomState();
  const session = new Session({ room: relay.room, post: (by, x) => relay.post(by, x) });
  const done = [], errors = [];
  let queue = Promise.resolve();
  session.onEntry = (e) => {
    if (state.apply(e) !== 'start') return;
    const m = state.current;
    m.epoch = session.newEpoch();
    if (!m.start.players.includes(device.pub)) return;
    const connect = () => { const l = createLocalLink(); attachCpu(l.client); return l.host; };
    queue = queue.then(() => playRoomMatch({ session, state, m, locals: [{ device, human: true, connect }] })).then((r) => done.push(r), (err) => errors.push(err));
  };
  relay.subscribe((e) => session.receive(e));
  return { device, state, session, done, errors, send: (kind, body) => session.sender(device)(kind, body) };
}

test('部屋: 同じ部屋で2回続けて対局し、場決めをやり直し、結果が成績表にそろい、ログから全部検証できる', { timeout: 900000 }, async () => {
  const relay = createLocalRelay('room-' + hex(randomBytes(8)));
  const devices = await Promise.all([0, 1, 2, 3, 4].map(() => createDevice()));
  // 5人が入室する(5人目は2回目の対局だけに入る)
  const ms = devices.map((d) => member(relay, d));
  for (let i = 0; i < 5; i++) { ms[i].send('join', { name: `P${i}`, icon: i, voice: null, cpu: false }); await until(() => relay.entries.length >= i + 1); }
  assert.equal(ms[3].state.host, devices[0].pub);
  const rules = { ...DEFAULT_GAME_RULES, length: 'tonpuu' };
  const start = (players) => { const matchId = 'match-' + hex(randomBytes(8)); ms[0].send('start', { matchId, tag: matchId, players, rules, firstDealer: 0, draw: true }); return matchId; };
  // 部屋を作った人以外の開始は受け付けない
  ms[1].send('start', { matchId: 'x', tag: 'x', players: devices.slice(0, 4).map((d) => d.pub), rules, firstDealer: 0, draw: true });
  start(devices.slice(0, 4).map((d) => d.pub));
  await until(() => ms[0].done.length >= 1 || ms[0].errors.length);
  assert.deepEqual(ms[0].errors, []);
  // 1回目が終わったら、顔ぶれを変えて2回目(P1 が抜けて P4 が入る)
  start([0, 2, 3, 4].map((i) => devices[i].pub));
  const players2 = [0, 2, 3, 4];
  await until(() => players2.every((i) => ms[i].done.length >= (i === 4 ? 1 : 2)) || ms.some((m) => m.errors.length));
  for (const m of ms) assert.deepEqual(m.errors, []);
  // 結果がすべて届くまで待つ(1回目 4人、2回目 4人)
  await until(() => ms.every((m) => m.state.matches.length === 2 && m.state.matches.every((x) => x.results.size === 4)));
  // 全員の部屋の成績表が同じ。2対局 × 4人
  const recs = ms.map((m) => m.state.records());
  for (const r of recs) assert.deepEqual(r, recs[0]);
  assert.equal(recs[0].length, 2);
  assert.deepEqual(recs[0].map((r) => r.n), [1, 2]);
  // 対局の点数は、打った端末が受け取った終局の結果と同じ
  assert.deepEqual(recs[0][0].players.map((p) => p.points), ms[0].done[0].final.scores);
  assert.deepEqual(recs[0][1].players.map((p) => p.points), ms[0].done[1].final.scores);
  // 同じ人(公開鍵)は対局をまたいでまとめる: 5人。P0 は2対局
  const sum = totals(recs[0]);
  assert.equal(sum.length, 5);
  assert.equal(sum.find((x) => x.name === 'P0').games, 2);
  assert.equal(toCsv(recs[0]).trim().split('\r\n').length, 1 + 8);
  // 2回目の場決めは、2回目の顔ぶれでやり直している
  assert.deepEqual([...ms[0].done[1].seats].sort(), players2.map((i) => devices[i].pub).sort());
  // ログだけから: 2対局とも検証が通り、送られた結果がログから計算し直した結果と一致する
  const rep = await verifyRoomLog(relay.entries.map((e) => JSON.parse(JSON.stringify(e))));
  assert.equal(rep.ok, true, JSON.stringify(rep.problems));
  assert.equal(rep.matches.length, 2);
  for (const x of rep.matches) { assert.equal(x.ok, true); assert.equal(x.results, 4); }
});

test('部屋: 1人だけ違う結果を送ると、その対局は成績表に載らない', () => {
  const st = new RoomState();
  const pubs = ['A', 'B', 'C', 'D'];
  let seq = 0;
  const put = (by, kind, body) => st.apply({ seq: seq++, t: 0, by, msg: { kind, body } });
  for (const p of pubs) put(p, 'join', { name: p });
  assert.equal(put('B', 'start', { matchId: 'm1', players: pubs, rules: {}, firstDealer: 0 }), null); // 部屋を作った人ではない
  assert.equal(put('A', 'start', { matchId: 'm1', players: pubs, rules: {}, firstDealer: 0 }), 'start');
  assert.equal(put('A', 'start', { matchId: 'm1', players: pubs, rules: {}, firstDealer: 0 }), null); // 同じ番号の対局は1回だけ
  const stats = { rounds: 4, ranks: [0, 0, 0, 0], yaku: {} };
  const body = (points) => ({
    matchId: 'm1', tag: 'm1', seats: pubs, firstDealer: 0, length: 'tonpuu', uma: '10-20', rounds: 4,
    players: points.map((p, i) => ({ seat: i, rank: i, points: p, tenths: 0, yakitori: false, stats })),
  });
  const good = body([40000, 30000, 20000, 10000]);
  put('A', 'result', good); put('B', 'result', good); put('C', 'result', good);
  assert.equal(st.records().length, 1);
  assert.equal(put('E', 'result', good), null); // 参加者ではない
  put('D', 'result', body([50000, 30000, 20000, 0])); // 1人だけ違う結果
  assert.equal(st.outcome(st.matches[0]).status, 'conflict');
  assert.equal(st.records().length, 0);
});

test('部屋: CPU の席は、部屋を作った人がつながっていれば切断扱いにならない', { timeout: 300000 }, async () => {
  const relay = createLocalRelay('room-' + hex(randomBytes(8)));
  const devices = await Promise.all([0, 1, 2, 3].map(() => createDevice()));
  // 席0〜1は人、席2〜3は CPU(席0の端末で動く)。サーバーにつながっているのは人の端末だけ
  const humans = [0, 1].map((i) => ({ device: devices[i], state: new RoomState(), session: new Session({ room: relay.room, post: (by, x) => relay.post(by, x) }) }));
  const members = [];
  for (const h of humans) {
    h.session.onEntry = (e) => { if (h.state.apply(e) === 'start') h.state.current.epoch = h.session.newEpoch(); };
    relay.subscribe((e) => h.session.receive(e));
    h.session.setPresence([devices[0].pub, devices[1].pub]);
  }
  const send = (i, kind, body) => humans[0].session.sender(devices[i])(kind, body);
  humans[1].session.sender(devices[1]);
  send(0, 'join', { name: 'P0' }); await until(() => relay.entries.length >= 1);
  humans[1].session.sender(devices[1])('join', { name: 'P1' }); await until(() => relay.entries.length >= 2);
  send(2, 'join', { name: 'CPU 1', cpu: true }); send(3, 'join', { name: 'CPU 2', cpu: true });
  const matchId = 'match-' + hex(randomBytes(8));
  send(0, 'start', { matchId, tag: matchId, players: devices.map((d) => d.pub), rules: { ...DEFAULT_GAME_RULES, length: 'tonpuu' }, firstDealer: 0, draw: true });
  await until(() => humans.every((h) => h.state.matches.length === 1));
  const connect = () => { const l = createLocalLink(); attachCpu(l.client); return l.host; };
  class Stop extends Error {}
  const ctl = new AbortController();
  // 2局打ったら止める(各端末で)
  const runs = humans.map((h, i) => { let n = 0; return playRoomMatch({
    session: h.session, state: h.state, m: h.state.current, dropAfterMs: 1, voteEveryMs: 5, signal: ctl.signal,
    locals: i === 0 ? [0, 2, 3].map((s) => ({ device: devices[s], human: s === 0, connect })) : [{ device: devices[1], human: true, connect }],
    onRound: (res, params, info) => { members.push(info.members.length); if (++n >= 2) throw new Stop(); },
  }).catch((e) => { if (!(e instanceof Stop)) throw e; }); });
  try { await Promise.all(runs); } finally { ctl.abort(); }
  assert.ok(members.every((n) => n === 4), JSON.stringify(members));
  assert.ok(!relay.entries.some((e) => e.msg.kind === 'drop'), '切断の票が出た');
});

test('部屋: 三人打ちを3台で打ち、場決め(東南西)・北抜き・局後の検証・成績表・ログからの検証がそろう', { timeout: 600000 }, async () => {
  const relay = createLocalRelay('room-' + hex(randomBytes(8)));
  const devices = await Promise.all([0, 1, 2].map(() => createDevice()));
  const ms = devices.map((d) => member(relay, d));
  for (let i = 0; i < 3; i++) { ms[i].send('join', { name: `P${i}`, icon: i, cpu: false }); await until(() => relay.entries.length >= i + 1); }
  const matchId = 'match-' + hex(randomBytes(8));
  ms[0].send('start', { matchId, tag: matchId, players: devices.map((d) => d.pub), rules: { players: 3, length: 'tonpuu' }, firstDealer: 0, draw: true });
  await until(() => ms.every((m) => m.done.length >= 1) || ms.some((m) => m.errors.length));
  for (const m of ms) assert.deepEqual(m.errors, []);
  await until(() => ms.every((m) => m.state.matches[0]?.results.size === 3));
  const final = ms[0].done[0].final;
  assert.equal(final.scores.length, 3);
  assert.equal(final.scores.reduce((a, b) => a + b, 0), 105000);
  const recs = ms.map((m) => m.state.records());
  for (const r of recs) assert.deepEqual(r, recs[0]);
  assert.equal(recs[0][0].sanma, true);
  assert.equal(recs[0][0].players.length, 3);
  // ログに北抜きと、3人分の鍵だけがある(4人目はいない)
  const kinds = relay.entries.map((e) => e.msg.kind);
  assert.ok(kinds.includes('act'));
  assert.ok(relay.entries.some((e) => e.msg.kind === 'act' && e.msg.body.type === 'kita'), '北抜きが1回もなかった');
  assert.equal(relay.entries.filter((e) => e.msg.kind === 'seatkey').length, 3);
  const rep = await verifyRoomLog(relay.entries.map((e) => JSON.parse(JSON.stringify(e))));
  assert.equal(rep.ok, true, JSON.stringify(rep.problems));
  assert.equal(rep.matches[0].results, 3);
  assert.ok(rep.rounds.every((x) => x.ok === true), JSON.stringify(rep.rounds));
});

test('部屋: ランダム戦の卓(サーバーの卓の知らせから始まる)を打ち、結果に切断の回数が入り、ログから検証できる', { timeout: 600000 }, async () => {
  const { lobbyRules } = await import('../src/online/lobby.js');
  const relay = createLocalRelay('room-' + hex(randomBytes(8)));
  const devices = await Promise.all([0, 1, 2].map(() => createDevice()));
  const matchId = 'match-' + hex(randomBytes(8));
  // 待合室が書く卓の知らせ(署名なし・ログの最初)
  relay.notice({ matchId, lobby: 'p3', rules: lobbyRules('p3'), draw: true, players: devices.map((d, i) => ({ pub: d.pub, name: `R${i}`, icon: i })) }, 'table');
  const ms = devices.map((d) => member(relay, d));
  await until(() => ms.every((m) => m.done.length >= 1) || ms.some((m) => m.errors.length));
  for (const m of ms) assert.deepEqual(m.errors, []);
  await until(() => ms.every((m) => m.state.matches[0]?.results.size === 3));
  // 名前は卓の知らせのもの。部屋を作った人はいない(開始の通信は誰も送れない)
  assert.equal(ms[1].state.joins.get(devices[2].pub).name, 'R2');
  assert.equal(ms[0].state.host, null);
  const body = [...ms[0].state.matches[0].results.values()][0];
  assert.deepEqual(body.drops, [0, 0, 0]);
  assert.equal(ms[0].state.records()[0].sanma, true);
  // 卓の参加者でない人の入室・開始は受け付けない
  const outsider = await createDevice();
  assert.equal(ms[0].state.apply({ seq: 999, by: outsider.pub, msg: { kind: 'join', body: { name: 'X' } } }), null);
  assert.equal(ms[0].state.apply({ seq: 999, by: devices[0].pub, msg: { kind: 'start', body: { matchId: 'z', players: devices.map((d) => d.pub), rules: { players: 3 }, firstDealer: 0 } } }), null);
  const rep = await verifyRoomLog(relay.entries.map((e) => JSON.parse(JSON.stringify(e))));
  assert.equal(rep.ok, true, JSON.stringify(rep.problems));
  assert.equal(rep.matches[0].results, 3);
  assert.match(rep.seats.join(' '), /R0|R1|R2/);
});
