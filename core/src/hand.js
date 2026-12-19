// One hand of 4-player mental-poker mahjong, simulated on one device.
// Every player's work is timed separately, so the numbers stand for
// "what one phone has to compute" at each step.
import * as C from './crypto.js';

const now = () => performance.now();
const DEAD_WALL = 14;

export async function simulateHand({ players = 4, tiles = 136, mode = 'proof', onStep = () => {}, yieldFn = () => {} } = {}) {
  const ctx = 'game:demo/hand:1';
  const T = {}; const add = (k, ms) => { (T[k] ||= []).push(ms); };
  const bytes = { up: 0, down: 0 }; // per player, averaged later
  const send = (n, toOthers = players - 1) => { bytes.up += n; bytes.down += n * toOthers; };

  // 1. keys
  onStep('鍵を作成');
  const keys = [];
  for (let p = 0; p < players; p++) { const t0 = now(); keys.push(C.keygen(ctx + '/p' + p)); add('keygen', now() - t0); send(96); }
  for (let p = 0; p < players; p++) for (let o = 0; o < players; o++) if (o !== p) {
    const t0 = now(); if (!C.verifyKey(ctx + '/p' + o, keys[o].Y, keys[o].pok)) throw new Error('key proof failed'); add('keyverify', now() - t0);
  }
  const Y = C.jointKey(keys.map((k) => k.Y));
  await yieldFn();

  // 2. shuffles, one player after another
  let deck = C.initialDeck(Array.from({ length: tiles }, (_, i) => i));
  const history = [deck];
  const reveals = [];
  for (let p = 0; p < players; p++) {
    onStep(`${p + 1}人目がシャッフル`);
    const t0 = now();
    const { out, psi, r } = C.shuffle(deck, Y);
    add('reencrypt', now() - t0);
    if (mode === 'proof') {
      const t1 = now();
      const pf = C.proveShuffle(ctx + '/shuffle' + p, deck, out, psi, r, Y);
      add('prove', now() - t1);
      send(C.shuffleMsgBytes(tiles));
      await yieldFn();
      onStep(`${p + 1}人目の証明を検証`);
      // the other players verify (timed once, it is the same work for each of them)
      const t2 = now();
      if (!C.verifyShuffle(ctx + '/shuffle' + p, deck, out, Y, pf)) throw new Error('shuffle proof failed');
      add('verify', now() - t2);
    } else {
      const t1 = now();
      const cm = C.commitShuffle(ctx + '/shuffle' + p, psi, r);
      add('commit', now() - t1);
      reveals.push({ psi, r, ...cm });
      send(64 * tiles + 32);
    }
    deck = out; history.push(out);
    await yieldFn();
  }

  // 3. the deal: 13 tiles each, from the front of the wall; one dora indicator from the dead wall
  onStep('配牌');
  const pos = { next: 0 };
  const hands = Array.from({ length: players }, () => []);
  const shareCtx = (i) => ctx + '/tile' + i;
  const shareFor = (i, p) => C.makeShare(shareCtx(i), keys[p].x, keys[p].Y, deck[i].a);
  const others = (p) => [...Array(players).keys()].filter((o) => o !== p);
  // each player produces shares for everyone else's 13 tiles
  const deal = Array.from({ length: players }, () => []);
  for (let round = 0; round < 13; round++) for (let p = 0; p < players; p++) deal[p].push(pos.next++);
  for (let p = 0; p < players; p++) {
    const t0 = now(); let n = 0;
    for (const o of others(p)) for (const i of deal[o]) { deal[o][`s${i}_${p}`] = shareFor(i, p); n++; }
    add('dealShares', now() - t0); send(C.shareBytes * n);
  }
  for (let p = 0; p < players; p++) {
    const t0 = now();
    for (const i of deal[p]) {
      const Ds = [];
      for (const o of others(p)) {
        const sh = deal[p][`s${i}_${o}`];
        if (!C.verifyShare(shareCtx(i), keys[o].Y, deck[i].a, sh)) throw new Error('share proof failed');
        Ds.push(sh.D);
      }
      Ds.push(C.mul(deck[i].a, keys[p].x));
      const tile = C.openTile(deck[i], Ds);
      if (tile < 0) throw new Error('invalid tile');
      hands[p].push(tile);
    }
    add('dealOpen', now() - t0);
  }
  // dora indicator: everyone publishes a share
  const doraPos = tiles - 5;
  {
    const sh = []; let t0 = now();
    for (let p = 0; p < players; p++) { sh.push(shareFor(doraPos, p)); send(C.shareBytes); }
    add('doraShare', (now() - t0) / players);
    t0 = now();
    for (let p = 0; p < players; p++) if (!C.verifyShare(shareCtx(doraPos), keys[p].Y, deck[doraPos].a, sh[p])) throw new Error('dora share');
    if (C.openTile(deck[doraPos], sh.map((s) => s.D)) < 0) throw new Error('dora invalid');
    add('doraOpen', now() - t0);
  }
  await yieldFn();

  // 4. draws until the live wall is empty; every draw is discarded and revealed
  onStep('ツモと捨て牌');
  const live = tiles - DEAD_WALL;
  let turn = 0, draws = 0;
  while (pos.next < live) {
    const i = pos.next++;
    // the other players' shares (in the real game these ride on their "pass" message)
    const shs = [];
    let t0 = now();
    for (const o of others(turn)) { shs.push([o, shareFor(i, o)]); }
    add('drawShare', (now() - t0) / (players - 1)); send(C.shareBytes * (players - 1));
    t0 = now();
    const Ds = shs.map(([o, sh]) => { if (!C.verifyShare(shareCtx(i), keys[o].Y, deck[i].a, sh)) throw new Error('draw share'); return sh.D; });
    const own = C.makeShare(shareCtx(i), keys[turn].x, keys[turn].Y, deck[i].a);
    const tile = C.openTile(deck[i], [...Ds, own.D]);
    if (tile < 0) throw new Error('invalid draw');
    add('drawOpen', now() - t0);
    // discard: the drawer's own share (already made above) is published; others verify and open
    send(C.shareBytes);
    t0 = now();
    if (!C.verifyShare(shareCtx(i), keys[turn].Y, deck[i].a, own)) throw new Error('reveal share');
    if (C.openTile(deck[i], [...Ds, own.D]) !== tile) throw new Error('reveal mismatch');
    add('revealOpen', now() - t0);
    draws++; turn = (turn + 1) % players;
    if (draws % 10 === 0) await yieldFn();
  }

  // 5. after the hand: keys are revealed, everyone opens the whole wall
  onStep('局後の検証');
  const t0 = now();
  let xs = 0n;
  for (let p = 0; p < players; p++) { if (!C.mulPub(C.G, keys[p].x).equals(keys[p].Y)) throw new Error('key reveal'); xs += keys[p].x; send(32); }
  if (mode === 'commit') {
    for (let p = 0; p < players; p++) {
      const rv = reveals[p];
      send(4 * tiles + 32 * tiles + 32);
      if (!C.checkRevealedShuffle(ctx + '/shuffle' + p, history[p], history[p + 1], Y, rv.psi, rv.r, rv.salt, rv.commit)) throw new Error('commit check');
    }
  }
  const wall = deck.map((c) => C.tileOf(c.b.subtract(C.mulPub(c.a, xs))));
  if (new Set(wall).size !== tiles || wall.includes(-1)) throw new Error('wall is not a permutation of the tiles');
  add('postHand', now() - t0);

  const sum = (k) => (T[k] || []).reduce((a, b) => a + b, 0);
  const avg = (k) => (T[k] && T[k].length ? sum(k) / T[k].length : 0);
  return {
    mode, players, tiles, draws, wall, hands,
    t: {
      keygen: avg('keygen'), keyverify: avg('keyverify'),
      reencrypt: avg('reencrypt'), prove: avg('prove'), verify: avg('verify'), commit: avg('commit'),
      dealShares: avg('dealShares'), dealOpen: avg('dealOpen'),
      drawShare: avg('drawShare'), drawOpen: avg('drawOpen'), revealOpen: avg('revealOpen'),
      postHand: sum('postHand'),
    },
    bytesPerPlayer: { up: bytes.up / players, down: bytes.down / players },
  };
}
