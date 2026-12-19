// 各端末で動かす1局の進行役(設計書「オンライン対戦の仕組み」)。
//
// 進行の規則は段階2の Round をそのまま使い、牌の出し入れだけを OnlineIO が受け持つ。
// OnlineIO は、自分の手牌と公開された牌だけを知っている。ほかの人の手牌の牌は「山の位置」を表す印
// (HIDDEN + 位置)のまま持ち、公開された(和了・聴牌・打牌など)ところで牌に置き換える。
//
// 通信はすべてログに載る。自分の操作もいったん送り、ログに載ってから全員と同じ道筋で取り込む。
// 局が終わったら全員が局の鍵の秘密を公開し、山全体を開けて、段階2の進行役(すべての牌を知る形)を
// 審判としてログの操作をなぞり直す。結果が一致すれば「検証OK」。
import { sha256 } from '@noble/hashes/sha2.js';
import { Round, LocalIO, validTurn, validCall, fallbackDiscard, RuleViolation } from '../game/round.js';
import { LocalWall, wallTiles } from '../game/wall.js';
import { turnChoices, callChoices, scoreInput } from '../game/choices.js';
import { playMatch } from '../game/match.js';
import { kindOf, isFlower, isHonor, NORTH, playersOf } from '../rules/tiles.js';
import { toCounts, waits } from '../rules/agari.js';
import { scoreHand } from '../rules/score.js';
import { Deck } from './deck.js';
import { roundSecret, derive, canon, b64u, fromB64u } from './device.js';

export const HIDDEN = 1000; // ほかの人の手牌の印: HIDDEN + 山の位置
const te = new TextEncoder();

// 通信の決まりに反した(改造した端末など)。seat はその席
export class ProtocolError extends Error {
  constructor(seat, message) { super(`席 ${seat}: ${message}`); this.seat = seat; }
}

export { Mailbox, RoundCut } from './mailbox.js';
import { RoundCut } from './mailbox.js';


// 対局を中断した(2人以上が切断)
export class MatchAborted extends Error {
  constructor(dropped) { super('2人以上が切断したので、対局を中断した'); this.dropped = dropped; }
}

// ---- 1局分の情報の出入り口(各端末) ----
export class OnlineIO {
  /**
   * deck: この局の暗号の山(members が鍵を持つ席)。seat: この端末の席。inbox: Mailbox。send(kind, body): 通信を送る
   * proxy: 代走の席(切断して、この局は鍵を持たない席)。全員の端末が同じ規則で代わりに打つ: ツモ切りだけ、鳴かない、ノーテン
   */
  constructor({ deck, seat, inbox, send, rs, device, matchId, rules, proxy = [] }) {
    Object.assign(this, { deck, seat, inbox, send, rs, device, matchId, rules });
    this.size = deck.size;
    this.n = playersOf(rules); // 人数
    this.members = deck.members;
    this.member = deck.members.includes(seat);
    this.proxy = new Set(proxy);
    this.next = 0; this.liveEnd = this.size - 14; this.replaced = 0; this.doraShown = 0;
    this.uraTiles = null;
    this.actNo = 0; // この局の手番の操作の通し番号(代走の席の操作は通信がないので数えない)
    this.qNo = 0; // この局の鳴きの問いの通し番号
    this.flowerIter = Array.from({ length: this.n }, () => 0);
    this.drawnPos = null; // 直前にツモった位置
    // 審判に渡す記録: 席ごとに、段階2の進行役が問う順の答え(牌の番号の形)
    this.record = Array.from({ length: this.n }, () => []);
  }
  attach(round) { this.r = round; }

  // ---- この局の通信を待つ(局が打ち切られたら RoundCut で止まる) ----
  take(seat, kind, pred = () => true) { return this.inbox.take(seat, kind, (b) => b.r === this.rs && pred(b), this.rs); }
  peek(seat, kind, pred = () => true) { return this.inbox.peek(seat, kind, (b) => b.r === this.rs && pred(b), this.rs); }
  find(seat, kind, pred = () => true) { return this.inbox.find(seat, kind, (b) => b.r === this.rs && pred(b), this.rs); }
  // 画面(または CPU)に問う。局が打ち切られたら、答えを待たずに止まる
  ask(seat, req, validate, fallback) {
    const cut = this.inbox.whenCut(this.rs);
    cut.catch(() => {});
    return Promise.race([this.r.ask(seat, req, validate, fallback), cut]);
  }
  isProxy(seat) { return this.proxy.has(seat); }

