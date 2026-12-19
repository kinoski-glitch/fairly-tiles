import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../src/crypto.js';
import { simulateHand } from '../src/hand.js';

const ctx = 'test';
function setup(players = 4, n = 136) {
  const keys = Array.from({ length: players }, (_, p) => C.keygen(ctx + p));
  const Y = C.jointKey(keys.map((k) => k.Y));
  const deck = C.initialDeck(Array.from({ length: n }, (_, i) => i));
  return { keys, Y, deck };
}
const openAll = (deck, keys) => {
  const x = keys.reduce((s, k) => s + k.x, 0n);
  return deck.map((c) => C.tileOf(c.b.subtract(C.mulPub(c.a, x))));
};

test('136 distinct tile points, names cover all kinds', () => {
  assert.equal(new Set(C.TILE_POINTS.map((P) => C.hex(P.toBytes()))).size, 144); // 136 + 花牌8
  assert.equal(C.tileName(136), '春'); assert.equal(C.tileName(143), '竹');
  assert.equal(C.tileName(16), '0m'); assert.equal(C.tileName(17), '5m'); assert.equal(C.tileName(135), '中');
});

test('key proof of knowledge: honest accepted, rogue key rejected', () => {
  const k = C.keygen('c');
  assert.ok(C.verifyKey('c', k.Y, k.pok));
  assert.ok(!C.verifyKey('other-context', k.Y, k.pok));
  const rogue = C.mul(C.G, 12345n).subtract(k.Y); // Y_rogue = Z − Y_honest, secret unknown
  assert.ok(!C.verifyKey('c', rogue, k.pok));
});

test('honest shuffle proof verifies and the wall is a permutation', () => {
  const { keys, Y, deck } = setup();
  const { out, psi, r } = C.shuffle(deck, Y);
  const pf = C.proveShuffle(ctx, deck, out, psi, r, Y);
  assert.ok(C.verifyShuffle(ctx, deck, out, Y, pf));
  const wall = openAll(out, keys);
  assert.deepEqual(wall, psi); // out[i] holds tile psi[i]
});

test('shuffle proof rejects a copied ciphertext (the "peek at someone else\'s tile" attack)', () => {
  const { Y, deck: d0 } = setup();
  const prev = C.shuffle(d0, Y).out; // an earlier player's output
  const { out, psi, r } = C.shuffle(prev, Y);
  const pf = C.proveShuffle(ctx, prev, out, psi, r, Y);
  const bad = out.slice(); bad[5] = C.reEnc(out[9], C.randomScalar(), Y); // position 5 becomes a copy of 9
  assert.ok(!C.verifyShuffle(ctx, prev, bad, Y, pf));
  // even a fresh proof over the tampered deck cannot be made: the prover has no permutation for it
  const pf2 = C.proveShuffle(ctx, prev, bad, psi, r, Y);
  assert.ok(!C.verifyShuffle(ctx, prev, bad, Y, pf2));
});

test('shuffle proof rejects an injected chosen tile', () => {
  const { Y, deck: d0 } = setup();
  const prev = C.shuffle(d0, Y).out;
  const { out, psi, r } = C.shuffle(prev, Y);
  const bad = out.slice(); bad[0] = C.reEnc({ a: C.ZERO, b: C.TILE_POINTS[16] }, C.randomScalar(), Y); // red 5m
  const pf = C.proveShuffle(ctx, prev, bad, psi, r, Y);
  assert.ok(!C.verifyShuffle(ctx, prev, bad, Y, pf));
});

