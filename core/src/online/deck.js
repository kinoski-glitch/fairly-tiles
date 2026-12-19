// 暗号の山(1局分・1人分)。設計書「1局の通信の流れ」の 1〜3、5〜9 の暗号の部分を受け持つ。
//
// 各端末が自分の分を1つ持つ。届いた通信(鍵・混ぜた山・持ち分・局後の秘密)を確かめて取り込み、
// 自分が送る通信の中身を作る。山の位置の使い方は段階2の牌山(wall.js)と同じ:
// 先頭から配牌とツモ、最後の14枚が王牌。
//
// 位置 i の牌を開けるには、鍵を持つ全員の持ち分(錠を外す鍵のかけら)が要る。
// 持ち分には正しく作った証明が付いていて、受け取った側がその場で確かめる。
import * as C from '../crypto.js';
import { b64u, fromB64u } from './device.js';

// ---- 送る形(点・数は 32 バイトずつつないで base64url) ----
const encPts = (list) => b64u(C.concat(list.map((P) => C.encode(P))));
function decPts(s, n) {
  const b = fromB64u(s);
  if (b.length !== 32 * n) throw new Error('点の数が合わない');
  return Array.from({ length: n }, (_, i) => C.Point.fromBytes(b.slice(32 * i, 32 * i + 32)));
}
const encScs = (list) => b64u(C.concat(list.map(C.scalarToBytes)));
function decScs(s, n) {
  const b = fromB64u(s);
  if (b.length !== 32 * n) throw new Error('数の個数が合わない');
  return Array.from({ length: n }, (_, i) => C.scalarFromBytes(b.slice(32 * i, 32 * i + 32)));
}
const encDeck = (deck) => encPts(deck.flatMap((c) => [c.a, c.b]));
function decDeck(s, n) { const p = decPts(s, 2 * n); return Array.from({ length: n }, (_, i) => ({ a: p[2 * i], b: p[2 * i + 1] })); }

// ---- 同じ端末の中での使い回し ----
// 部屋を作った人の端末では、自分と CPU の山(最大4つ)が同じ通信を受け取る。同じ中身(同じオブジェクト)を
// 同じ入力に対して確かめるのは1回で済ませる。入力(混ぜる前の山・鍵)が違えば確かめ直すので、確かめる強さは変わらない
const ids = new WeakMap(); let nextId = 1;
const idOf = (o) => { let i = ids.get(o); if (!i) ids.set(o, (i = nextId++)); return i; };
const memo = new WeakMap(); // 通信の中身 → Map(入力の印 → 結果)
function remember(body, key, fn) {
  let m = memo.get(body);
  if (!m) memo.set(body, (m = new Map()));
  if (!m.has(key)) m.set(key, fn());
  return m.get(key);
}
const INITIAL = new Map(); // 枚数 → 混ぜる前の山(全員で同じオブジェクトを使う)
const initialDeckOf = (tiles) => { const k = tiles.join(','); if (!INITIAL.has(k)) INITIAL.set(k, C.initialDeck(tiles)); return INITIAL.get(k); };

export class DeckError extends Error {
  constructor(message, seat) { super(message); this.seat = seat; }
}

export class Deck {
  /**
   * ctx: この局を表す文字(対局の番号と局の通し番号)。証明はこの文字に結び付くので、別の局へは使い回せない
   * size: 山の枚数(136・140・144)。members: 鍵を持つ席(ふつうは4人全員)。seat: 自分の席。x: 自分の局の鍵の秘密
   */
  // tiles: 混ぜる牌の番号の並び(場決めの風牌4枚など)。省略すると 0〜size-1(牌山)
  constructor({ ctx, size, tiles, members = [0, 1, 2, 3], seat, x }) {
    if (tiles) size = tiles.length;
    else if (![136, 140, 144].includes(size)) throw new Error('山は136・140・144枚');
    this.tiles = tiles ? tiles.slice() : Array.from({ length: size }, (_, i) => i);
    this.tileSet = new Set(this.tiles);
    Object.assign(this, { ctx, size, members: members.slice(), seat, x });
    this.Y = new Map(); // 席 → 局の鍵の公開部分
    this.deck = initialDeckOf(this.tiles);
    this.shuffled = []; // 混ぜ終えた席(順番どおり)
    this.shares = new Map(); // 位置 → Map(席 → D)
    this.known = new Map(); // 位置 → 牌(自分が開けた牌と、公開された牌)
    this.secrets = new Map(); // 局後に公開された秘密
  }