  // ---- 山の位置(段階2の牌山と同じ並び) ----
  get remaining() { return Math.max(0, this.liveEnd - this.next); }
  doraIndicators() { return Array.from({ length: this.doraShown }, (_, i) => this.deck.known.get(this.size - 10 + i)); }
  uraIndicators() { return this.uraTiles ?? []; }
  id(token) { return token >= HIDDEN ? (this.deck.known.get(token - HIDDEN) ?? token) : token; }
  knows(seat) { return seat === this.seat && !this.isProxy(seat); }
  // 手牌の要素 → 山の位置
  posOf(seat, token) {
    if (token >= HIDDEN) return token - HIDDEN;
    for (const [pos, t] of this.deck.known) if (t === token) return pos;
    throw new ProtocolError(seat, '位置の分からない牌');
  }
  handPositions(seat) { return this.r.players[seat].hand.map((t) => this.posOf(seat, t)); }
  // 席 seat の手牌から、位置 pos の要素を探す
  tokenIn(seat, pos) {
    const hand = this.r.players[seat].hand;
    const t = hand.find((x) => this.posOf(seat, x) === pos);
    if (t === undefined) throw new ProtocolError(seat, `手にない位置 ${pos}`);
    return t;
  }
  tag(t) { return { r: this.rs, tag: t }; }
  // 鍵を持つ席(from)の持ち分を集める。自分の分も、ログに載ったものを取り込む
  async collectShares(tag, from = this.members) {
    for (const s of from) this.deck.addShares(s, await this.take(s, 'shares', (b) => b.tag === tag));
  }
  // 公開の持ち分(sh)を取り込み、位置を開ける。開けられなければ決まり違反
  openWith(seat, sh, positions) {
    if (!sh || !Array.isArray(sh.pos) || positions.some((p) => !sh.pos.includes(p))) throw new ProtocolError(seat, '公開する牌の持ち分がない');
    this.deck.addShares(seat, sh);
    return positions.map((p) => {
      const t = this.deck.open(p, { own: false });
      if (t === null) throw new ProtocolError(seat, `位置 ${p} を開けられない`);
      return t;
    });
  }
  // 鍵を持つ全員の持ち分がそろっている位置を開ける(代走の席のツモ牌など)
  openPublic(pos) {
    const t = this.deck.open(pos, { own: false });
    if (t === null) throw new ProtocolError(null, `位置 ${pos} を開けられない`);
    return t;
  }

  // ---- 配牌 ----
  async deal() {
    const r = this.r, n = this.n, positions = Array.from({ length: n }, () => []);
    for (let i = 0; i < 3; i++) for (let j = 0; j < n; j++) {
      const s = (r.dealer + j) % n;
      for (let t = 0; t < 4; t++) positions[s].push(this.next++);
    }
    for (let j = 0; j < n; j++) positions[(r.dealer + j) % n].push(this.next++);
    const doraPos = this.size - 10;
    // 他人の配牌の位置すべてと、ドラ表示牌(自分の分も)の持ち分を送る。代走の席の配牌は誰にも開けない
    const mine = positions.flatMap((ps, s) => (s === this.seat || this.isProxy(s) ? [] : ps)).concat([doraPos]);
    if (this.member) this.send('shares', { ...this.tag('deal'), ...this.deck.sharesMsg(mine) });
    await this.collectShares('deal');
    this.doraShown = 1;
    if (this.deck.open(doraPos, { own: false }) === null) throw new ProtocolError(null, 'ドラ表示牌が開かない');
    const hands = positions.map((ps, s) => ps.map((p) => {
      if (s !== this.seat || this.isProxy(s)) return HIDDEN + p;
      const t = this.deck.open(p);
      if (t === null) throw new ProtocolError(null, '自分の配牌が開かない');
      return t;
    }));
    // 配牌の花牌は、全員が同時に1回目の申告を送る(花牌がなくても空で送る)
    if (this.rules.flowers && this.member) this.sendFlowers(hands[this.seat]);
    return hands;
  }
  sendFlowers(hand) {
    const ids = hand.filter((t) => t < HIDDEN && isFlower(t));
    const pos = ids.map((t) => this.posOf(this.seat, t));
    this.send('flowers', { r: this.rs, i: this.flowerIter[this.seat], pos, sh: pos.length ? this.deck.sharesMsg(pos) : null });
  }
  async dealFlowers(seat) {
    if (!this.rules.flowers || this.isProxy(seat)) return []; // 代走の席の配牌は開けないので、花牌も抜かない
    const i = this.flowerIter[seat];
    if (i > 0 && seat === this.seat) this.sendFlowers(this.r.players[seat].hand);
    const body = await this.take(seat, 'flowers', (b) => b.i === i);
    this.flowerIter[seat]++;
    if (!Array.isArray(body.pos) || !body.pos.length) return [];
    const tokens = body.pos.map((p) => this.tokenIn(seat, p));
    const tiles = this.openWith(seat, body.sh, body.pos);
    if (!tiles.every(isFlower)) throw new ProtocolError(seat, '花牌でない牌を花牌として出した');
    return tiles.map((tile, k) => ({ token: tokens[k], tile }));
  }

