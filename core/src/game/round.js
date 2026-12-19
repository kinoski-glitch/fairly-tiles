// 1局の進行役。配牌から和了・流局までを、全員の答えを待つ非同期の状態遷移で進める。
// プレイヤーとは conns[s] の notify(出来事) と ask(問い) → Promise<答え> だけでつながる。
//
// 牌の出し入れ(配る・ツモ・ドラ・手牌の公開・問い)は io(情報の出入り口)を通す。
// - LocalIO(下記): 段階2の形。進行役が山とすべての手牌を知っていて、全員に問う
// - OnlineIO(online/table.js): 段階3の形。各端末で動き、自分の手牌と公開された牌だけを知る。
//   ほかの人の手牌の牌は「山の位置」を表す印(token)のまま持ち、公開されたら牌に置き換える
// どちらでも、手牌の要素は token(LocalIO では牌の番号そのもの)。
import { kindOf, isYaochu, isWind, isDragon, isFlower, NORTH, playersOf } from '../rules/tiles.js';
import { toCounts, waits } from '../rules/agari.js';
import { scoreHand } from '../rules/score.js';
import { turnChoices, callChoices, scoreInput, without, kuikaeKinds, isWaitingOn } from './choices.js';

const ceil100 = (x) => Math.ceil(x / 100) * 100;
const sameSet = (a, b) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
const PAO_YAKU = new Set(['大三元', '大四喜']);

// 審判(局後の検証)で、ルールに合わない操作が見つかった
export class RuleViolation extends Error {
  constructor(seat, message) { super(`席 ${seat}: ${message}`); this.seat = seat; }
}

export class Round {
  /**
   * conns: 人数分の接続(4人打ちは4、三人打ちは3)。dealer: 親の席。roundWind: 0 東場 1 南場。roundNumber: 0〜(人数−1)(東1局なら0)
   * scores: 局の開始時の点数(この局のリーチ棒もここから引く)。rules: 点数と進行のルール
   */
  constructor({ conns, wall, io, dealer, roundWind, roundNumber, honba = 0, kyotaku = 0, scores, rules, strict = false }) {
    Object.assign(this, { conns, dealer, roundWind, roundNumber, honba, kyotaku, rules, strict });
    this.io = io ?? new LocalIO(wall);
    this.wall = this.io; // choices.js は r.wall.remaining・doraIndicators()・uraIndicators() を読む
    this.scores = scores.slice();
    this.n = playersOf(rules); // 人数
    this.seats = Array.from({ length: this.n }, (_, s) => s);
    this.bank = this.seats.map(() => rules.timeLimit?.bank ?? 0); // 考慮時間(局ごとに回復)
    this.anyCall = false;
    this.pendingDora = 0; // 明槓・加槓のあと、打牌でめくるドラの数
    this.kanBy = [];
    // kita: 三人打ちで抜いた北
    this.players = this.seats.map(() => ({
      hand: [], melds: [], discards: [], riichi: 0, ippatsu: false,
      tempFuriten: false, riichiFuriten: false, kuikae: [], pao: null, flowers: [], kita: [],
    }));
    this.io.attach(this);
  }

  // ---- 通信 ----
  // 段階3では、この端末の席の接続だけがある(ほかの席は null)
  emit(ev) { for (const c of this.conns) c?.notify(ev); }
  emitEach(make) { this.conns.forEach((c, s) => c?.notify(make(s))); }

  // 正しい答えが来るまで同じ問いを出す。3回続けて正しくなければ既定の操作にする
  // 持ち時間(rules.timeLimit = { base, bank, grace } 秒)があれば、1手ごとの base 秒を過ぎた分を
  // 考慮時間 bank から引く。両方を使い切ったら(通信の遅れの猶予 grace を足して)時間切れで既定の操作にする
  async ask(seat, req, validate, fallback) {
    const tl = this.rules.timeLimit;
    for (let i = 0; i < 3; i++) {
      let a;
      if (tl) {
        const bank = this.bank[seat], grace = tl.grace ?? 1;
        const t0 = Date.now();
        a = await this.conns[seat].ask({ ...req, time: { base: tl.base, bank } }, { timeoutMs: (tl.base + bank + grace) * 1000 });
        const used = (Date.now() - t0) / 1000;
        this.bank[seat] = Math.max(0, bank - Math.max(0, used - tl.base - grace));
        if (a === null) return fallback; // 時間切れ
      } else a = await this.conns[seat].ask(req);
      const v = a && validate(a);
      if (v) return v;
      if (this.strict) throw new RuleViolation(seat, `ルールに合わない操作 ${JSON.stringify(a)}(問い: ${req.type})`);
    }
    return fallback;
  }

