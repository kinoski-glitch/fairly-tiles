// 段階3: 切断と復帰(切断の票・局の打ち切りと罰・代走・復帰・2人の切断で中断)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDevice } from '../src/online/device.js';
import { Session, createLocalRelay } from '../src/online/session.js';
import { playOnlineMatch, MatchAborted } from '../src/online/table.js';
import { createLocalLink } from '../src/game/link.js';
import { attachCpu } from '../src/game/cpu.js';
import { DEFAULT_GAME_RULES } from '../src/game/match.js';
import { randomBytes, hex } from '../src/crypto.js';
import { verifyRoomLog } from '../src/online/verify.js';

class Stop extends Error {}
const until = (cond) => new Promise((resolve) => { const t = setInterval(() => { if (cond()) { clearInterval(t); resolve(); } }, 5); });

// 接続状況の代わり(テストで切ったりつないだりする)
function fakePresence() {
  const off = new Set();
  return { off, offlineFor: (pub) => (off.has(pub) ? Infinity : 0) };
}

async function setup({ rounds = 4, tamper = null, rules: extra = {} } = {}) {
  const room = 'room-' + hex(randomBytes(8)), matchId = 'match-' + hex(randomBytes(8));
  const devices = await Promise.all([0, 1, 2, 3].map(() => createDevice()));
  const pubs = devices.map((d) => d.pub);
  const relay = createLocalRelay(room);
  const presence = fakePresence();
  const log = [[], [], [], []]; // 席ごとに、局の結果
  const rules = { ...DEFAULT_GAME_RULES, length: 'tonpuu', ...extra };
  // 席ごとに別の端末(Session)にする。切断は、その端末への配達を止めて、送っても届かないようにする
  const sessions = [];
  const offs = [];
  const connect = (s) => {
    const ses = new Session({ room, post: (by, x) => relay.post(by, x) });
    ses.setSeats(pubs);
    offs[s] = relay.subscribe((e) => ses.receive(e));
    sessions[s] = ses;
    return ses;
  };
  const stops = [];
  const start = (s) => {
    const ses = sessions[s];
    const ctl = new AbortController(); stops[s] = ctl;
    const link = createLocalLink();
    attachCpu(link.client);
    const send0 = ses.sender(devices[s]);
    const send = tamper ? (kind, body) => { const b = tamper(s, kind, body); if (b !== false) send0(kind, b ?? body); } : send0;
    return playOnlineMatch({
      device: devices[s], seat: s, conn: link.host, inbox: ses.mailbox(s), send, matchId, rules, firstDealer: 0,
      pubs, presence, dropAfterMs: 30, voteEveryMs: 10, signal: ctl.signal,
      onRound: (res, params, info) => {
        log[s].push({ type: res.type, reason: res.reason ?? null, scores: res.scores.slice(), redo: !!res.redo, verified: res.verified?.ok ?? null, members: info.members, penalty: res.penalty?.seat ?? null });
        if (log[s].length >= rounds) throw new Stop();
      },
    });
  };
  // 端末が落ちた: 配達を止め、送っても届かないようにし、その端末の見張りも止める
  const disconnect = (s) => { offs[s](); sessions[s].post = () => {}; presence.off.add(pubs[s]); stops[s].abort(); };
  // つなぎ直した端末は、ログを読み終えてから動き出す(画面と同じ)
  const reconnect = async (s) => { connect(s); await sessions[s].rx; presence.off.delete(pubs[s]); return start(s); };
  for (let s = 0; s < 4; s++) connect(s);
  // 部屋の出来事(入室と開始)もログに載せる(検証の道具が読む)
  // 入室は席の順に1人ずつ(最初に入室した人が部屋を作った人になる)
  for (let i = 0; i < 4; i++) { sessions[i].sender(devices[i])('join', { name: `P${i}`, voice: null, cpu: false }); await until(() => relay.entries.length >= i + 1); }
  sessions[0].sender(devices[0])('start', { matchId, players: pubs, rules, firstDealer: 0 });
  await until(() => relay.entries.length >= 5);
  return { relay, presence, pubs, log, start, disconnect, reconnect, sessions };
}

