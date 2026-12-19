// 端末の側でログを受け取り、確かめて、席ごとの受け取り口(Mailbox)に配る。送る通信には署名を付ける。
// 1台の端末で複数の席(自分と、部屋を作った人の端末で動く CPU)を受け持てる。
import { LogView, seal } from './log.js';
import { Mailbox } from './mailbox.js';

// 通信の見分け: 種類・局・その局の中の番号(持ち分の用途、問いの番号、手番の番号など)。
// 同じ人が同じ見分けの通信を2回送ることはない。読み直し(リロード)のときは、ログにもうある通信を送らない
export function msgKey(kind, body) {
  const b = body || {};
  return `${kind}|${b.r ?? ''}|${b.tag ?? b.q ?? b.turn ?? b.i ?? ''}`;
}

// 部屋の出来事の通信(対局をまたいで部屋全体で読む)。ほかの通信は対局ごとの区切りの中で読む(設計書「友達部屋の仕上げ」)
export const ROOM_KINDS = new Set(['join', 'start', 'result']);

// 1つの対局の通信の受け取り口(区切り)。席は対局ごとに決まる
export class Channel {
  constructor(epoch) {
    this.epoch = epoch;
    this.seats = new Map(); // 本人確認の公開鍵 → 席
    this.boxes = new Map(); // 席 → Mailbox(この端末が受け持つ席)
    this.items = []; // この区切りに届いた通信すべて { by, kind, body, seq }(席が決まる前の分や、あとから作った受け取り口にも渡せるように)
    this.pubBoxes = new Set(); // 席が決まる前の通信(場決めなど)用の受け取り口。seat の代わりに送り手の公開鍵で待つ
  }
  // 席を決める(場決めのあと)。それまでに届いていた分も、決まった席の通信として配り直す
  setSeats(pubs) {
    const fresh = pubs.filter((p) => !this.seats.has(p));
    pubs.forEach((p, s) => this.seats.set(p, s));
    for (const it of this.items) if (fresh.includes(it.by)) this.dispatch(it);
  }
  mailbox(seat) {
    let m = this.boxes.get(seat);
    if (!m) {
      this.boxes.set(seat, (m = new Mailbox()));
      for (const it of this.items) { const s = this.seats.get(it.by); if (s !== undefined) m.push({ seat: s, kind: it.kind, body: it.body, seq: it.seq }); }
    }
    return m;
  }
  // 送り手の公開鍵で待つ受け取り口(使う人ごとに1つ。取り出すと、その受け取り口からだけ消える)
  pubMailbox() {
    const m = new Mailbox();
    for (const it of this.items) m.push({ seat: it.by, kind: it.kind, body: it.body, seq: it.seq });
    this.pubBoxes.add(m);
    return m;
  }
  push(it) {
    this.items.push(it);
    for (const box of this.pubBoxes) box.push({ seat: it.by, kind: it.kind, body: it.body, seq: it.seq });
    this.dispatch(it);
  }
  dispatch(it) {
    const seat = this.seats.get(it.by);
    if (seat === undefined) return;
    const item = { seat, kind: it.kind, body: it.body, seq: it.seq };
    for (const box of this.boxes.values()) box.push(item);
  }
}