  // ---- 進行 ----
  async run() {
    const io = this.io;
    (await io.deal()).forEach((h, s) => { this.players[s].hand = h; });
    // 配牌に入っていた花牌は、親から順に抜いて補充する(補充した牌がまた花牌なら、続けて抜く)
    for (let j = 0; j < this.n; j++) {
      const s = (this.dealer + j) % this.n, p = this.players[s];
      for (let fl; (fl = await io.dealFlowers(s)).length;) {
        for (const f of fl) { p.hand = without(p.hand, f.token); p.flowers.push(f.tile); p.hand.push(await io.draw(s, true)); }
      }
    }
    this.emitEach((s) => ({
      type: 'roundStart', seat: s, dealer: this.dealer, roundWind: this.roundWind, roundNumber: this.roundNumber,
      honba: this.honba, kyotaku: this.kyotaku, scores: this.scores.slice(),
      hand: this.players[s].hand.slice(), doraIndicators: io.doraIndicators(), wallRemaining: io.remaining,
      flowers: this.players.map((p) => p.flowers.slice()), players: this.n,
    }));

    let seat = this.dealer;
    let mode = 'draw'; // draw: 山からツモ / rinshan: 嶺上牌をツモ / called: 鳴いた直後(ツモなし)
    for (;;) {
      const p = this.players[seat];
      let drawn = null;
      if (mode === 'draw') {
        if (io.remaining === 0) return this.exhaustiveDraw();
        drawn = await io.draw(seat, false);
      } else if (mode === 'rinshan') drawn = await io.draw(seat, true);
      if (drawn !== null) {
        p.hand.push(drawn);
        this.emitEach((s) => ({ type: 'draw', seat, tile: s === seat ? drawn : null, rinshan: mode === 'rinshan', wallRemaining: io.remaining }));
      }
      // 花牌は自動で抜いて公開し、王牌から補充する(一発・第一巡は消えない)
      let flowerReplaced = false;
      for (let f; drawn !== null && (f = await io.drawnFlower(seat, drawn)) !== null;) {
        p.hand = without(p.hand, drawn); p.flowers.push(f);
        this.emit({ type: 'flower', seat, tile: f });
        const rep = await io.draw(seat, true);
        p.hand.push(rep); drawn = rep; flowerReplaced = true;
        this.emitEach((s) => ({ type: 'draw', seat, tile: s === seat ? rep : null, rinshan: true, wallRemaining: io.remaining }));
      }
      const rinshan = mode === 'rinshan' || (flowerReplaced && this.rules.flowerRinshan);
      const act = await io.turn(seat, { drawn, rinshan });

      if (act.type === 'tsumo') {
        this.knowHand(seat);
        return this.settleAgari([{ seat, from: null, tile: io.id(drawn), rinshan }]);
      }
      if (act.type === 'kyuushu') return this.abort('九種九牌');
      if (act.type === 'kita') {
        const res = await this.kita(seat, act);
        if (res) return res;
        mode = 'rinshan';
        continue;
      }
      if (act.type === 'ankan' || act.type === 'kakan') {
        const res = await this.kan(seat, act);
        if (res) return res;
        mode = 'rinshan';
        continue;
      }

      // 打牌
      const tile = act.tile, token = act.token ?? tile;
      const declare = !!act.riichi;
      p.hand = without(p.hand, token);
      if (p.ippatsu) p.ippatsu = false;
      if (declare) p.riichi = !this.anyCall && p.discards.length === 0 ? 2 : 1;
      p.discards.push({ tile, tsumogiri: token === drawn, riichi: declare, called: false });
      p.tempFuriten = false;
      p.kuikae = [];
      this.emit({ type: 'discard', seat, tile, tsumogiri: token === drawn, riichi: declare });
      await this.flushDora();

      // 打牌した人以外の全員に問う。鳴けない人にも問い、見送りを返してもらう
      const others = this.others(seat);
      const answers = await this.askCalls(others, tile, seat, null);
      const rons = others.filter((s, i) => answers[i].type === 'ron');
      if (rons.length === 3 && this.rules.sanchahouAbort) { if (declare) p.riichi = 0; return this.abort('三家和'); }
      if (rons.length) {
        if (declare) p.riichi = 0; // ロンされたリーチ宣言は成立しない
        for (const s of rons) this.knowHand(s);
        return this.settleAgari(rons.map((s) => ({ seat: s, from: seat, tile })));
      }

      if (declare) {
        this.scores[seat] -= 1000; this.kyotaku++; p.ippatsu = true;
        this.emit({ type: 'riichi', seat, scores: this.scores.slice(), kyotaku: this.kyotaku });
        if (this.n === 4 && this.players.every((x) => x.riichi)) return this.abort('四家立直');
      }
      // 四風連打・四家立直・三家和は四人打ちだけ(三人打ちの途中流局は九種九牌と四開槓)
      if (this.n === 4 && !this.anyCall && this.players.every((x) => x.discards.length === 1)) {
        const k = kindOf(this.players[0].discards[0].tile);
        if (isWind(k) && this.players.every((x) => kindOf(x.discards[0].tile) === k)) return this.abort('四風連打');
      }
      if (this.kanBy.length === 4 && new Set(this.kanBy).size > 1) return this.abort('四開槓');

      // 鳴き: ポン・カン > チー
      const pick = (type) => others.findIndex((s, i) => answers[i].type === type);
      let i = pick('pon'); if (i < 0) i = pick('minkan'); if (i < 0) i = pick('chi');
      if (i >= 0) {
        const caller = others[i], a = answers[i];
        this.applyCall(caller, a.type, a.tiles, tile, seat, a.tokens ?? a.tiles);
        seat = caller;
        mode = a.type === 'minkan' ? 'rinshan' : 'called';
        continue;
      }
      seat = (seat + 1) % this.n;
      mode = 'draw';
    }
  }

