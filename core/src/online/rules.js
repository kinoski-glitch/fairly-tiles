// 部屋の開始の通信に入っているルールを、決まった項目・決まった値だけ受け付ける。
// 全員(と、あとから検証する人)が同じ計算をするので、全員が同じルールで打つ。
import { DEFAULT_GAME_RULES, UMA, UMA3, SANMA_RULES } from '../game/match.js';

const pickOf = (v, list, d) => (list.includes(v) ? v : d);
export function sanitizeRules(r = {}) {
  const D = DEFAULT_GAME_RULES;
  const chips = r.chips && typeof r.chips === 'object' ? Object.fromEntries(['ura', 'ippatsu', 'aka', 'flower', 'yakuman']
    .filter((k) => Number.isInteger(r.chips[k]) && r.chips[k] > 0 && r.chips[k] <= 10).map((k) => [k, r.chips[k]])) : null;
  const tl = r.timeLimit && typeof r.timeLimit === 'object' ? r.timeLimit : null;
  const okTime = tl && [[5, 10], [5, 20], [10, 30]].some(([b, k]) => tl.base === b && tl.bank === k);
  // 三人打ち: 35000点持ち40000点返し・ウマは3人用・花牌なし(設計書「三人打ち」)
  const sanma = r.players === 3;
  const base = sanma ? { ...D, ...SANMA_RULES } : D;
  return {
    ...base,
    length: pickOf(r.length, ['hanchan', 'tonpuu'], D.length),
    uma: sanma ? pickOf(r.uma, Object.keys(UMA3), SANMA_RULES.uma) : pickOf(r.uma, Object.keys(UMA), D.uma),
    southNoRotate: r.southNoRotate === true,
    ryanhanShibari: r.ryanhanShibari === true,
    yakitori: pickOf(r.yakitori, [0, 5, 10, 20], 0),
    flowers: sanma ? 0 : pickOf(r.flowers, [0, 4, 8], 0),
    flowerSeatBonus: !sanma && r.flowerSeatBonus === true,
    chips: chips && Object.keys(chips).length ? chips : false,
    timeLimit: okTime ? { base: tl.base, bank: tl.bank } : null,
  };
}
