// 牌譜(設計書「段階7: 牌譜の再生」)。局後の検証(table.js の referee の capture)で記録したものから、
// k 番目の出来事のときの卓の様子と山を作る。画面はこれを描くだけでよい。
//
// 牌譜の形: { v: 1, n: 人数, params, order: 開けた山, events: 席ごとの出来事の列, walls: 出来事ごとの山の位置 }
// 出来事は全員に同じ順で届くので、events[s][k] はどの席でも同じ瞬間(ツモの牌は、ツモった本人の列にだけ入っている)
import { TableView } from '../game/view.js';
import { DEAD_WALL } from '../game/wall.js';

// 席ごとの見え方(TableView)を、出来事 0..k まで進めて作る
export function viewsAt(rp, k) {
  return rp.events.map((list) => {
    const v = new TableView();
    for (let i = 0; i <= k && i < list.length; i++) v.apply(list[i]);
    v.started = true;
    return v;
  });
}

// k 番目の出来事のときの山。
//   live: この先ツモる牌(山の順。先頭が次にツモる牌)
//   rinshan: 嶺上牌(カン・花牌・北の補充で、この順に取る)
//   dora / ura: ドラ表示牌と裏ドラ表示牌(5枚ずつ)。shown はめくったドラの枚数
export function wallAt(rp, k) {
  const w = rp.walls[k], o = rp.order, size = o.length;
  const rinshan = [];
  for (let p = size - 11 - w.replaced; p >= w.liveEnd && p >= w.next && rinshan.length < DEAD_WALL; p--) rinshan.push(o[p]);
  return {
    live: o.slice(w.next, w.liveEnd),
    rinshan,
    dora: Array.from({ length: 5 }, (_, i) => o[size - 10 + i]),
    ura: Array.from({ length: 5 }, (_, i) => o[size - 5 + i]),
    shown: w.doraShown,
  };
}

// k 番目の出来事。ツモは、ツモった本人の列から取る(牌が入っている)
export function eventAt(rp, k) {
  const ev = rp.events[0][k];
  return ev.type === 'draw' ? rp.events[ev.seat][k] : ev;
}