  // 自分から見て下家・対面・上家の順(三人打ちは下家・上家)
  others(seat) { return this.seats.slice(1).map((d) => (seat + d) % this.n); }

  // 北抜き(三人打ち): 北を1枚抜いて公開し、嶺上牌から補充する。抜いた北でロンされたら局の結果を返す(搶槓は付かない)
  // act.tile: 抜く北(turnChoices の kita の一覧から。段階3では act.token が手牌の印)
  async kita(seat, act) {
    const p = this.players[seat];
    const token = act.token ?? act.tile;
    const tile = act.tile;
    p.hand = without(p.hand, token);
    p.kita.push(tile);
    this.emit({ type: 'kita', seat, tile });
    const others = this.others(seat);
    const answers = await this.askCalls(others, tile, seat, 'kita');
    const rons = others.filter((s, i) => answers[i].type === 'ron');
    if (rons.length) {
      for (const s of rons) this.knowHand(s);
      return this.settleAgari(rons.map((s) => ({ seat: s, from: seat, tile })));
    }
    return null;
  }

  async askCalls(seats, tile, from, chankan) {
    const answers = await this.io.calls(seats, tile, from, chankan);
    // 見逃し: 待ちの牌でロンしなかったら、同巡フリテン(リーチ中はずっとフリテン)。
    // 手牌の分からない席は数えない(段階3では局後の検証で確かめる)
    seats.forEach((s, i) => {
      const p = this.players[s];
      if (answers[i].type !== 'ron' && this.io.knows(s) && isWaitingOn(p, kindOf(tile))) { p.tempFuriten = true; if (p.riichi) p.riichiFuriten = true; }
    });
    return answers;
  }

  // 公開された手牌の印を牌に置き換える(和了・聴牌の公開のあと)
  knowHand(seat) {
    const p = this.players[seat];
    p.hand = p.hand.map((t) => this.io.id(t));
  }

  applyCall(seat, type, used, tile, from, tokens = used) {
    const p = this.players[seat];
    p.hand = without(p.hand, tokens);
    this.players[from].discards.at(-1).called = true;
    p.melds.push({ type, tiles: [...used, tile], called: tile, from });
    p.kuikae = type === 'minkan' ? [] : kuikaeKinds(type, kindOf(tile), used.map(kindOf));
    this.interrupt();
    if (type === 'minkan') { this.kanBy.push(seat); this.pendingDora++; }
    // 包: 大三元・大四喜が確定する牌を鳴かせた人
    if (type !== 'chi') {
      const sets = p.melds.filter((m) => m.type !== 'chi').map((m) => kindOf(m.tiles[0]));
      const k = kindOf(tile);
      if ((isDragon(k) && sets.filter(isDragon).length === 3) || (isWind(k) && sets.filter(isWind).length === 4)) p.pao = from;
    }
    this.emit({ type: 'call', seat, call: type, tiles: [...used, tile], called: tile, from });
  }