test('shuffle proof is bound to its context, inputs and every response', () => {
  const { Y, deck } = setup(4, 20);
  const { out, psi, r } = C.shuffle(deck, Y);
  const pf = C.proveShuffle(ctx, deck, out, psi, r, Y);
  assert.ok(C.verifyShuffle(ctx, deck, out, Y, pf));
  assert.ok(!C.verifyShuffle('other hand', deck, out, Y, pf));
  for (const k of ['s1', 's2', 's3', 's4']) assert.ok(!C.verifyShuffle(ctx, deck, out, Y, { ...pf, [k]: C.mod(pf[k] + 1n) }), k);
  for (const k of ['sh', 'sp']) { const v = pf[k].slice(); v[3] = C.mod(v[3] + 1n); assert.ok(!C.verifyShuffle(ctx, deck, out, Y, { ...pf, [k]: v }), k); }
  for (const k of ['c', 'ch', 'th', 't']) { const v = pf[k].slice(); v[2] = v[2].add(C.G); assert.ok(!C.verifyShuffle(ctx, deck, out, Y, { ...pf, [k]: v }), k); }
});

test('decryption share proof: honest accepted, wrong share rejected and blamed', () => {
  const { keys, Y, deck } = setup(4, 8);
  const out = C.shuffle(deck, Y).out;
  const A = out[0].a;
  const shares = keys.map((k) => C.makeShare('t', k.x, k.Y, A));
  shares.forEach((s, p) => assert.ok(C.verifyShare('t', keys[p].Y, A, s)));
  assert.ok(C.openTile(out[0], shares.map((s) => s.D)) >= 0);
  // player 2 sends a share made with a wrong key
  const fake = C.makeShare('t', C.randomScalar(), keys[2].Y, A);
  assert.ok(!C.verifyShare('t', keys[2].Y, A, fake));
  // and without the proof check, the result would simply not be a tile
  assert.equal(C.openTile(out[0], [shares[0].D, shares[1].D, fake.D, shares[3].D]), -1);
});

test('three of four keys reveal nothing: the result is not a tile', () => {
  const { keys, Y, deck } = setup(4, 136);
  const out = C.shuffle(deck, Y).out;
  let hits = 0;
  for (const c of out) if (C.openTile(c, keys.slice(0, 3).map((k) => C.mul(c.a, k.x))) >= 0) hits++;
  assert.equal(hits, 0);
});

test('commit mode: honest reveal passes, a tampered deck is caught after the hand', () => {
  const { Y, deck } = setup(4, 30);
  const { out, psi, r } = C.shuffle(deck, Y);
  const cm = C.commitShuffle(ctx, psi, r);
  assert.ok(C.checkRevealedShuffle(ctx, deck, out, Y, psi, r, cm.salt, cm.commit));
  const bad = out.slice(); bad[1] = out[2];
  assert.ok(!C.checkRevealedShuffle(ctx, deck, bad, Y, psi, r, cm.salt, cm.commit));
  const psi2 = psi.slice(); [psi2[0], psi2[1]] = [psi2[1], psi2[0]];
  assert.ok(!C.checkRevealedShuffle(ctx, deck, out, Y, psi2, r, cm.salt, cm.commit));
});

test('Fisher–Yates with rejection sampling is uniform (chi-square, 20,000 shuffles)', () => {
  const n = 8, trials = 20000, counts = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let t = 0; t < trials; t++) C.randomPermutation(n).forEach((v, pos) => counts[v][pos]++);
  const exp = trials / n; let chi = 0;
  for (const row of counts) for (const o of row) chi += (o - exp) ** 2 / exp;
  // 64 cells, 49 degrees of freedom; 99.9% critical value ≈ 85.4
  assert.ok(chi < 85.4, 'chi2=' + chi.toFixed(1));
});

test('a full 4-player hand runs end to end (proof mode)', async () => {
  const res = await simulateHand({ mode: 'proof' });
  assert.equal(res.draws, 136 - 14 - 52);
  assert.equal(new Set(res.wall).size, 136);
  assert.deepEqual(res.hands.map((h) => h.length), [13, 13, 13, 13]);
});

test('a full 3-player hand runs end to end (commit mode, 108 tiles)', async () => {
  const res = await simulateHand({ mode: 'commit', players: 3, tiles: 108 });
  assert.equal(new Set(res.wall).size, 108);
});