  // ---- ツモ ----
  async draw(seat, rinshan) {
    let pos;
    if (rinshan) {
      pos = this.size - 11 - this.replaced;
      if (pos < this.next) throw new Error('補充する牌が残っていない');
      this.replaced++; this.liveEnd--;
    } else {
      if (this.remaining <= 0) throw new Error('山が残っていない');
      pos = this.next++;
    }
    // ツモる人以外が持ち分を送る(ツモる人が決まってから。設計書「ツモの持ち分を送る時期」)。
    // 代走の席のツモは、鍵を持つ全員が持ち分を出すので、打牌と同時に全員に公開される
    const tag = 'draw:' + pos, others = this.members.filter((s) => s !== seat);
    if (seat !== this.seat && this.member) this.send('shares', { ...this.tag(tag), ...this.deck.sharesMsg([pos]) });
    await this.collectShares(tag, others);
    this.drawnPos = pos;
    if (seat !== this.seat || this.isProxy(seat)) return HIDDEN + pos;
    const t = this.deck.open(pos);
    if (t === null) throw new ProtocolError(null, 'ツモった牌が開かない');
    return t;
  }

  // ツモった牌が花牌なら、手番の操作として公開する
  async drawnFlower(seat, token) {
    if (!this.rules.flowers) return null;
    if (this.isProxy(seat)) { const t = this.openPublic(this.posOf(seat, token)); return isFlower(t) ? t : null; }
    if (seat === this.seat) {
      if (!isFlower(token)) return null;
      if (!this.find(seat, 'act', (b) => b.turn === this.actNo)) {
        const pos = this.posOf(seat, token);
        this.send('act', { r: this.rs, turn: this.actNo, type: 'flower', pos, sh: this.deck.sharesMsg([pos]) });
      }
    }
    const body = await this.peek(seat, 'act', (b) => b.turn === this.actNo);
    if (body.type !== 'flower') return null;
    await this.take(seat, 'act', (b) => b === body);
    this.actNo++;
    if (body.pos !== this.posOf(seat, token)) throw new ProtocolError(seat, '花牌として出した位置が、ツモった牌でない');
    const [tile] = this.openWith(seat, body.sh, [body.pos]);
    if (!isFlower(tile)) throw new ProtocolError(seat, '花牌でない牌を花牌として出した');
    return tile;
  }