  // 暗槓・加槓。槍槓でロンされたら局の結果を返す
  async kan(seat, act) {
    const p = this.players[seat];
    await this.flushDora(); // 前のカンのドラが残っていれば先にめくる
    let tile;
    if (act.type === 'ankan') {
      const tokens = act.tokens ?? p.hand.filter((id) => kindOf(id) === act.kind);
      const used = act.tiles ?? tokens;
      p.hand = without(p.hand, tokens);
      p.melds.push({ type: 'ankan', tiles: used, called: null, from: null });
      tile = used[0];
      this.emit({ type: 'call', seat, call: 'ankan', tiles: used, called: null, from: null });
    } else {
      const m = p.melds.find((x) => x.type === 'pon' && kindOf(x.tiles[0]) === act.kind);
      const token = act.token ?? p.hand.find((id) => kindOf(id) === act.kind);
      tile = act.tile ?? token;
      p.hand = without(p.hand, token);
      m.type = 'kakan'; m.tiles.push(tile); m.added = tile;
      this.emit({ type: 'call', seat, call: 'kakan', tiles: m.tiles.slice(), called: m.called, from: m.from, added: tile });
    }
    this.interrupt();
    this.kanBy.push(seat);
    const others = this.others(seat);
    const answers = await this.askCalls(others, tile, seat, act.type);
    const rons = others.filter((s, i) => answers[i].type === 'ron');
    if (rons.length) {
      for (const s of rons) this.knowHand(s);
      return this.settleAgari(rons.map((s) => ({ seat: s, from: seat, tile, chankan: true })));
    }
    if (act.type === 'ankan') { this.pendingDora++; await this.flushDora(); } else this.pendingDora++;
    return null;
  }

  // 誰かが鳴くと、一発と第一巡(ダブル立直・天和・地和・九種九牌)が消える
  interrupt() {
    this.anyCall = true;
    for (const x of this.players) x.ippatsu = false;
  }

  async flushDora() {
    while (this.pendingDora > 0) {
      this.pendingDora--;
      this.emit({ type: 'dora', indicator: await this.io.dora() });
    }
  }

  // ---- 精算 ----
  async settleAgari(wins) {
    await this.flushDora(); // 嶺上開花のときも、めくって数える
    const needUra = this.players.some((p, s) => p.riichi && wins.some((w) => w.seat === s));
    if (needUra) await this.io.ura();
    const deltas = this.seats.map(() => 0);
    const chips = this.seats.map(() => 0);
    const out = [];
    wins.forEach((w, i) => {
      const p = this.players[w.seat];
      const tsumo = w.from === null;
      const hand = p.hand.slice();
      const res = scoreHand(scoreInput(this, w.seat, w.tile, { tsumo, rinshan: w.rinshan, chankan: w.chankan }), this.rules);
      if (!res) throw new Error('役のない和了');
      const h = i === 0 ? this.honba : 0; // 本場と供託は1人目(放銃者から見て近い人)だけ
      pay(deltas, res, w, this.dealer, h, p.pao, this.rules, this.n);
      if (i === 0) deltas[w.seat] += 1000 * this.kyotaku;
      // チップ: ロンは放銃者、ツモはほかの全員がそれぞれ払う
      const n = chipsFor(res, p.flowers.length, this.rules);
      if (n) {
        const payers = tsumo ? this.others(w.seat) : [w.from];
        for (const s of payers) { chips[s] -= n; chips[w.seat] += n; }
      }
      out.push({ seat: w.seat, from: w.from, tile: w.tile, hand, melds: p.melds, result: res, pao: p.pao });
    });
    this.kyotaku = 0;
    return this.finish({
      type: 'agari', wins: out, ura: needUra ? this.io.uraIndicators() : [],
      deltas, chips, dealerKeeps: wins.some((w) => w.seat === this.dealer),
    });
  }