  // ---- 1. 鍵 ----
  keyMsg() {
    const Y = C.gmul(this.x), w = C.randomScalar(), T = C.gmul(w);
    const e = new C.Transcript('MJV1-keypok').str(this.keyCtx(this.seat)).pt(Y).pt(T).scalar('e');
    return { Y: encPts([Y]), e: encScs([e]), z: encScs([C.mod(w + e * this.x)]) };
  }
  keyCtx(seat) { return `${this.ctx}/key/${seat}`; }
  addKey(seat, body) {
    if (!this.members.includes(seat) || this.Y.has(seat)) throw new DeckError('鍵を送れない席', seat);
    const [Y] = decPts(body.Y, 1), [e] = decScs(body.e, 1), [z] = decScs(body.z, 1);
    if (Y.is0() || !C.verifyKey(this.keyCtx(seat), Y, { e, z })) throw new DeckError('鍵の証明が正しくない', seat);
    this.Y.set(seat, Y);
    if (this.Y.size === this.members.length) this.joint = C.jointKey(this.members.map((s) => this.Y.get(s)));
  }
  get keysReady() { return this.Y.size === this.members.length; }

  // ---- 2. 山を混ぜる(席の順に1人ずつ) ----
  get nextShuffler() { return this.shuffled.length < this.members.length ? this.members[this.shuffled.length] : null; }
  shuffleCtx(seat) { return `${this.ctx}/shuffle/${seat}`; }
  shuffleMsg() {
    if (this.nextShuffler !== this.seat || !this.joint) throw new Error('今は自分が混ぜる番ではない');
    const { out, psi, r } = C.shuffle(this.deck, this.joint);
    const pf = C.proveShuffle(this.shuffleCtx(this.seat), this.deck, out, psi, r, this.joint);
    return {
      deck: encDeck(out),
      c: encPts(pf.c), ch: encPts(pf.ch), t: encPts(pf.t), th: encPts(pf.th),
      s: encScs([pf.s1, pf.s2, pf.s3, pf.s4]), sh: encScs(pf.sh), sp: encScs(pf.sp),
    };
  }
  // 自分の混ぜた山は確かめ直さない(trustSelf)。ほかの人の山は証明を確かめる
  addShuffle(seat, body, { trustSelf = true } = {}) {
    if (seat !== this.nextShuffler || !this.joint) throw new DeckError('混ぜる番ではない席', seat);
    const N = this.size;
    const dec = remember(body, 'decode/' + N, () => {
      try {
        const [s1, s2, s3, s4] = decScs(body.s, 4);
        return { out: decDeck(body.deck, N), pf: { c: decPts(body.c, N), ch: decPts(body.ch, N), t: decPts(body.t, 5), th: decPts(body.th, N), s1, s2, s3, s4, sh: decScs(body.sh, N), sp: decScs(body.sp, N) } };
      } catch { return null; }
    });
    if (!dec) throw new DeckError('混ぜた山の形が正しくない', seat);
    const ctx = this.shuffleCtx(seat);
    const ok = (trustSelf && seat === this.seat)
      || remember(body, `${ctx}|${C.hex(C.encode(this.joint))}|${idOf(this.deck)}`, () => C.verifyShuffle(ctx, this.deck, dec.out, this.joint, dec.pf));
    if (!ok) throw new DeckError('混ぜ方の証明が正しくない', seat);
    this.deck = dec.out;
    this.shuffled.push(seat);
  }
  get ready() { return this.shuffled.length === this.members.length; }