  // ---- 手番の操作 ----
  async turn(seat, { drawn, rinshan }) {
    const r = this.r, p = r.players[seat];
    if (this.isProxy(seat)) {
      // 代走: ツモ切りだけ(通信はない。ツモ牌は全員の持ち分で開ける)
      const tile = this.openPublic(this.posOf(seat, drawn));
      this.record[seat].push({ type: 'discard', tile, riichi: false });
      return { type: 'discard', tile, token: drawn, riichi: false };
    }
    if (seat === this.seat && !this.find(seat, 'act', (b) => b.turn === this.actNo)) {
      const ch = turnChoices(r, seat, { drawn, rinshan });
      const a = await this.ask(seat, { type: 'turn', drawn, choices: ch }, (x) => validTurn(ch, x), fallbackDiscard(ch, drawn));
      this.send('act', { r: this.rs, turn: this.actNo, ...this.turnBody(seat, a) });
    }
    const body = await this.take(seat, 'act', (b) => b.turn === this.actNo);
    this.actNo++;
    switch (body.type) {
      case 'discard': {
        const token = this.tokenIn(seat, body.pos);
        const [tile] = this.openWith(seat, body.sh, [body.pos]);
        if (p.riichi && token !== drawn) throw new ProtocolError(seat, 'リーチ後にツモ切り以外を切った');
        if (p.kuikae.includes(kindOf(tile))) throw new ProtocolError(seat, '喰い替え');
        if (body.riichi && (p.riichi || p.melds.some((m) => m.type !== 'ankan') || r.scores[seat] < 1000 || this.remaining < this.n)) {
          throw new ProtocolError(seat, 'リーチできない状況でリーチした');
        }
        this.record[seat].push({ type: 'discard', tile, riichi: !!body.riichi });
        return { type: 'discard', tile, token, riichi: !!body.riichi };
      }
      case 'tsumo': case 'kyuushu': {
        this.openWith(seat, body.sh, this.handPositions(seat));
        this.record[seat].push({ type: body.type });
        if (body.type === 'tsumo') {
          r.knowHand(seat);
          if (!scoreHand(scoreInput(r, seat, this.id(drawn), { tsumo: true, rinshan }), this.rules)) throw new ProtocolError(seat, '役のないツモ和了');
        }
        return { type: body.type };
      }
      case 'ankan': {
        if (!Array.isArray(body.pos) || body.pos.length !== 4) throw new ProtocolError(seat, '暗槓は4枚');
        const tokens = body.pos.map((x) => this.tokenIn(seat, x));
        const tiles = this.openWith(seat, body.sh, body.pos);
        const kind = kindOf(tiles[0]);
        if (!tiles.every((t) => kindOf(t) === kind)) throw new ProtocolError(seat, '暗槓の4枚が同じ牌でない');
        this.record[seat].push({ type: 'ankan', kind });
        return { type: 'ankan', kind, tiles, tokens };
      }
      case 'kakan': {
        const token = this.tokenIn(seat, body.pos);
        const [tile] = this.openWith(seat, body.sh, [body.pos]);
        const kind = kindOf(tile);
        if (!p.melds.some((m) => m.type === 'pon' && kindOf(m.tiles[0]) === kind)) throw new ProtocolError(seat, 'ポンしていない牌の加槓');
        this.record[seat].push({ type: 'kakan', kind });
        return { type: 'kakan', kind, tile, token };
      }
      case 'kita': {
        // 北抜き(三人打ち): ツモのあと、補充する牌があるとき。リーチ中はツモった北だけ
        if (this.n !== 3 || drawn === null || this.remaining <= 0) throw new ProtocolError(seat, '北を抜けない状況で抜いた');
        const token = this.tokenIn(seat, body.pos);
        const [tile] = this.openWith(seat, body.sh, [body.pos]);
        if (kindOf(tile) !== NORTH) throw new ProtocolError(seat, '北でない牌を抜いた');
        if (p.riichi && token !== drawn) throw new ProtocolError(seat, 'リーチ後にツモった北以外を抜いた');
        this.record[seat].push({ type: 'kita', tile });
        return { type: 'kita', tile, token };
      }
      default: throw new ProtocolError(seat, '知らない操作: ' + body.type);
    }
  }
  // 自分の操作(牌の番号の形) → 送る中身(位置の形と、公開する持ち分)
  turnBody(seat, a) {
    const hand = this.r.players[seat].hand;
    switch (a.type) {
      case 'discard': { const pos = this.posOf(seat, a.tile); return { type: 'discard', pos, riichi: !!a.riichi, sh: this.deck.sharesMsg([pos]) }; }
      case 'tsumo': case 'kyuushu': return { type: a.type, sh: this.deck.sharesMsg(this.handPositions(seat)) };
      case 'ankan': { const pos = hand.filter((t) => kindOf(t) === a.kind).map((t) => this.posOf(seat, t)); return { type: 'ankan', pos, sh: this.deck.sharesMsg(pos) }; }
      case 'kakan': { const pos = this.posOf(seat, hand.find((t) => kindOf(t) === a.kind)); return { type: 'kakan', pos, sh: this.deck.sharesMsg([pos]) }; }
      case 'kita': { const pos = this.posOf(seat, a.tile); return { type: 'kita', pos, sh: this.deck.sharesMsg([pos]) }; }
      default: throw new Error('送れない操作: ' + a.type);
    }
  }

