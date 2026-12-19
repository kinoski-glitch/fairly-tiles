// 段階3: 暗号の山(4人分を1台で動かす)
import test from 'node:test';
import assert from 'node:assert/strict';
import { Deck, DeckError } from '../src/online/deck.js';
import * as C from '../src/crypto.js';
import { b64u, fromB64u } from '../src/online/device.js';

const json = (x) => JSON.parse(JSON.stringify(x)); // 通信を通したのと同じ形にする(1回だけ通して、全員に同じものを配る)

function makeDecks(size = 136, ctx = 'match-1/0') {
  const decks = [0, 1, 2, 3].map((seat) => new Deck({ ctx, size, seat, x: C.randomScalar() }));
  const keys = decks.map((d) => json(d.keyMsg()));
  for (const d of decks) keys.forEach((k, s) => d.addKey(s, k));
  return decks;
}
function shuffleAll(decks) {
  for (let s = 0; s < 4; s++) {
    const msg = json(decks[s].shuffleMsg());
    for (const d of decks) d.addShuffle(s, msg);
  }
}

test('暗号の山: 4人で混ぜ、配牌は持ち主だけが開け、局後に全員で検証できる', () => {
  const decks = makeDecks();
  shuffleAll(decks);
  assert.ok(decks.every((d) => d.ready));
  // 配牌: 席 s に位置 13s〜13s+12。ほかの3人が持ち分を送る
  const handPos = (s) => Array.from({ length: 13 }, (_, i) => 13 * s + i);
  for (let s = 0; s < 4; s++) for (let o = 0; o < 4; o++) if (o !== s) {
    const msg = json(decks[o].sharesMsg(handPos(s)));
    for (const d of decks) d.addShares(o, msg);
  }
  const hands = decks.map((d, s) => handPos(s).map((p) => d.open(p)));
  assert.ok(hands.every((h) => h.every((t) => t >= 0 && t < 136)));
  // 他人の配牌は開けない(持ち主の持ち分がない)
  assert.equal(decks[1].open(0), null);
  assert.deepEqual(decks[0].missing(0), [0]);
  // 打牌: 持ち主が自分の持ち分を出すと、全員が開ける
  const msg = json(decks[0].sharesMsg([0]));
  for (const d of decks) d.addShares(0, msg);
  assert.ok(decks.every((d) => d.open(0) === hands[0][0]));
  // 局後: 全員が秘密を出し、山全体を開ける
  const secrets = decks.map((d) => json(d.secretMsg()));
  for (const d of decks) secrets.forEach((x, s) => d.addSecret(s, x));
  const orders = decks.map((d) => d.openAll());
  assert.deepEqual(orders[0], orders[3]);
  assert.equal(new Set(orders[0]).size, 136);
  for (let s = 0; s < 4; s++) assert.deepEqual(handPos(s).map((p) => orders[0][p]), hands[s]);
});

test('暗号の山: ズルはその場で見つかる', () => {
  const decks = makeDecks();
  // 鍵の証明がない(ほかの人の鍵を打ち消す鍵を選ぶズル)
  const sneaky = new Deck({ ctx: 'match-1/0', size: 136, seat: 1, x: 1n });
  const k = json(sneaky.keyMsg());
  k.Y = b64u(C.encode(C.gmul(5n)));
  assert.throws(() => new Deck({ ctx: 'match-1/0', size: 136, seat: 0, x: 2n }).addKey(1, k), DeckError);
  // 別の局の鍵の使い回し
  const other = new Deck({ ctx: 'match-1/1', size: 136, seat: 2, x: 3n });
  assert.throws(() => new Deck({ ctx: 'match-1/0', size: 136, seat: 0, x: 2n }).addKey(2, json(other.keyMsg())), /証明/);

  // 混ぜた山に、好きな牌を入れる(1枚を東の牌にすり替える)
  const msg = json(decks[0].shuffleMsg());
  const raw = fromB64u(msg.deck);
  const fake = C.reEnc({ a: C.ZERO, b: C.TILE_POINTS[108] }, C.randomScalar(), decks[1].joint);
  raw.set(C.encode(fake.a), 0); raw.set(C.encode(fake.b), 32);
  assert.throws(() => decks[1].addShuffle(0, { ...msg, deck: b64u(raw) }), /証明/);
  // 順番を抜かして混ぜる
  assert.throws(() => decks[1].addShuffle(2, msg), /番/);
  for (const d of decks) d.addShuffle(0, msg);
  for (let s = 1; s < 4; s++) { const m = json(decks[s].shuffleMsg()); for (const d of decks) d.addShuffle(s, m); }

  // 偽の持ち分(別の位置の持ち分を付け替える)
  const sh = json(decks[2].sharesMsg([5]));
  assert.throws(() => decks[0].addShares(2, { ...sh, pos: [6] }), /持ち分の証明/);
  // 自分の秘密の代わりに別の数を出す
  assert.throws(() => decks[0].addSecret(3, json({ x: b64u(C.scalarToBytes(7n)) })), /合わない/);
});

test('暗号の山: 花牌入り(144枚)', () => {
  const decks = makeDecks(144, 'm/flowers');
  shuffleAll(decks);
  for (const d of decks) [0, 1, 2, 3].forEach((s) => d.addSecret(s, json(decks[s].secretMsg())));
  const order = decks[0].openAll();
  assert.equal(new Set(order).size, 144);
  assert.ok(order.includes(143));
});