  // ---- 持ち分 ----
  shareCtx(pos) { return `${this.ctx}/tile/${pos}`; }
  checkPos(pos) { if (!Number.isInteger(pos) || pos < 0 || pos >= this.size) throw new Error('山の位置が正しくない'); }
  // 自分の持ち分(位置の並び) → 送る中身
  sharesMsg(positions) {
    if (!this.ready) throw new Error('山がまだできていない');
    const D = [], e = [], z = [];
    for (const pos of positions) {
      this.checkPos(pos);
      const sh = C.makeShare(this.shareCtx(pos), this.x, this.Y.get(this.seat), this.deck[pos].a);
      D.push(sh.D); e.push(sh.e); z.push(sh.z);
      this.putShare(pos, this.seat, sh.D);
    }
    return { pos: positions.slice(), D: encPts(D), e: encScs(e), z: encScs(z) };
  }
  addShares(seat, body) {
    if (!this.members.includes(seat)) throw new DeckError('鍵を持たない席の持ち分', seat);
    const n = Array.isArray(body.pos) ? body.pos.length : -1;
    const dec = remember(body, 'decode', () => {
      try { return { D: decPts(body.D, n), e: decScs(body.e, n), z: decScs(body.z, n) }; } catch { return null; }
    });
    if (!dec) throw new DeckError('持ち分の形が正しくない', seat);
    for (const pos of body.pos) this.checkPos(pos);
    const bad = seat === this.seat ? -1 : remember(body, `${this.ctx}|${seat}|${C.hex(C.encode(this.Y.get(seat)))}|${idOf(this.deck)}`,
      () => body.pos.findIndex((pos, i) => !C.verifyShare(this.shareCtx(pos), this.Y.get(seat), this.deck[pos].a, { D: dec.D[i], e: dec.e[i], z: dec.z[i] })));
    if (bad >= 0) throw new DeckError(`持ち分の証明が正しくない(位置 ${body.pos[bad]})`, seat);
    body.pos.forEach((pos, i) => this.putShare(pos, seat, dec.D[i]));
    return body.pos;
  }
  putShare(pos, seat, D) {
    let m = this.shares.get(pos);
    if (!m) this.shares.set(pos, (m = new Map()));
    m.set(seat, D);
  }
  // 位置 pos について、まだ持ち分の来ていない席
  missing(pos) { const m = this.shares.get(pos); return this.members.filter((s) => !m?.has(s)); }

  // ---- 開ける ----
  // 全員の持ち分がそろっていれば開ける。自分の分は自分の鍵で補える(自分のツモ・配牌)
  open(pos, { own = true } = {}) {
    if (this.known.has(pos)) return this.known.get(pos);
    const m = this.shares.get(pos) ?? new Map(), Ds = [];
    for (const s of this.members) {
      if (m.has(s)) Ds.push(m.get(s));
      else if (own && s === this.seat) Ds.push(C.mul(this.deck[pos].a, this.x));
      else return null;
    }
    const tile = C.openTile(this.deck[pos], Ds);
    if (!this.tileSet.has(tile)) throw new DeckError(`位置 ${pos} が正しい牌にならない`, null);
    this.known.set(pos, tile);
    return tile;
  }

  // ---- 9. 局後: 秘密を公開して山全体を開ける ----
  secretMsg() { return { x: encScs([this.x]) }; }
  addSecret(seat, body) {
    let x;
    try { [x] = decScs(body.x, 1); } catch { throw new DeckError('秘密の形が正しくない', seat); }
    if (!C.mulPub(C.G, x).equals(this.Y.get(seat))) throw new DeckError('公開した秘密が鍵と合わない', seat);
    this.secrets.set(seat, x);
  }
  // 山全体の並び(位置 → 牌)。牌がちょうど1枚ずつそろっていること、途中で開けた牌と一致することを確かめる
  openAll() {
    if (this.secrets.size !== this.members.length) throw new Error('秘密がそろっていない');
    let xs = 0n;
    for (const s of this.members) xs += this.secrets.get(s);
    const order = this.deck.map((c) => C.tileOf(c.b.subtract(C.mulPub(c.a, xs))));
    const sorted = (a) => a.slice().sort((x, y) => x - y).join(',');
    if (sorted(order) !== sorted(this.tiles)) throw new DeckError('山が牌の並べ替えになっていない', null);
    for (const [pos, t] of this.known) if (order[pos] !== t) throw new DeckError(`位置 ${pos} が途中で開けた牌と違う`, null);
    return order;
  }
}