  // ---- 鳴きの問い: 答えに封をして、全員分そろってから開ける(代走の席はいつも見送り) ----
  async calls(seats, tile, from, chankan) {
    const r = this.r, q = this.qNo++;
    const active = seats.filter((s) => !this.isProxy(s));
    const local = active.includes(this.seat) ? this.seat : null;
    let mine = null;
    if (local !== null) {
      const ch = callChoices(r, local, tile, from, { chankan });
      const sealed = this.find(local, 'seal', (b) => b.q === q);
      if (sealed) mine = null; // 読み直し: 封はもう送ってある(答えは下で封を開けるときに作り直す)
      else {
        const a = await this.ask(local, { type: chankan ? 'chankan' : 'call', tile, from, choices: ch }, (x) => validCall(ch, x), { type: 'pass' });
        mine = this.answerBody(local, a);
        this.send('seal', { r: this.rs, q, h: await this.sealHash(q, mine) });
      }
      this.myAnswer = { q, a: mine, ch, tile, from, chankan };
    }
    const hashes = new Map();
    for (const s of active) hashes.set(s, (await this.take(s, 'seal', (b) => b.q === q)).h);
    if (local !== null) {
      if (mine === null) mine = this.myAnswer.a ?? (await this.recoverAnswer(q, hashes.get(local)));
      const nonce = b64u(await derive(this.device, ['seal', this.matchId, this.rs, q]));
      const reveal = mine.type === 'ron' ? this.handPositions(local) : (mine.pos ?? []);
      this.send('unseal', { r: this.rs, q, answer: mine, nonce, sh: reveal.length ? this.deck.sharesMsg(reveal) : null });
    }
    const answers = [];
    for (const s of seats) {
      if (this.isProxy(s)) { this.record[s].push({ type: 'pass' }); answers.push({ type: 'pass' }); continue; }
      const body = await this.take(s, 'unseal', (b) => b.q === q);
      const h = b64u(sha256(concatBytes(te.encode(canon({ q, answer: body.answer })), fromB64u(body.nonce))));
      if (h !== hashes.get(s)) throw new ProtocolError(s, '封の中身が封と合わない');
      answers.push(this.readAnswer(s, body, tile, from, chankan));
    }
    return answers;
  }
  async sealHash(q, answer) {
    const nonce = await derive(this.device, ['seal', this.matchId, this.rs, q]);
    return b64u(sha256(concatBytes(te.encode(canon({ q, answer })), nonce)));
  }
  // 読み直しで、封だけ送って答えを覚えていないとき: 選べた答えの中から封に合うものを探す
  async recoverAnswer(q, h) {
    const { ch } = this.myAnswer;
    const cands = [{ type: 'pass' }];
    if (ch.ron) cands.push({ type: 'ron' });
    for (const type of ['pon', 'chi', 'minkan']) for (const tiles of ch[type] || []) cands.push({ type, tiles });
    for (const a of cands) { const b = this.answerBody(this.seat, a); if ((await this.sealHash(q, b)) === h) return b; }
    throw new Error('自分の封の中身を作り直せない');
  }
  answerBody(seat, a) {
    if (a.type === 'pass' || a.type === 'ron') return { type: a.type };
    return { type: a.type, pos: a.tiles.map((t) => this.posOf(seat, t)) };
  }
  readAnswer(seat, body, tile, from, chankan) {
    const r = this.r, p = r.players[seat], a = body.answer ?? {};
    const k = kindOf(tile);
    switch (a.type) {
      case 'pass': this.record[seat].push({ type: 'pass' }); return { type: 'pass' };
      case 'ron': {
        this.openWith(seat, body.sh, this.handPositions(seat));
        r.knowHand(seat);
        if (!scoreHand(scoreInput(r, seat, tile, { tsumo: false, chankan: chankan === 'kakan' || chankan === 'ankan' }), this.rules)) throw new ProtocolError(seat, '役のないロン');
        this.record[seat].push({ type: 'ron' });
        return { type: 'ron' };
      }
      case 'pon': case 'chi': case 'minkan': {
        const n = a.type === 'minkan' ? 3 : 2;
        if (chankan || p.riichi || this.remaining === 0 || !Array.isArray(a.pos) || a.pos.length !== n) throw new ProtocolError(seat, '鳴けない状況で鳴いた');
        const tokens = a.pos.map((x) => this.tokenIn(seat, x));
        const tiles = this.openWith(seat, body.sh, a.pos);
        const ks = tiles.map(kindOf);
        if (a.type === 'chi') {
          const all = [...ks, k].sort((x, y) => x - y);
          if (this.n !== 4 || seat !== (from + 1) % 4 || isHonor(k) || Math.floor(all[0] / 9) !== Math.floor(all[2] / 9) || all[1] !== all[0] + 1 || all[2] !== all[0] + 2) {
            throw new ProtocolError(seat, 'チーできない組み合わせ');
          }
        } else if (!ks.every((x) => x === k)) throw new ProtocolError(seat, 'ポン・カンの牌が同じでない');
        this.record[seat].push({ type: a.type, tiles });
        return { type: a.type, tiles, tokens };
      }
      default: throw new ProtocolError(seat, '知らない答え');
    }
  }