  async exhaustiveDraw() {
    const N = this.n;
    const deltas = this.seats.map(() => 0);
    // 聴牌の人は手牌を公開する(段階3ではノーテンの人の手牌は局後の検証まで見えない)
    const tenpai = await this.io.tenpai();
    tenpai.forEach((t, s) => { if (t) this.knowHand(s); });
    // 流し満貫: 捨て牌がすべて么九牌で、1枚も鳴かれていない
    const nagashi = this.seats.filter((s) => {
      const d = this.players[s].discards;
      return this.rules.nagashiMangan && d.length > 0 && d.every((x) => isYaochu(kindOf(x.tile)) && !x.called);
    });
    if (nagashi.length) {
      for (const s of nagashi) for (let o = 0; o < N; o++) {
        if (o === s) continue;
        const amt = s === this.dealer || o === this.dealer ? 4000 : 2000;
        deltas[o] -= amt; deltas[s] += amt;
      }
    } else {
      const n = tenpai.filter(Boolean).length;
      if (n > 0 && n < N) tenpai.forEach((t, s) => { deltas[s] += t ? this.rules.notenPenalty / n : -this.rules.notenPenalty / (N - n); });
    }
    return this.finish({
      type: 'ryuukyoku', reason: '荒牌平局', tenpai, nagashi, deltas,
      // 南場親流れなし: 南場は親がノーテンでも親が続く
      dealerKeeps: tenpai[this.dealer] || (this.rules.southNoRotate && this.roundWind === 1),
      hands: tenpai.map((t, s) => (t ? this.players[s].hand.slice() : null)),
    });
  }

  abort(reason) {
    return this.finish({ type: 'ryuukyoku', reason, tenpai: null, nagashi: [], deltas: this.seats.map(() => 0), dealerKeeps: true, hands: this.seats.map(() => null) });
  }

  finish(result) {
    result.deltas.forEach((d, s) => { this.scores[s] += d; });
    result.chips ??= this.seats.map(() => 0);
    result.scores = this.scores.slice();
    result.kyotaku = this.kyotaku;
    // 集計用: リーチが成立したか、チー・ポン・明槓・加槓をしたか
    result.riichi = this.players.map((p) => p.riichi > 0);
    result.open = this.players.map((p) => p.melds.some((m) => m.type !== 'ankan'));
    this.emit({ ...result, type: result.type });
    return result;
  }
}

// 支払い。包があれば大三元・大四喜の分を包の人が払う(ツモは全額、ロンは放銃者と半分ずつ)。
// n は人数。三人打ちのツモは、いない北家の分を誰も払わない(ツモ損)
function pay(deltas, res, w, dealer, honba, pao, rules, n = 4) {
  const mult = w.seat === dealer ? 6 : 4;
  const paoN = pao === null ? 0 : res.yaku.filter((y) => PAO_YAKU.has(y.name)).reduce((s, y) => s + y.yakuman, 0);
  const paoAmt = paoN ? ceil100(8000 * paoN * mult) : 0;
  const move = (from, amt) => { deltas[from] -= amt; deltas[w.seat] += amt; };
  if (w.from === null) {
    const rest = res.base - 8000 * paoN;
    if (paoN) move(pao, paoAmt);
    for (let o = 0; o < n; o++) {
      if (o === w.seat) continue;
      if (rest > 0) move(o, ceil100(rest * (o === dealer || w.seat === dealer ? 2 : 1)));
      if (honba) move(rest > 0 ? o : pao, (rules.honbaPoints / 3) * honba); // 全額が包なら本場も包の人
    }
  } else {
    const total = ceil100(res.base * mult);
    if (paoN && pao !== w.from) { move(pao, paoAmt / 2); move(w.from, total - paoAmt / 2); } else move(w.from, total);
    if (honba) move(w.from, rules.honbaPoints * honba);
  }
}

// チップの設定。true は以前の形(裏ドラだけ)
export function chipRule(rules) {
  if (!rules.chips) return null;
  return rules.chips === true ? { ura: 1 } : rules.chips;
}
// 1回の和了で1人から受け取るチップの枚数
export function chipsFor(res, flowers, rules) {
  const c = chipRule(rules);
  if (!c) return 0;
  return (c.ura || 0) * res.dora.ura + (c.aka || 0) * res.dora.aka + (c.flower || 0) * flowers
    + (c.ippatsu && res.yaku.some((y) => y.name === '一発') ? c.ippatsu : 0) + (c.yakuman || 0) * res.yakuman;
}

