// 1人のプレイヤーから見た卓の様子。届いた出来事(event)だけから組み立てる。
// 画面(表側)はこれを描くだけでよい。他人の手牌は枚数しか分からない。
import { kindOf, isRed } from '../rules/tiles.js';

export const sortTiles = (ids) => ids.slice().sort((a, b) => kindOf(a) - kindOf(b) || (isRed(a) ? 1 : 0) - (isRed(b) ? 1 : 0) || a - b);

export class TableView {
  constructor() { this.reset(); this.scores = [0, 0, 0, 0]; }

  reset() {
    this.n = 4; // 人数(三人打ちは3。配列は4人分のまま、席3を使わない)
    this.seat = 0; this.dealer = 0; this.roundWind = 0; this.roundNumber = 0; this.honba = 0; this.kyotaku = 0;
    this.doraIndicators = []; this.wallRemaining = 0;
    this.hand = []; this.drawn = null; // 自分の手牌(並べ替え済み)と、ツモった牌
    this.handCounts = [13, 13, 13, 13];
    this.drawnOf = [false, false, false, false]; // 他人がツモって、まだ切っていない牌があるか
    this.rivers = [[], [], [], []];
    this.melds = [[], [], [], []];
    this.riichi = [false, false, false, false];
    this.flowers = [[], [], [], []]; // 抜いた花牌
    this.kita = [[], [], [], []]; // 抜いた北(三人打ち)
    this.turn = null;
    this.last = null; // 直前の打牌 { seat, index }
  }

  // 席の風(0 東 1 南 2 西 3 北)と、自分から見た位置(0 自分 1 下家 2 対面 3 上家)。三人打ちは対面を空ける(上家が3)
  windOf(s) { return (s - this.dealer + this.n) % this.n; }
  relOf(s) { const r = (s - this.seat + this.n) % this.n; return this.n === 3 && r === 2 ? 3 : r; }
  get seats() { return Array.from({ length: this.n }, (_, s) => s); }

  apply(ev) {
    switch (ev.type) {
      case 'roundStart':
        this.reset();
        Object.assign(this, {
          n: ev.players ?? 4, seat: ev.seat, dealer: ev.dealer, roundWind: ev.roundWind, roundNumber: ev.roundNumber, honba: ev.honba,
          kyotaku: ev.kyotaku, scores: ev.scores.slice(), doraIndicators: ev.doraIndicators.slice(), wallRemaining: ev.wallRemaining,
        });
        this.hand = sortTiles(ev.hand);
        if (ev.flowers) this.flowers = ev.flowers.map((f) => f.slice());
        this.turn = ev.dealer;
        break;
      case 'draw':
        this.turn = ev.seat; this.wallRemaining = ev.wallRemaining;
        this.handCounts[ev.seat]++;
        if (ev.seat === this.seat) this.drawn = ev.tile; else this.drawnOf[ev.seat] = true;
        break;
      case 'discard': {
        const s = ev.seat;
        this.handCounts[s]--; this.drawnOf[s] = false;
        if (s === this.seat) {
          const all = this.drawn === null ? this.hand : [...this.hand, this.drawn];
          const i = all.indexOf(ev.tile);
          if (i >= 0) all.splice(i, 1);
          this.hand = sortTiles(all); this.drawn = null;
        }
        this.rivers[s].push({ tile: ev.tile, tsumogiri: ev.tsumogiri, riichi: ev.riichi, called: false });
        this.last = { seat: s, index: this.rivers[s].length - 1 };
        this.turn = s;
        break;
      }
      case 'call': {
        const s = ev.seat;
        const fromHand = ev.call === 'kakan' ? [ev.added] : ev.tiles.filter((id) => id !== ev.called || ev.call === 'ankan');
        this.handCounts[s] -= fromHand.length;
        if (s === this.seat) {
          const all = this.drawn === null ? this.hand.slice() : [...this.hand, this.drawn];
          for (const id of fromHand) { const i = all.indexOf(id); if (i >= 0) all.splice(i, 1); }
          this.hand = sortTiles(all); this.drawn = null;
        } else this.drawnOf[s] = false;
        if (ev.call === 'kakan') {
          const m = this.melds[s].find((x) => x.call === 'pon' && x.called === ev.called);
          if (m) { m.call = 'kakan'; m.tiles = ev.tiles.slice(); m.added = ev.added; }
        } else this.melds[s].push({ call: ev.call, tiles: ev.tiles.slice(), called: ev.called, from: ev.from });
        if (ev.from !== null && ev.call !== 'kakan') {
          const r = this.rivers[ev.from].at(-1);
          if (r) r.called = true;
          this.last = null;
        }
        this.turn = s;
        break;
      }
      case 'flower': {
        const s = ev.seat;
        this.flowers[s].push(ev.tile); this.handCounts[s]--;
        if (s === this.seat) { if (this.drawn === ev.tile) this.drawn = null; else this.hand = this.hand.filter((id) => id !== ev.tile); }
        else this.drawnOf[s] = false;
        break;
      }
      case 'kita': {
        const s = ev.seat;
        this.kita[s].push(ev.tile); this.handCounts[s]--;
        if (s === this.seat) {
          const all = this.drawn === null ? this.hand.slice() : [...this.hand, this.drawn];
          const i = all.indexOf(ev.tile);
          if (i >= 0) all.splice(i, 1);
          this.hand = sortTiles(all); this.drawn = null;
        } else this.drawnOf[s] = false;
        break;
      }
      case 'dora': this.doraIndicators.push(ev.indicator); break;
      case 'riichi': this.riichi[ev.seat] = true; this.scores = ev.scores.slice(); this.kyotaku = ev.kyotaku; break;
      case 'agari': case 'ryuukyoku': this.scores = ev.scores.slice(); this.kyotaku = ev.kyotaku; this.turn = null; break;
      case 'matchEnd': this.scores = ev.scores.slice(); break;
    }
  }
}
