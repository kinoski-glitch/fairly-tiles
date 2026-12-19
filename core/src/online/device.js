// 端末の秘密と本人確認の鍵(設計書「鍵の保存と再接続」「通信の署名と、サーバーのすり替え対策」)。
//
// どちらも WebCrypto の「取り出せない鍵」として作る。不正なスクリプトが動いても、秘密そのものは持ち出せない。
// - secret: HMAC-SHA256 の鍵。局の鍵や、答えの封の乱数を「計算で」作る元。同じ材料からは何度でも同じ値になるので、
//   リロードしても局の続きを打てる
// - signKey: ECDSA P-256 の秘密鍵。送る通信すべてに署名する。公開鍵(pub)が本人確認に使う名前になる
//
// 保存(ブラウザなら IndexedDB)は store.js が受け持つ。CryptoKey はそのまま保存でき、保存しても取り出せないまま。
import { sha256 } from '@noble/hashes/sha2.js';
import { mod, q } from '../crypto.js';

const subtle = () => globalThis.crypto.subtle;
const te = new TextEncoder();

export async function createDevice() {
  const secret = await subtle().generateKey({ name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']);
  const pair = await subtle().generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  // 鍵の組を作るとき、公開鍵は常に書き出せる(秘密鍵は書き出せない)
  const pub = b64u(new Uint8Array(await subtle().exportKey('raw', pair.publicKey)));
  return { secret, signKey: pair.privateKey, pub };
}

// 端末の秘密から、用途ごとの値を計算で作る(32バイト)。label は用途を表す文字の並び(配列)
export async function derive(device, label) {
  const msg = te.encode('fairly-tiles/derive/v1\n' + JSON.stringify(label));
  return new Uint8Array(await subtle().sign('HMAC', device.secret, msg));
}

// 局の鍵の秘密(楕円曲線の数)。512ビットから作って q で割った余りにする(偏りは 2^-250 未満)
export async function roundSecret(device, matchId, roundSeq) {
  const a = await derive(device, ['round-key', matchId, roundSeq, 0]);
  const b = await derive(device, ['round-key', matchId, roundSeq, 1]);
  let x = 0n;
  for (const v of [...b].reverse()) x = (x << 8n) | BigInt(v);
  for (const v of [...a].reverse()) x = (x << 8n) | BigInt(v);
  x = mod(x);
  if (x === 0n || x >= q) throw new Error('局の鍵を作れなかった');
  return x;
}

// ---- 署名 ----
// 署名は「用途の印 + 決まった形の JSON」に対して付ける。部屋の番号も中身に入れるので、別の部屋へは使い回せない
export async function sign(device, obj) {
  const sig = await subtle().sign({ name: 'ECDSA', hash: 'SHA-256' }, device.signKey, signedBytes(obj));
  return b64u(new Uint8Array(sig));
}
const PUBS = new Map(); // 公開鍵の読み込みは重いので覚えておく
export async function verify(pub, obj, sig) {
  try {
    let key = PUBS.get(pub);
    if (!key) {
      key = await subtle().importKey('raw', fromB64u(pub), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
      PUBS.set(pub, key);
    }
    return await subtle().verify({ name: 'ECDSA', hash: 'SHA-256' }, key, fromB64u(sig), signedBytes(obj));
  } catch { return false; }
}
const signedBytes = (obj) => te.encode('fairly-tiles/msg/v1\n' + canon(obj));

// 本人確認の公開鍵から作る、人が見比べられる短い指紋(例 "3f9a-c21e-77b0")
export function fingerprint(pub) {
  const h = sha256(fromB64u(pub));
  const x = Array.from(h.slice(0, 6), (v) => v.toString(16).padStart(2, '0')).join('');
  return `${x.slice(0, 4)}-${x.slice(4, 8)}-${x.slice(8, 12)}`;
}
// 記録に使う名前(プレイヤーID): 公開鍵のハッシュの先頭16バイト
export const playerId = (pub) => b64u(sha256(fromB64u(pub)).slice(0, 16));

// ---- 決まった形の JSON(署名とハッシュ用) ----
// キーを並べ替え、数は整数だけ、undefined は書かない。同じ中身なら必ず同じ文字列になる
export function canon(v) {
  if (v === null) return 'null';
  if (typeof v === 'number') {
    if (!Number.isSafeInteger(v)) throw new Error('整数以外の数は送れない');
    return String(v);
  }
  if (typeof v === 'string' || typeof v === 'boolean') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  if (typeof v === 'object') {
    return '{' + Object.keys(v).filter((k) => v[k] !== undefined).sort()
      .map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
  }
  throw new Error('送れない値: ' + typeof v);
}

// ---- base64url ----
export function b64u(bytes) {
  let s = '';
  for (const v of bytes) s += String.fromCharCode(v);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function fromB64u(s) {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s)) throw new Error('base64url ではない');
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

// アカウントに端末をつなぐ証明(設計書「ログインの実装の細部」): 対局の本人確認の鍵で
// 「この端末をアカウント account につなぐ」に署名する。t は署名した時刻(古い証明の使い回しを防ぐ)
export const bindMessage = (account, t) => ({ kind: 'bind-device', account, t });
export async function bindProof(device, account, t = Date.now()) {
  return { pub: device.pub, t, sig: await sign(device, bindMessage(account, t)) };
}
export async function verifyBindProof(proof, account, now = Date.now(), maxAgeMs = 5 * 60000) {
  if (!proof || typeof proof.pub !== 'string' || !Number.isSafeInteger(proof.t) || typeof proof.sig !== 'string') return false;
  if (Math.abs(now - proof.t) > maxAgeMs) return false;
  try { return await verify(proof.pub, bindMessage(account, proof.t), proof.sig); } catch { return false; }
}
