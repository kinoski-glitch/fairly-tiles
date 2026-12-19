// 牌山。段階2は暗号用乱数で並べただけの山。段階3で同じ形の暗号の山に差し替える。
//
// 並び(N枚。花牌なし136、花牌4枚なら140、8枚なら144): 先頭から配牌とツモに使い、最後の14枚が王牌。
//   最後の5枚: 裏ドラ表示牌
//   その前の5枚: ドラ表示牌(1枚目は最初から表、カンのたびに次をめくる)
//   その前の4枚: 補充用(嶺上牌)。カン・花牌の補充は、ドラ表示牌に近い方から取る
// 補充のたびに、ツモれる山の最後が1枚手前になる(王牌を常に14枚に保つ)。
// 三人打ちは108枚(萬子の2〜8を抜いたもの。SANMA_TILES)。並びの決まりは同じ。
import { randomPermutation } from '../random.js';
import { SANMA_TILES, playersOf } from '../rules/tiles.js';

export const DEAD_WALL = 14;
const SANMA_SET = new Set(SANMA_TILES);

// ルールに合った山の牌(番号の一覧)
export const wallTiles = (rules) => (playersOf(rules) === 3 ? SANMA_TILES : Array.from({ length: 136 + (rules?.flowers || 0) }, (_, i) => i));
// 暗号用乱数で混ぜた山
export const shuffledWall = (rules) => { const t = wallTiles(rules); return new LocalWall(randomPermutation(t.length).map((i) => t[i])); };

export class LocalWall {
  constructor(order = randomPermutation(136)) {
    const n = order.length;
    const ok = n === 108 ? order.every((x) => SANMA_SET.has(x)) : [136, 140, 144].includes(n) && order.every((x) => x >= 0 && x < n);
    if (!ok || new Set(order).size !== n) throw new Error('山は136・140・144枚(三人打ちは108枚)の並び');
    this.tiles = order;
    this.size = n;
    this.next = 0; // 次にツモる位置
    this.liveEnd = n - DEAD_WALL; // ツモれる山の終わり(この位置は含まない)
    this.replaced = 0; // 補充した枚数
    this.doraShown = 1;
  }
  get remaining() { return Math.max(0, this.liveEnd - this.next); }
  draw() {
    if (this.remaining <= 0) throw new Error('山が残っていない');
    return this.tiles[this.next++];
  }
  // カン・花牌の補充
  drawRinshan() {
    const at = this.size - 11 - this.replaced;
    if (at < this.next) throw new Error('補充する牌が残っていない');
    this.replaced++;
    this.liveEnd--;
    return this.tiles[at];
  }
  revealDora() {
    if (this.doraShown >= 5) throw new Error('ドラ表示牌は5枚まで');
    return this.tiles[this.size - 10 + this.doraShown++];
  }
  doraIndicators() { return Array.from({ length: this.doraShown }, (_, i) => this.tiles[this.size - 10 + i]); }
  uraIndicators() { return Array.from({ length: this.doraShown }, (_, i) => this.tiles[this.size - 5 + i]); }
}
