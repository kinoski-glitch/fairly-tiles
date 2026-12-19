// 端末の秘密の保存。ブラウザでは IndexedDB に CryptoKey をそのまま入れる(入れても取り出せない鍵のまま)。
// テストや Node ではメモリに置く。
import { createDevice } from './device.js';

export function memoryStore() {
  const m = new Map();
  return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); }, del: async (k) => { m.delete(k); } };
}

export function idbStore(dbName = 'fairly-tiles', storeName = 'keys') {
  const open = () => new Promise((resolve, reject) => {
    const req = indexedDB.open(dbName, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(storeName);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const tx = async (mode, fn) => {
    const db = await open();
    try {
      return await new Promise((resolve, reject) => {
        const t = db.transaction(storeName, mode), r = fn(t.objectStore(storeName));
        t.oncomplete = () => resolve(r?.result);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      });
    } finally { db.close(); }
  };
  return {
    get: (k) => tx('readonly', (s) => s.get(k)),
    set: (k, v) => tx('readwrite', (s) => s.put(v, k)),
    del: (k) => tx('readwrite', (s) => s.delete(k)),
  };
}

// 保存してある端末の秘密を読む。なければ作って保存する
export async function loadDevice(store, name = 'device') {
  let d = await store.get(name);
  if (!d) { d = await createDevice(); await store.set(name, d); }
  return d;
}
