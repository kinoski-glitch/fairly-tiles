// ログ: サーバーが通信に通し番号を付けて、全員に同じ順番で配る記録(設計書「全員が同じ卓を動かす」)。
//
// ログの1件(entry) = { seq, t, by, msg, sig }
//   seq: 通し番号(0から)   t: サーバーの受付時刻(ミリ秒。表示用で、ゲームの判断には使わない)
//   by:  送り手の本人確認の公開鍵。サーバー自身の知らせ(応答なしなど)は null
//   msg: 送り手が署名した中身 { room, n, prev: { at, h }, kind, body }
//        n: 送り手ごとの通し番号(1から)。同じ通信を2回載せられないようにする
//        prev: 送り手がそれまでに受け取ったログの要約。at 件目までのハッシュの連鎖が h
//   sig: msg への署名
//
// ハッシュの連鎖: h[0] = 部屋の番号から作る値、h[k+1] = SHA-256(h[k] と k 件目)。
// 通信に入っている prev.h が、受け取った側の連鎖と食い違えば、サーバーが人によって違うログを見せている。
import { sha256 } from '@noble/hashes/sha2.js';
import { canon, sign, verify, b64u, fromB64u } from './device.js';

const te = new TextEncoder();
export const PROTOCOL = 1;

export const genesis = (room) => b64u(sha256(te.encode('fairly-tiles/log/v1\n' + room)));
export function chainNext(h, entry) {
  const head = fromB64u(h), body = te.encode(canon({ seq: entry.seq, t: entry.t, by: entry.by, msg: entry.msg, sig: entry.sig ?? null }));
  const buf = new Uint8Array(head.length + body.length); buf.set(head); buf.set(body, head.length);
  return b64u(sha256(buf));
}

// 送る通信を作る(署名付き)。view はそれまでに受け取ったログ。
// n(送り手ごとの通し番号)は、まだログに載っていない送信もあるときは呼び出し側が数えて渡す
export async function seal(device, view, kind, body, n = view.nextN(device.pub)) {
  const msg = { room: view.room, n, prev: { at: view.length, h: view.head }, kind, body };
  return { msg, sig: await sign(device, msg) };
}

export class LogError extends Error {
  constructor(message, entry) { super(message); this.entry = entry; }
}

// 受け取ったログを確かめながら積む。署名・送り手ごとの通し番号・ハッシュの連鎖のどれかがおかしければ LogError
export class LogView {
  constructor(room) {
    this.room = room;
    this.entries = [];
    this.hashes = [genesis(room)];
    this.lastN = new Map(); // 送り手 → 最後の n
  }
  get length() { return this.entries.length; }
  get head() { return this.hashes[this.entries.length]; }
  nextN(pub) { return (this.lastN.get(pub) ?? 0) + 1; }

  async append(entry) {
    if (entry.seq !== this.entries.length) throw new LogError(`通し番号が飛んだ(${this.entries.length} のはずが ${entry.seq})`, entry);
    if (entry.by !== null) {
      const m = entry.msg;
      if (!m || m.room !== this.room) throw new LogError('別の部屋の通信', entry);
      if (!(await verify(entry.by, m, entry.sig))) throw new LogError('署名が正しくない', entry);
      if (m.n !== this.nextN(entry.by)) throw new LogError('送り手の通し番号が合わない(同じ通信の使い回しなど)', entry);
      const at = m.prev?.at;
      if (!Number.isSafeInteger(at) || at < 0 || at > entry.seq || m.prev.h !== this.hashes[at]) {
        throw new LogError('ログの要約が食い違う(サーバーが人によって違うログを見せている)', entry);
      }
      this.lastN.set(entry.by, m.n);
    } else if (entry.sig !== undefined && entry.sig !== null) throw new LogError('サーバーの知らせに署名がある', entry);
    const h = chainNext(this.head, entry);
    this.entries.push(entry);
    this.hashes.push(h);
    return entry;
  }
}