  // ---- ドラ・裏ドラ: 鍵を持つ全員が持ち分を出して公開する ----
  async dora() {
    const i = this.doraShown++;
    const pos = this.size - 10 + i, tag = 'dora:' + i;
    if (this.member) this.send('shares', { ...this.tag(tag), ...this.deck.sharesMsg([pos]) });
    await this.collectShares(tag);
    return this.openPublic(pos);
  }
  async ura() {
    if (this.uraTiles) return this.uraTiles;
    const pos = Array.from({ length: this.doraShown }, (_, i) => this.size - 5 + i);
    if (this.member) this.send('shares', { ...this.tag('ura'), ...this.deck.sharesMsg(pos) });
    await this.collectShares('ura');
    this.uraTiles = pos.map((p) => this.openPublic(p));
    return this.uraTiles;
  }

  // ---- 流局: 聴牌の人は手牌を公開し、ほかはノーテンを送る(代走の席はいつもノーテン) ----
  async tenpai() {
    const r = this.r;
    if (this.member && !this.isProxy(this.seat) && !this.find(this.seat, 'tenpai')) {
      const t = waits(toCounts(r.players[this.seat].hand.map(kindOf))).length > 0;
      this.send('tenpai', { r: this.rs, tenpai: t, sh: t ? this.deck.sharesMsg(this.handPositions(this.seat)) : null });
    }
    const out = [];
    for (let s = 0; s < this.n; s++) {
      if (this.isProxy(s)) { out.push(false); continue; }
      const body = await this.take(s, 'tenpai');
      if (body.tenpai) {
        this.openWith(s, body.sh, this.handPositions(s));
        const hand = r.players[s].hand.map((t) => this.id(t));
        if (!waits(toCounts(hand.map(kindOf))).length) throw new ProtocolError(s, '聴牌していないのに聴牌として公開した');
      }
      out.push(!!body.tenpai);
    }
    return out;
  }
}

function concatBytes(a, b) { const out = new Uint8Array(a.length + b.length); out.set(a); out.set(b, a.length); return out; }

// ---- 局後の検証: すべての牌が分かった山で、記録した操作を段階2の進行役でなぞり直す ----
// 結果が一致すれば { ok: true }。ルールに合わない操作があれば、その席を返す。
// 代走の席(proxy)は、記録ではなく代走の規則(ツモ切り・見送り)で答える
export const proxyAnswer = (req) => (req.type === 'turn' ? { type: 'discard', tile: req.drawn } : { type: 'pass' });
// capture: 牌譜を記録する(設計書「段階7: 牌譜の再生」)。検証OKのときだけ、答えに replay を付ける:
//   { v: 1, n: 人数, params: 局の始めの条件, order: 開けた山, events: 席ごとの出来事の列, walls: 出来事ごとの山の位置 }
//   出来事は全員に同じ順で届くので、events[s][i] はどの席でも同じ瞬間。walls[i] はその出来事を出したときの山の位置
export async function referee({ order, record, params, rules, result, proxy = [], capture = false }) {
  const queues = record.map((q) => q.slice());
  const wall = new LocalWall(order);
  const events = record.map(() => []), walls = [];
  const conns = record.map((_, s) => ({
    notify(ev) {
      if (!capture) return;
      if (s === 0) walls.push({ next: wall.next, liveEnd: wall.liveEnd, replaced: wall.replaced, doraShown: wall.doraShown });
      events[s].push(JSON.parse(JSON.stringify(ev)));
    },
    ask: async (req) => (proxy.includes(s) ? proxyAnswer(req) : queues[s].shift() ?? null),
  }));
  proxy.forEach((s) => { queues[s] = []; });
  let ref;
  try {
    ref = await new Round({ conns, io: new LocalIO(wall, { proxy }), ...params, rules: { ...rules, timeLimit: null }, strict: true }).run();
  } catch (e) {
    if (e instanceof RuleViolation) return { ok: false, seat: e.seat, reason: e.message };
    return { ok: false, seat: null, reason: '審判が進められない: ' + e.message };
  }
  const left = queues.findIndex((q) => q.length);
  if (left >= 0) return { ok: false, seat: left, reason: '審判で使われなかった操作がある' };
  const pick = (x) => canon({
    type: x.type, reason: x.reason ?? null, deltas: x.deltas, chips: x.chips, scores: x.scores, kyotaku: x.kyotaku,
    tenpai: x.tenpai ?? null, nagashi: x.nagashi ?? null, ura: x.ura ?? null,
    wins: (x.wins || []).map((w) => ({ seat: w.seat, from: w.from, tile: w.tile, han: w.result.han, fu: w.result.fu, total: w.result.total })),
  });
  if (pick(ref) !== pick(result)) return { ok: false, seat: null, reason: '局の結果が審判と一致しない' };
  if (!capture) return { ok: true };
  const { dealer, roundWind, roundNumber, honba, kyotaku, scores } = params;
  return { ok: true, replay: { v: 1, n: record.length, params: { dealer, roundWind, roundNumber, honba, kyotaku, scores: scores.slice() }, order: order.slice(), events, walls } };
}

