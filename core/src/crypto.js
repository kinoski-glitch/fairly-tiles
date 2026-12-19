// Mental-poker core over ristretto255 (prime-order group, RFC 9496).
//
// Ciphertext (a, b) = (r·G, M + r·Y) is ElGamal under the joint key Y = Σ Y_j.
// Every player re-encrypts and permutes the whole wall in turn, and proves it
// with a Terelius–Wikström proof of shuffle (Haenni et al., "Pseudo-Code
// Algorithms for Verifiable Re-Encryption Mix-Nets", FC 2017), written here in
// additive notation. Decryption shares carry Chaum–Pedersen proofs.
import { ristretto255, ristretto255_hasher } from '@noble/curves/ed25519.js';
import { pippenger, mulAddUnsafe } from '@noble/curves/abstract/curve.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';

import { randomBytes, randomInt, randomPermutation } from './random.js';
export { randomBytes, randomInt, randomPermutation };
export const Point = ristretto255.Point;
export const G = Point.BASE;
export const ZERO = Point.ZERO;
export const q = Point.Fn.ORDER;
const te = new TextEncoder();

export const mod = (a) => { const r = a % q; return r < 0n ? r + q : r; };
function leToBig(b) { let x = 0n; for (let i = b.length - 1; i >= 0; i--) x = (x << 8n) | BigInt(b[i]); return x; }
export function scalarToBytes(s) {
  const out = new Uint8Array(32); let x = mod(s);
  for (let i = 0; i < 32; i++) { out[i] = Number(x & 0xffn); x >>= 8n; }
  return out;
}
export function scalarFromBytes(b) { const x = leToBig(b); if (b.length !== 32 || x >= q) throw new Error('bad scalar'); return x; }
export const hex = (b) => Array.from(b, (v) => v.toString(16).padStart(2, '0')).join('');
export function concat(parts) {
  let n = 0; for (const p of parts) n += p.length;
  const out = new Uint8Array(n); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// ---- randomness: the OS CSPRNG only ----------------------------------------
// 512 random bits reduced mod q: the bias is below 2^-250
export function randomScalar() { for (;;) { const s = mod(leToBig(randomBytes(64))); if (s !== 0n) return s; } }

// ---- scalar multiplication --------------------------------------------------
// Long-lived secrets (the per-hand key) go through noble's constant-time path.
// One-time random masks inside proofs use the fast variable-time multi-scalar
// multiplication: each mask is used once, so timing reveals nothing reusable.
let CONSTANT_TIME = true;
export function setConstantTime(v) { CONSTANT_TIME = !!v; }
export function mul(P, s) { s = mod(s); if (s === 0n) return ZERO; return CONSTANT_TIME ? P.multiply(s) : P.multiplyUnsafe(s); }
export function mulPub(P, s) { return P.multiplyUnsafe(mod(s)); }
export function msmPub(points, scalars) { return points.length ? pippenger(Point, points, scalars.map(mod)) : ZERO; }
export function lin2(P1, s1, P2, s2) { return mulAddUnsafe(Point, [P1, P2], [mod(s1), mod(s2)]); }
// fixed bases with large precomputed tables (built once per app start)
let FB = null;
export function fixedBases() {
  if (!FB) {
    const h0 = ristretto255_hasher.hashToCurve(te.encode('gen 0'), { DST: 'MJV1-generators' });
    FB = { G: Point.fromBytes(G.toBytes()).precompute(8, false), h0: Point.fromBytes(h0.toBytes()).precompute(8, false) };
  }
  return FB;
}
export const gmul = (s) => mul(fixedBases().G, s);
const hmul = (s) => mul(fixedBases().h0, s);
// 32-byte canonical encodings are cached: the same points are hashed and sent many times
const ENC = new WeakMap();
export function encode(P) { let b = ENC.get(P); if (!b) { b = P.toBytes(); ENC.set(P, b); } return b; }

// ---- Fiat–Shamir transcript ---------------------------------------------------
export class Transcript {
  constructor(label) { this.parts = []; this.str(label); }
  add(bytes) {
    const len = new Uint8Array(4); new DataView(len.buffer).setUint32(0, bytes.length);
    this.parts.push(len, bytes); return this;
  }
  str(s) { return this.add(te.encode(String(s))); }
  pt(P) { return this.add(encode(P)); }
  pts(list) { for (const P of list) this.pt(P); return this; }
  cts(list) { for (const c of list) this.pt(c.a).pt(c.b); return this; }
  sc(s) { return this.add(scalarToBytes(s)); }
  scalar(tag) { return mod(leToBig(sha512(concat([...this.parts, te.encode('|' + tag)])))); }
  scalars(tag, n) {
    const seed = sha512(concat([...this.parts, te.encode('|' + tag)])), out = [];
    for (let i = 0; i < n; i++) {
      const ib = new Uint8Array(4); new DataView(ib.buffer).setUint32(0, i);
      out.push(mod(leToBig(sha512(concat([seed, ib])))));
    }
    return out;
  }
}

// ---- fixed points -----------------------------------------------------------
const h2c = (label, dst) => ristretto255_hasher.hashToCurve(te.encode(label), { DST: dst });
// Tiles: 34 kinds × 4 copies = 136 fixed points. Only these 136 are valid plaintexts.
export const TILE_COUNT = 144; // 136枚 + 花牌8枚(136〜143)。花牌なしの山は 0〜135 だけを使う
export const TILE_POINTS = Array.from({ length: TILE_COUNT }, (_, i) => h2c('tile ' + i, 'MJV1-tiles'));
const TILE_INDEX = new Map(TILE_POINTS.map((P, i) => [hex(P.toBytes()), i]));
export function tileOf(M) { const i = TILE_INDEX.get(hex(encode(M))); return i === undefined ? -1 : i; }
// independent generators for the shuffle proof (nobody knows their discrete logs)
const GENS = [];
export function generators(n) {
  while (GENS.length < n + 1) GENS.push(h2c('gen ' + GENS.length, 'MJV1-generators'));
  return { h0: GENS[0], H: GENS.slice(1, n + 1) };
}
// human-readable tile name: 0-8 m, 9-17 p, 18-26 s, 27-33 東南西北白發中; copy 0 of each five is red
const HONORS = ['東', '南', '西', '北', '白', '發', '中'];
export function tileName(i) {
  if (i >= 136) return '春夏秋冬梅蘭菊竹'[i - 136];
  const k = Math.floor(i / 4), copy = i % 4;
  if (k >= 27) return HONORS[k - 27];
  const num = (k % 9) + 1, suit = 'mps'[Math.floor(k / 9)];
  return (num === 5 && copy === 0 ? '0' : String(num)) + suit;
}

// ---- keys ---------------------------------------------------------------------
// Each player proves knowledge of the secret behind their public key (Schnorr).
// Without this, the last player could pick Y_4 = Z − (Y_1+Y_2+Y_3) and control the joint key.
export function keygen(ctx) {
  const x = randomScalar(), Y = gmul(x), w = randomScalar(), T = gmul(w);
  const e = new Transcript('MJV1-keypok').str(ctx).pt(Y).pt(T).scalar('e');
  return { x, Y, pok: { e, z: mod(w + e * x) } };
}
export function verifyKey(ctx, Y, pok) {
  const T = lin2(G, pok.z, Y, -pok.e);
  return new Transcript('MJV1-keypok').str(ctx).pt(Y).pt(T).scalar('e') === pok.e;
}
export function jointKey(Ys) { let Y = ZERO; for (const y of Ys) Y = Y.add(y); return Y.precompute(8, false); }

// ---- ElGamal --------------------------------------------------------------------
export const initialDeck = (tiles) => tiles.map((i) => ({ a: ZERO, b: TILE_POINTS[i] }));
export const reEnc = (c, s, Y) => ({ a: c.a.add(gmul(s)), b: c.b.add(mul(Y, s)) });

// out[i] = ReEnc(in[psi[i]], r[i])
export function shuffle(deck, Y) {
  const psi = randomPermutation(deck.length), r = [], out = [];
  for (let i = 0; i < deck.length; i++) { const s = randomScalar(); r.push(s); out.push(reEnc(deck[psi[i]], s, Y)); }
  return { out, psi, r };
}

// ---- proof of shuffle (Terelius–Wikström) ---------------------------------------
// The first messages t are sent with the proof, so the verifier can check all
// equations at once with one random linear combination (one big multi-scalar
// multiplication) instead of ~N separate ones.
function shuffleStatement(ctx, e, e2, c, Y) { return new Transcript('MJV1-shuffle').str(ctx).pt(Y).cts(e).cts(e2).pts(c); }

export function proveShuffle(ctx, e, e2, psi, r, Y) {
  const N = e.length, { H } = generators(N);
  // commitment to the permutation: c[psi[i]] = rc·G + H_i
  const rc = new Array(N), c = new Array(N);
  for (let i = 0; i < N; i++) { const j = psi[i]; rc[j] = randomScalar(); c[j] = gmul(rc[j]).add(H[i]); }
  const st = shuffleStatement(ctx, e, e2, c, Y);
  const u = st.scalars('u', N), up = psi.map((j) => u[j]);
  // commitment chain ĉ_i = rh_i·G + u'_i·ĉ_{i-1} (ĉ_{-1} = h0), kept as ĉ_i = R_i·G + U_i·h0
  // so that every multiplication is by a fixed base
  const rh = new Array(N), ch = new Array(N), R = new Array(N), U = new Array(N);
  for (let i = 0; i < N; i++) {
    const Rp = i ? R[i - 1] : 0n, Up = i ? U[i - 1] : 1n;
    rh[i] = randomScalar(); R[i] = mod(rh[i] + up[i] * Rp); U[i] = mod(up[i] * Up);
    ch[i] = gmul(R[i]).add(hmul(U[i]));
  }
  const w1 = randomScalar(), w2 = randomScalar(), w3 = randomScalar(), w4 = randomScalar();
  const wh = [], wp = [];
  for (let i = 0; i < N; i++) { wh.push(randomScalar()); wp.push(randomScalar()); }
  const t1 = gmul(w1), t2 = gmul(w2);
  const t3 = gmul(w3).add(msmPub(H, wp));
  const t4a = msmPub(e2.map((x) => x.a), wp).subtract(gmul(w4));
  const t4b = msmPub(e2.map((x) => x.b), wp).subtract(mul(Y, w4));
  const th = new Array(N);
  for (let i = 0; i < N; i++) {
    const Rp = i ? R[i - 1] : 0n, Up = i ? U[i - 1] : 1n;
    th[i] = gmul(wh[i] + wp[i] * Rp).add(hmul(wp[i] * Up));
  }
  const chal = st.pts(ch).pt(t1).pt(t2).pt(t3).pt(t4a).pt(t4b).pts(th).scalar('c');
  let rbar = 0n, rtil = 0n, rpr = 0n, rhat = 0n, v = 1n;
  for (let j = 0; j < N; j++) { rbar = mod(rbar + rc[j]); rtil = mod(rtil + rc[j] * u[j]); }
  for (let i = 0; i < N; i++) rpr = mod(rpr + r[i] * up[i]);
  for (let i = N - 1; i >= 0; i--) { rhat = mod(rhat + rh[i] * v); v = mod(v * up[i]); }
  return {
    c, ch, t: [t1, t2, t3, t4a, t4b], th,
    s1: mod(w1 - chal * rbar), s2: mod(w2 - chal * rhat), s3: mod(w3 - chal * rtil), s4: mod(w4 - chal * rpr),
    sh: wh.map((w, i) => mod(w - chal * rh[i])), sp: wp.map((w, i) => mod(w - chal * up[i])),
  };
}

const rho = () => { for (;;) { const b = randomBytes(16); let x = 0n; for (const v of b) x = (x << 8n) | BigInt(v); if (x) return x; } };

export function verifyShuffle(ctx, e, e2, Y, pf) {
  const N = e.length, { h0, H } = generators(N);
  if (e2.length !== N || pf.c.length !== N || pf.ch.length !== N || pf.th.length !== N ||
      pf.sh.length !== N || pf.sp.length !== N || pf.t.length !== 5) return false;
  const st = shuffleStatement(ctx, e, e2, pf.c, Y);
  const u = st.scalars('u', N);
  const [t1, t2, t3, t4a, t4b] = pf.t;
  const c = st.pts(pf.ch).pt(t1).pt(t2).pt(t3).pt(t4a).pt(t4b).pts(pf.th).scalar('c');
  let uprod = 1n; for (const x of u) uprod = mod(uprod * x);
  // E1: t1 − c(Σc_j − ΣH_i) − s1·G            E2: t2 − c(ĉ_N − (Πu)h0) − s2·G
  // E3: t3 − cΣu_j c_j − s3·G − Σs'_i H_i      E4: t4 − cΣu_j e_j + s4·(G,Y) − Σs'_i e'_i
  // Ei: t̂_i − cĉ_i − ŝ_i G − s'_i ĉ_{i−1}       all must be zero; check Σ ρ_k E_k = 0
  const r1 = rho(), r2 = rho(), r3 = rho(), r4a = rho(), r4b = rho(), ri = pf.th.map(rho);
  const P = [], S = [];
  const push = (pt, s) => { P.push(pt); S.push(mod(s)); };
  push(t1, r1); push(t2, r2); push(t3, r3); push(t4a, r4a); push(t4b, r4b);
  let gco = -r1 * pf.s1 - r2 * pf.s2 - r3 * pf.s3 + r4a * pf.s4;
  for (let i = 0; i < N; i++) {
    push(pf.th[i], ri[i]);
    push(pf.c[i], -c * (r1 + r3 * u[i]));
    push(H[i], r1 * c - r3 * pf.sp[i]);
    push(e[i].a, -r4a * c * u[i]); push(e[i].b, -r4b * c * u[i]);
    push(e2[i].a, -r4a * pf.sp[i]); push(e2[i].b, -r4b * pf.sp[i]);
    let k = -ri[i] * c;
    if (i + 1 < N) k -= ri[i + 1] * pf.sp[i + 1]; else k -= r2 * c;
    push(pf.ch[i], k);
    gco -= ri[i] * pf.sh[i];
  }
  push(G, gco);
  push(h0, r2 * c * uprod - ri[0] * pf.sp[0]);
  push(Y, r4b * pf.s4);
  return msmPub(P, S).is0();
}

// ---- light alternative: commit now, reveal and re-check after the hand ----------
export function commitShuffle(ctx, psi, r) {
  const salt = randomBytes(32), t = new Transcript('MJV1-commit').str(ctx).add(salt);
  for (const j of psi) t.str(j);
  for (const s of r) t.sc(s);
  return { commit: sha256(concat(t.parts)), salt };
}
export function checkRevealedShuffle(ctx, e, e2, Y, psi, r, salt, commit) {
  const t = new Transcript('MJV1-commit').str(ctx).add(salt);
  for (const j of psi) t.str(j);
  for (const s of r) t.sc(s);
  if (hex(sha256(concat(t.parts))) !== hex(commit)) return false;
  if (new Set(psi).size !== e.length) return false;
  for (let i = 0; i < e.length; i++) {
    const a = e[psi[i]].a.add(mulPub(G, r[i])), b = e[psi[i]].b.add(mulPub(Y, r[i]));
    if (!a.equals(e2[i].a) || !b.equals(e2[i].b)) return false;
  }
  return true;
}

// ---- decryption shares (Chaum–Pedersen: log_G Y_j = log_A D) --------------------
export function makeShare(ctx, x, Yj, A) {
  const D = mul(A, x), w = randomScalar();
  const T1 = gmul(w), T2 = mulPub(A, w);
  const e = new Transcript('MJV1-share').str(ctx).pt(Yj).pt(A).pt(D).pt(T1).pt(T2).scalar('e');
  return { D, e, z: mod(w + e * x) };
}
export function verifyShare(ctx, Yj, A, sh) {
  const T1 = lin2(G, sh.z, Yj, -sh.e);
  const T2 = lin2(A, sh.z, sh.D, -sh.e);
  return new Transcript('MJV1-share').str(ctx).pt(Yj).pt(A).pt(sh.D).pt(T1).pt(T2).scalar('e') === sh.e;
}
// B − Σ D_j; returns the tile index, or −1 when the result is not one of the 136 tile points
export function openTile(c, Ds) { let M = c.b; for (const D of Ds) M = M.subtract(D); return tileOf(M); }

// ---- wire sizes (bytes), for estimating traffic ----------------------------------
export const SIZE = { point: 32, scalar: 32 };
export const shuffleMsgBytes = (N) => 64 * N + 32 * 5 * N + 32 * 9; // deck + (c, ĉ, t̂, ŝ, s') + t1..t4b, s1..s4
export const shareBytes = 32 * 3; // D, e, z