export function validTurn(ch, a) {
  switch (a.type) {
    case 'discard':
      if (!ch.discard.includes(a.tile)) return null;
      if (a.riichi && !ch.riichi.includes(a.tile)) return null;
      return { type: 'discard', tile: a.tile, riichi: !!a.riichi };
    case 'tsumo': return ch.tsumo ? { type: 'tsumo' } : null;
    case 'kyuushu': return ch.kyuushu ? { type: 'kyuushu' } : null;
    case 'ankan': return ch.ankan.includes(a.kind) ? { type: 'ankan', kind: a.kind } : null;
    case 'kakan': return ch.kakan.includes(a.kind) ? { type: 'kakan', kind: a.kind } : null;
    case 'kita': { const t = a.tile ?? ch.kita[0]; return ch.kita.includes(t) ? { type: 'kita', tile: t } : null; } // 牌の指定がなければ一覧の最初
    default: return null;
  }
}

export function validCall(ch, a) {
  switch (a.type) {
    case 'pass': return { type: 'pass' };
    case 'ron': return ch.ron ? { type: 'ron' } : null;
    case 'pon': case 'chi': case 'minkan': {
      const opt = (ch[a.type] || []).find((o) => Array.isArray(a.tiles) && sameSet(o, a.tiles));
      return opt ? { type: a.type, tiles: opt.slice() } : null;
    }
    default: return null;
  }
}

// 時間切れなどで操作が決まらないときの打牌: ツモ切り。鳴いた直後は右端(種類の大きい方)の牌
export function fallbackDiscard(ch, drawn) {
  return { type: 'discard', tile: ch.discard.includes(drawn) ? drawn : ch.discard.reduce((x, y) => (kindOf(y) > kindOf(x) || (kindOf(y) === kindOf(x) && y > x) ? y : x)) };
}

// 段階2の情報の出入り口: 進行役が山とすべての手牌を知っていて、4人全員に問う。
// 局後の検証の審判(すべての牌が分かった山で、記録した操作をなぞり直す)にも使う
export class LocalIO {
  // proxy: 代走の席(段階3で切断した席)。配牌の花牌は抜かず、流局ではノーテン(手牌は誰にも開けないため)
  constructor(wall, { proxy = [] } = {}) { this.w = wall; this.proxy = new Set(proxy); }
  attach(round) { this.r = round; }
  get remaining() { return this.w.remaining; }
  doraIndicators() { return this.w.doraIndicators(); }
  uraIndicators() { return this.w.uraIndicators(); }
  id(token) { return token; }
  knows() { return true; }
  async deal() {
    const r = this.r, n = r.n, hands = r.seats.map(() => []);
    for (let i = 0; i < 3; i++) for (let j = 0; j < n; j++) {
      const s = (r.dealer + j) % n;
      for (let t = 0; t < 4; t++) hands[s].push(this.w.draw());
    }
    for (let j = 0; j < n; j++) hands[(r.dealer + j) % n].push(this.w.draw());
    return hands;
  }
  async dealFlowers(seat) { return this.proxy.has(seat) ? [] : this.r.players[seat].hand.filter(isFlower).map((t) => ({ token: t, tile: t })); }
  async draw(seat, rinshan) { return rinshan ? this.w.drawRinshan() : this.w.draw(); }
  async drawnFlower(seat, token) { return isFlower(token) ? token : null; }
  async turn(seat, { drawn, rinshan }) {
    const r = this.r, ch = turnChoices(r, seat, { drawn, rinshan });
    return r.ask(seat, { type: 'turn', drawn, choices: ch }, (a) => validTurn(ch, a), fallbackDiscard(ch, drawn));
  }
  async calls(seats, tile, from, chankan) {
    const r = this.r, chs = seats.map((s) => callChoices(r, s, tile, from, { chankan }));
    return Promise.all(seats.map((s, i) =>
      r.ask(s, { type: chankan ? 'chankan' : 'call', tile, from, choices: chs[i] }, (a) => validCall(chs[i], a), { type: 'pass' })));
  }
  async dora() { return this.w.revealDora(); }
  async ura() { return this.w.uraIndicators(); }
  async tenpai() { return this.r.players.map((p, s) => !this.proxy.has(s) && waits(toCounts(p.hand.map(kindOf))).length > 0); }
}
