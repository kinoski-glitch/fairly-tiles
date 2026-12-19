// 受け取った通信の置き場。進行役が「席 s の、種類 kind の、条件に合う通信」を待って取り出す。
//
// 通信はログの順に積む。各通信にはログの位置(seq)が付いている。
// 局の打ち切り(切断の票がそろった): その局の通信のうち、打ち切りの位置より後のものは使わない。
// 進行役は「打ち切りより前の通信」だけで進められるところまで進み、それより後の通信が必要になったところで
// RoundCut で止まる。ログの順番だけで決まるので、全員が同じところで止まる(設計書「切断と復帰」)。

export class RoundCut extends Error {
  constructor(r, info) { super(`${r + 1}局目は打ち切り`); this.r = r; this.info = info; }
}

export class Mailbox {
  constructor() {
    this.items = []; // まだ取り出されていない通信 { seat, kind, body, seq }
    this.waiters = [];
    this.cuts = new Map(); // 局 → 打ち切りの情報 { seq, ... }
    this.cutListeners = new Map(); // 局 → 打ち切りを知らせる先
    this.hooks = []; // 積むたびに(待ち手に渡す前に)呼ぶ関数。切断の票を数えるのに使う
  }
  usable(item, r) {
    if (r === undefined) return true;
    const c = this.cuts.get(r);
    return !c || item.seq < c.seq;
  }
  static matches(it, seat, kind, pred) { return (seat === null || it.seat === seat) && it.kind === kind && pred(it.body, it); }

  push(item) {
    for (const h of this.hooks.slice()) h(item);
    for (const w of this.waiters.filter((x) => x.peek && x.match(item) && this.usable(item, x.r))) {
      this.waiters.splice(this.waiters.indexOf(w), 1); w.resolve(w.item ? item : item.body);
    }
    const i = this.waiters.findIndex((x) => !x.peek && x.match(item) && this.usable(item, x.r));
    if (i >= 0) { const [w] = this.waiters.splice(i, 1); w.resolve(w.item ? item : item.body); } else this.items.push(item);
  }

  // 積んである中から探す(取り出さない)。seat が null なら誰からでも
  find(seat, kind, pred = () => true, r) {
    return this.items.find((it) => Mailbox.matches(it, seat, kind, pred) && this.usable(it, r));
  }
  // 取り出す。r(局の番号)を渡すと、その局が打ち切られたら RoundCut で止まる
  take(seat, kind, pred = () => true, r, { item = false } = {}) {
    const i = this.items.findIndex((it) => Mailbox.matches(it, seat, kind, pred) && this.usable(it, r));
    if (i >= 0) { const it = this.items.splice(i, 1)[0]; return Promise.resolve(item ? it : it.body); }
    if (r !== undefined && this.cuts.has(r)) return Promise.reject(new RoundCut(r, this.cuts.get(r)));
    return new Promise((resolve, reject) => this.waiters.push({ match: (it) => Mailbox.matches(it, seat, kind, pred), resolve, reject, r, item, seat, kind, since: Date.now() }));
  }
  // 取り出さずに、条件に合う最初の通信を待つ
  peek(seat, kind, pred = () => true, r, { item = false } = {}) {
    const it = this.find(seat, kind, pred, r);
    if (it) return Promise.resolve(item ? it : it.body);
    if (r !== undefined && this.cuts.has(r)) return Promise.reject(new RoundCut(r, this.cuts.get(r)));
    return new Promise((resolve, reject) => this.waiters.push({ match: (x) => Mailbox.matches(x, seat, kind, pred), resolve, reject, r, item, peek: true, seat, kind, since: Date.now() }));
  }

  // 局 r を、ログの位置 info.seq で打ち切る。待っている取り出しは RoundCut で止める
  cut(r, info) {
    if (this.cuts.has(r)) return;
    this.cuts.set(r, info);
    for (const w of this.waiters.filter((x) => x.r === r)) { this.waiters.splice(this.waiters.indexOf(w), 1); w.reject(new RoundCut(r, info)); }
    for (const f of this.cutListeners.get(r) || []) f(new RoundCut(r, info));
    this.cutListeners.delete(r);
  }
  // 局 r が打ち切られたら RoundCut で終わる約束(画面への問いと競わせるのに使う)
  whenCut(r) {
    return new Promise((_, reject) => {
      if (this.cuts.has(r)) return reject(new RoundCut(r, this.cuts.get(r)));
      if (!this.cutListeners.has(r)) this.cutListeners.set(r, []);
      this.cutListeners.get(r).push(reject);
    });
  }
  // 積むたびに呼ぶ関数を足す。すでに積んである分(取り出し済みは除く)にもすぐ呼ぶ
  addHook(fn) {
    for (const it of this.items.slice()) fn(it);
    this.hooks.push(fn);
    return () => { const i = this.hooks.indexOf(fn); if (i >= 0) this.hooks.splice(i, 1); };
  }
  // いま待っている相手(画面の「○○さんを待っています」用)
  waiting() { return this.waiters.map((w) => ({ seat: w.seat, kind: w.kind, since: w.since })); }
}