export class Session {
  /** room: 部屋の番号。post(by, signed): サーバーへ送る(by は送り手の公開鍵) */
  constructor({ room, post, onError = () => {}, onNotice = () => {} }) {
    this.view = new LogView(room);
    Object.assign(this, { post, onError, onNotice });
    this.channels = [new Channel(0)]; // 対局ごとの区切り。いまの区切りは最後のもの
    this.online = null; // サーバーが知らせる、いまつながっている人(公開鍵の集まり)。まだ知らされていなければ null
    this.offlineSince = new Map(); // 公開鍵 → つながっていないと分かった時刻(この端末の時計。切断の票を出すかどうかだけに使う)
    this.keys = new Map(); // 公開鍵 → ログにある(か、送った)通信の見分けの集まり
    this.assigned = new Map(); // 公開鍵 → 最後に付けた送り手ごとの通し番号
    this.tx = Promise.resolve();
    this.rx = Promise.resolve();
    this.failed = null;
  }
  get epoch() { return this.channels.length - 1; }
  channel(epoch = this.epoch) { return this.channels[epoch]; }
  // 次の対局の区切りを始める(正しい開始の通信を読んだときに、onEntry の中から呼ぶ。その通信から先が新しい区切り)
  newEpoch() { this.channels.push(new Channel(this.channels.length)); return this.epoch; }
  // いまの区切りの受け取り口(対局が1つだけのときの使い方)
  get seats() { return this.channel().seats; }
  setSeats(pubs) { this.channel().setSeats(pubs); }
  mailbox(seat) { return this.channel().mailbox(seat); }
  pubMailbox() { return this.channel().pubMailbox(); }
  // サーバーが知らせる接続状況
  setPresence(online) {
    const now = Date.now(), set = new Set(online);
    for (const p of set) this.offlineSince.delete(p);
    for (const p of this.seats.keys()) if (!set.has(p) && !this.offlineSince.has(p)) this.offlineSince.set(p, now);
    this.online = set;
  }
  // つながっていない時間(ミリ秒)。つながっている、またはまだ分からなければ 0
  offlineFor(pub) {
    if (!this.online || this.online.has(pub)) return 0;
    if (!this.offlineSince.has(pub)) this.offlineSince.set(pub, Date.now());
    return Date.now() - this.offlineSince.get(pub);
  }
  // 送り直さないための見分け。部屋の出来事は部屋全体で、ほかは対局の区切りごとに分ける
  static key(kind, body, epoch) { return (ROOM_KINDS.has(kind) ? 'room' : epoch) + '|' + msgKey(kind, body); }
  // サーバーから届いた1件。届いた順に確かめる
  receive(entry) {
    this.rx = this.rx.then(async () => {
      if (this.failed) return;
      try { await this.view.append(entry); } catch (e) { this.failed = e; this.onError(e); return; }
      this.onEntry?.(entry); // 開始の通信なら、ここで新しい区切りが始まる
      if (entry.by === null) { this.onNotice(entry); return; }
      this.keysOf(entry.by).add(Session.key(entry.msg.kind, entry.msg.body, this.epoch));
      this.channel().push({ by: entry.by, kind: entry.msg.kind, body: entry.msg.body, seq: entry.seq });
    });
    return this.rx;
  }
  keysOf(pub) {
    let k = this.keys.get(pub);
    if (!k) this.keys.set(pub, (k = new Set()));
    return k;
  }
  // 席の送り口。送った順に署名してサーバーへ送る。読み直しのときは、もうログに載っている通信を送らない。
  // epoch: この送り口を使う対局の区切り(省略するといまの区切り)
  sender(device, epoch = this.epoch) {
    return (kind, body) => {
      const key = Session.key(kind, body, epoch);
      this.tx = this.tx.then(async () => {
        const keys = this.keysOf(device.pub);
        if (keys.has(key)) return;
        keys.add(key);
        const n = Math.max(this.view.lastN.get(device.pub) ?? 0, this.assigned.get(device.pub) ?? 0) + 1;
        this.assigned.set(device.pub, n);
        await this.post(device.pub, await seal(device, this.view, kind, body, n));
      }).catch((e) => { this.failed ??= e; this.onError(e); });
    };
  }
}

// 中継だけをする、メモリの中のサーバー(テストと、1台で遊ぶとき用)。
// 通し番号を付け、JSON を1回通して、受け取り手に届いた順に配る。
// 本物のサーバーと同じく、送り手ごとの通し番号が合わない通信は載せない
export function createLocalRelay(room) {
  const entries = [], subs = new Set(), lastN = new Map();
  return {
    room, entries,
    subscribe(fn) { subs.add(fn); for (const e of entries) fn(e); return () => subs.delete(fn); },
    async post(by, signed) {
      if (signed?.msg?.n !== (lastN.get(by) ?? 0) + 1) return;
      lastN.set(by, signed.msg.n);
      const e = JSON.parse(JSON.stringify({ seq: entries.length, t: Date.now(), by, msg: signed.msg, sig: signed.sig }));
      entries.push(e);
      for (const fn of subs) queueMicrotask(() => fn(e));
    },
    notice(body, kind = 'notice') {
      const e = { seq: entries.length, t: Date.now(), by: null, msg: { room, kind, body } };
      entries.push(e);
      for (const fn of subs) queueMicrotask(() => fn(e));
    },
  };
}