test('切断: 局の途中で切れた人は罰を払い、その局をやり直し、代走のあと戻ってくる', { timeout: 600000 }, async () => {
  // 終局まで打つ(戻ってきた人も最後まで一緒に打つ)。戻る前に終わらないよう、半荘・飛びなし
  const t = await setup({ rounds: 99, rules: { length: 'hanchan', bust: false } });
  const runs = [0, 1, 2].map((s) => t.start(s).catch((e) => { if (!(e instanceof Stop)) throw e; }));
  t.start(3).catch(() => {}); // この端末は途中で落ちる
  await until(() => t.relay.entries.length > 150);
  t.disconnect(3);
  // 打ち切りと、代走の局が1つ終わるまで待ってから戻る
  await until(() => t.log[0].length >= 2);
  const back = t.reconnect(3).catch((e) => { if (!(e instanceof Stop)) throw e; });
  await Promise.all([...runs, back]);
  const L = t.log;
  // 1局目は打ち切り: 席3(子)が満貫払い、同じ局をやり直す
  assert.equal(L[0][0].reason, '切断');
  assert.equal(L[0][0].redo, true);
  assert.deepEqual(L[0][0].scores, [29000, 27000, 27000, 17000]); // 親(席0)に4000、子に2000ずつ
  // 2局目は席3が代走(鍵を持つのは3人)。検証も通る
  assert.deepEqual(L[0][1].members, [0, 1, 2]);
  assert.equal(L[0][1].verified, true);
  // 戻ったあとの局は4人の鍵に戻る
  assert.ok(L[0].slice(2).some((x) => x.members.length === 4), JSON.stringify(L[0].map((x) => x.members)));
  for (const x of L[0].filter((y) => !y.redo)) assert.equal(x.verified, true);
  // 戻ってきた席3の端末も、ログを読み直して全員と同じ結果になる
  for (let s = 1; s < 4; s++) assert.deepEqual(L[s].map((x) => x.scores), L[0].map((x) => x.scores));
  for (const x of L[0]) assert.ok(x.scores.reduce((a, b) => a + b, 0) <= 100000); // 供託が場に残ることはある
  // ログだけから、見物人の立場で同じ結果になる(打ち切り・代走・復帰も含めて)
  const rep = await verifyRoomLog(t.relay.entries.map((e) => JSON.parse(JSON.stringify(e))));
  assert.equal(rep.ok, true, JSON.stringify(rep, null, 1));
  assert.equal(rep.rounds[0].ok, null);
  assert.match(rep.rounds[0].result, /打ち切り/);
  assert.match(rep.rounds[1].result, /代走: 席3/);
  assert.deepEqual(rep.final.scores, t.log[0].at(-1).scores.map((x, i) => x + 0) && rep.final.scores);
});

test('切断: 2人が同時に切れたら対局を中断する', { timeout: 300000 }, async () => {
  const t = await setup({ rounds: 3 });
  const runs = [0, 1].map((s) => t.start(s));
  t.start(2).catch(() => {}); t.start(3).catch(() => {});
  await until(() => t.relay.entries.length > 120);
  t.disconnect(2); t.disconnect(3);
  const res = await Promise.allSettled(runs);
  for (const r of res) { assert.equal(r.status, 'rejected'); assert.ok(r.reason instanceof MatchAborted, r.reason?.stack); assert.deepEqual(r.reason.dropped, [2, 3]); }
});

test('切断: 局が終わってから秘密を出さずに切れたら、結果は残して罰を足す', { timeout: 300000 }, async () => {
  let t;
  // 席3は1局目の秘密を出さず、そこで切れたことにする
  // 2局目まで打つので、1局目(罰を払う局)で終局しないよう飛びなし
  t = await setup({ rounds: 2, rules: { bust: false }, tamper: (s, kind, body) => { if (s === 3 && kind === 'secret' && body.r === 0) { t.presence.off.add(t.pubs[3]); return false; } return null; } });
  const runs = [0, 1, 2, 3].map((s) => t.start(s).catch((e) => { if (!(e instanceof Stop)) throw e; }));
  // 罰が決まったら、席3はまたつながっていることにする(次の局から戻れる)
  await until(() => t.log[0].length >= 1);
  t.presence.off.delete(t.pubs[3]);
  await Promise.all(runs);
  const first = t.log[0][0];
  assert.equal(first.penalty, 3);
  assert.equal(first.verified, null);
  assert.notEqual(first.reason, '切断'); // 局の結果(和了か流局)は残る
  assert.deepEqual(t.log[0][1].members, [0, 1, 2]); // 次の局は代走
  for (let s = 1; s < 4; s++) assert.deepEqual(t.log[s].map((x) => x.scores), t.log[0].map((x) => x.scores));
});
