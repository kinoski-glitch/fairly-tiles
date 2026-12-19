// 卓とプレイヤーをつなぐ通信路(同じ端末の中)。
// やり取りは必ず JSON の文字列を経由させ、通信の形式だけでつながることを保証する。
// 段階3では、同じ形のまま WebSocket に置き換える。
export function createLocalLink() {
  let handler = null;
  const inbox = []; // プレイヤー側の受け取り口が用意される前に届いた分
  const pending = new Map();
  let nextId = 1;
  const toClient = (obj) => {
    const json = JSON.stringify(obj);
    queueMicrotask(() => { const m = JSON.parse(json); if (handler) handler(m); else inbox.push(m); });
  };
  const host = {
    notify(ev) { toClient({ t: 'event', ev }); },
    // timeoutMs を過ぎたら問いを取り消し({ t: 'cancel', id } を送る)、null を返す
    ask(req, { timeoutMs = 0 } = {}) {
      const id = nextId++;
      return new Promise((resolve) => {
        let timer = null;
        pending.set(id, (action) => { if (timer) clearTimeout(timer); resolve(action); });
        toClient({ t: 'ask', id, ...req });
        if (timeoutMs > 0) {
          timer = setTimeout(() => {
            if (!pending.has(id)) return;
            pending.delete(id);
            toClient({ t: 'cancel', id });
            resolve(null);
          }, timeoutMs);
        }
      });
    },
  };
  const client = {
    onMessage(fn) { handler = fn; for (const m of inbox.splice(0)) fn(m); },
    send(msg) {
      const m = JSON.parse(JSON.stringify(msg));
      if (m.t !== 'answer' || !pending.has(m.id)) return; // 古い問いへの答えは捨てる
      const resolve = pending.get(m.id); pending.delete(m.id);
      queueMicrotask(() => resolve(m.action));
    },
  };
  return { host, client };
}