// ---- 切断の罰(満貫払い。三人打ちは北家の分がない) ----
export function dropPenalty(dealer, dropped, n = 4) {
  const deltas = Array.from({ length: n }, () => 0);
  for (let s = 0; s < n; s++) {
    if (s === dropped) continue;
    const amt = dropped === dealer || s === dealer ? 4000 : 2000;
    deltas[s] += amt; deltas[dropped] -= amt;
  }
  return deltas;
}
// 局の途中で打ち切った: その局はなかったことにして(リーチ棒も返る)罰だけを払い、同じ局・同じ本場でやり直す
export function dropResult(params, dropped) {
  const n = params.scores.length;
  const deltas = dropPenalty(params.dealer, dropped, n);
  const none = (v) => Array.from({ length: n }, () => v);
  return {
    type: 'ryuukyoku', reason: '切断', dropped, deltas, chips: none(0), scores: params.scores.map((x, i) => x + deltas[i]),
    kyotaku: params.kyotaku, tenpai: null, nagashi: [], dealerKeeps: true, redo: true, hands: none(null),
    riichi: none(false), open: none(false),
  };
}

// ---- 切断の票を数える ----
// 票 { r, off: [切れている席…] }。切れていない全員(鍵を持つ席のうち off 以外)が同じ一覧に票を入れたら決まる
export function tallyDrop(votes, members, vote) {
  const off = Array.isArray(vote.body?.off) ? [...new Set(vote.body.off)].filter((s) => members.includes(s)).sort() : [];
  if (!off.length || off.includes(vote.seat) || !members.includes(vote.seat)) return null;
  const key = off.join(',');
  votes.set(vote.seat, key);
  const voters = members.filter((s) => !off.includes(s));
  return voters.every((v) => votes.get(v) === key) ? off : null;
}

// 暗号の山の牌: 4人打ちは 0〜size-1(size だけ渡す)、三人打ちは108枚の番号の一覧
const deckTiles = (tiles) => (tiles.length === 108 ? { tiles } : { size: tiles.length });

// ---- 1半荘(各端末) ----
/**
 * device: この席の端末の秘密。seat: 自分の席。conn: この席のプレイヤー(画面か CPU)の接続
 * inbox: この席用の Mailbox(ログの通信を席の番号付きで積む)。send(kind, body): 通信を送る
 * matchId: 対局の番号。rules: ルール。firstDealer: 起家
 * pubs: 席 → 本人確認の公開鍵。presence: 接続状況(offlineFor(公開鍵) → つながっていない時間)。
 *   この2つがあると、つながっていない人が dropAfterMs 続いたら切断の票を送る
 * signal: 止めるための AbortSignal(退出したとき。切断の票の見張りを止める)
 * countOpen: 局後の秘密を開ける前に、ログだけで開けられる牌を数えて onRound に渡す(検証の道具用)
 * replay: 局後の検証で牌譜を記録して、onRound の info.replay に渡す(検証OKの局だけ。設計書「段階7: 牌譜の再生」)
 * 席を持たない見物人(seat に席の番号以外)としても動かせる。そのときは何も送らず、ログを読んで同じ判断をする
 */
