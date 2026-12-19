// 端末とサーバーをつなぐ(WebSocket)。サーバーとのやり取りの形は server/src/room.js を参照。
// 切れたら自動でつなぎ直し、持っていない分のログだけを受け取り直す。送ったのにログに載ったのを
// 見届けていない通信は、つなぎ直したあとに送り直す(すでに載っていればサーバーが断るだけ)。
import { sign } from './device.js';

// onSynced: つないで(つなぎ直して)、持っていなかった分のログを受け取り、確かめ終えたとき
export function connectRoom({ url, session, device, WebSocketImpl = globalThis.WebSocket, onStatus = () => {}, onSynced = () => {}, retryMs = [500, 1000, 2000, 4000, 8000] }) {
  let ws = null, closed = false, tries = 0, authed = false;
  let nextSeq = session.view.length; // 次に受け取るログの番号
  const outbox = []; // { by, msg, sig } ログに載ったのを見届けるまで持っておく

  const open = () => {
    if (closed) return;
    authed = false;
    onStatus('connecting');
    ws = new WebSocketImpl(url);
    ws.onmessage = async (ev) => {
      let m;
      try { m = JSON.parse(typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data)); } catch { return; }
      switch (m.t) {
        case 'challenge': {
          if (m.room !== session.view.room) { onStatus('wrong-room'); ws.close(); return; }
          const sig = await sign(device, { kind: 'hello-auth', room: m.room, nonce: m.nonce });
          ws.send(JSON.stringify({ t: 'hello', pub: device.pub, sig, since: nextSeq }));
          authed = true; tries = 0;
          onStatus('open');
          for (const p of outbox) ws.send(JSON.stringify({ t: 'post', ...p }));
          return;
        }
        case 'entry': {
          const e = m.e;
          if (e.seq < nextSeq) return; // もう持っている
          nextSeq = e.seq + 1;
          if (e.by) { const i = outbox.findIndex((p) => p.by === e.by && p.msg.n === e.msg.n); if (i >= 0) outbox.splice(i, 1); }
          session.receive(e);
          return;
        }
        case 'synced': session.rx.then(() => onSynced(m.length)); return;
        case 'presence': session.setPresence?.(m.online); session.onPresence?.(m.online); return;
        case 'reject': session.onReject?.(m); return;
        default: return;
      }
    };
    ws.onclose = () => {
      onStatus('closed');
      if (closed) return;
      const wait = retryMs[Math.min(tries++, retryMs.length - 1)];
      setTimeout(open, wait);
    };
    ws.onerror = () => {};
  };
  open();

  return {
    // Session の post(by, signed) として渡す
    post(by, signed) {
      const p = { by, msg: signed.msg, sig: signed.sig };
      outbox.push(p);
      if (ws && authed && ws.readyState === 1) ws.send(JSON.stringify({ t: 'post', ...p }));
    },
    close() { closed = true; ws?.close(); },
    get connected() { return !!ws && authed && ws.readyState === 1; },
  };
}