export async function playOnlineMatch({ device, seat, conn, inbox, send, matchId, rules, firstDealer, onRound = () => {}, pubs = null, presence = null, dropAfterMs = 120000, voteEveryMs = 2000, signal = null, countOpen = false, replay = false }) {
  const n = playersOf(rules);
  const all = Array.from({ length: n }, (_, s) => s);
  const conns = all.map((s) => (s === seat ? conn : null));
  const dropped = new Map(); // 切断して代走中の席 → 切断が決まったログの位置
  let rs = 0;
  const playRound = async (params) => {
    const r = rs++;
    const tiles = wallTiles(rules), size = tiles.length; // 136(花牌入りは140・144)、三人打ちは108
    const x = await roundSecret(device, matchId, r);
    // 1. 鍵。鍵の中身は誰が鍵を持つかに関係ないので、まず送る(代走中の席の鍵は使われない)
    send('key', { r, ...new Deck({ ctx: `${matchId}/${r}`, ...deckTiles(tiles), members: all, seat, x }).keyMsg() });
    // この局で鍵を持つ席: 最初の鍵がログに載った位置より前に「戻りました」を送っていれば、代走から戻る
    const first = await inbox.peek(null, 'key', (b) => b.r === r, undefined, { item: true });
    for (const [s, at] of [...dropped]) {
      if (inbox.find(s, 'back', (b, it) => it.seq > at && it.seq < first.seq)) dropped.delete(s);
    }
    const members = all.filter((s) => !dropped.has(s));
    const proxy = all.filter((s) => dropped.has(s));
    if (!members.includes(seat)) send('back', { r }); // 自分は代走中: 次の局から戻る
    conn?.notify({ type: 'members', round: r, members, proxy });
    // 切断の票を数える(ログの順に、積んだときすぐ数えるので、全員が同じ位置で決まる)
    const votes = new Map();
    const unhook = inbox.addHook((it) => {
      if (it.kind !== 'drop' || it.body?.r !== r) return;
      const off = tallyDrop(votes, members, it);
      if (off) inbox.cut(r, { seq: it.seq, dropped: off });
    });
    // 自分が鍵を持つ席なら、つながっていない人が続いたら票を送る
    let voted = '';
    const timer = members.includes(seat) && pubs && presence ? setInterval(() => {
      if (signal?.aborted) { clearInterval(timer); return; }
      const off = members.filter((s) => s !== seat && presence.offlineFor(pubs[s]) >= dropAfterMs);
      const key = off.join(',');
      if (off.length && key !== voted) { voted = key; send('drop', { r, tag: key, off }); }
    }, voteEveryMs) : null;
    let result = null, deck = null, io = null;
    try {
      deck = new Deck({ ctx: `${matchId}/${r}`, ...deckTiles(tiles), members, seat, x });
      for (const s of members) deck.addKey(s, await inbox.take(s, 'key', (b) => b.r === r, r));
      // 2. 山(鍵を持つ席の順に1人ずつ混ぜる)
      for (const s of members) {
        if (s === seat && !inbox.find(s, 'shuffle', (b) => b.r === r, r)) send('shuffle', { r, ...deck.shuffleMsg() });
        deck.addShuffle(s, await inbox.take(s, 'shuffle', (b) => b.r === r, r));
      }
      // 3〜8. 1局を進める
      io = new OnlineIO({ deck, seat, inbox, send, rs: r, device, matchId, rules, proxy });
      result = await new Round({ conns, io, ...params, rules }).run();
      // 9. 局後の検証
      if (members.includes(seat)) send('secret', { r, ...deck.secretMsg() });
      const secrets = [];
      for (const s of members) secrets.push([s, await inbox.take(s, 'secret', (b) => b.r === r, r)]);
      let openBeforeSecret;
      if (countOpen) { openBeforeSecret = 0; for (let p = 0; p < deck.size; p++) if (deck.open(p, { own: false }) !== null) openBeforeSecret++; }
      for (const [s, b] of secrets) deck.addSecret(s, b);
      const order = deck.openAll();
      const { replay: rec, ...verdict } = await referee({ order, record: io.record, params, rules, result, proxy, capture: replay });
      result.verified = verdict;
      conn?.notify({ type: 'verified', round: r, ...verdict });
      onRound(result, params, { order, verdict, members, openBeforeSecret, size: deck.size, replay: rec ?? null });
      return result;
    } catch (e) {
      if (!(e instanceof RoundCut)) throw e;
      const off = e.info.dropped;
      if (off.length >= 2) { conn?.notify({ type: 'matchAborted', dropped: off }); throw new MatchAborted(off); }
      const d = off[0];
      dropped.set(d, e.info.seq);
      if (result === null) {
        // 局の途中で打ち切り: その局はなかったことにして罰を払い、やり直す
        const res = dropResult(params, d);
        conn?.notify({ ...res });
        onRound(res, params, { cut: true, members });
        return res;
      }
      // 局が終わってから秘密を出さずに切断: 結果は残し、罰を足す
      const pen = dropPenalty(params.dealer, d, n);
      result.deltas = result.deltas.map((v, i) => v + pen[i]);
      result.scores = result.scores.map((v, i) => v + pen[i]);
      result.penalty = { seat: d, deltas: pen };
      result.verified = { ok: null, reason: '未検証(秘密が出なかった)' };
      conn?.notify({ type: 'penalty', seat: d, deltas: pen, scores: result.scores.slice() });
      conn?.notify({ type: 'verified', round: r, ...result.verified });
      onRound(result, params, { verdict: result.verified, members });
      return result;
    } finally {
      unhook();
      if (timer) clearInterval(timer);
    }
  };
  return playMatch({ conns, rules, firstDealer, playRound });
}
