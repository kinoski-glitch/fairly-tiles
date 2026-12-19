// ランダム戦の待合室(設計書「ランダム戦の実装の細部」)。
// 待合室のサーバー(server/src/lobby.js)と端末の両方で使う決まりと、端末の側のつなぎ方。
//
// 端末とのやり取り(JSON):
//   サーバー → 端末: { t: 'challenge', lobby, nonce }     つないだ直後。本人確認の問い
//                    { t: 'ready' }                       本人確認ができた(並べる)
//                    { t: 'waiting', count, need }        待っている人数(並んでいる間)
//                    { t: 'matched', room, matchId }      卓ができた。部屋の番号
//                    { t: 'error', reason }
//   端末 → サーバー: { t: 'hello', pub, sig }             問いへの署名(端末の対局の鍵。アカウントにつないだもの)
//                    { t: 'join' } / { t: 'leave' }       並ぶ・抜ける
import { sign, verify } from './device.js';
import { DEFAULT_GAME_RULES, SANMA_RULES } from '../game/match.js';

export const LOBBIES = Object.freeze({ p4: 4, p3: 3 });
// 待合室ごとのルール(東風戦・持ち時間5秒+20秒・追加ルールなし)
export function lobbyRules(lobby) {
  const base = { ...DEFAULT_GAME_RULES, length: 'tonpuu', timeLimit: { base: 5, bank: 20 } };
  return LOBBIES[lobby] === 3 ? { ...base, ...SANMA_RULES } : base;
}
export const lobbyAuth = (lobby, nonce) => ({ kind: 'lobby-auth', lobby, nonce });
export const verifyLobbyHello = (lobby, nonce, m) => typeof m?.pub === 'string' && typeof m.sig === 'string' && verify(m.pub, lobbyAuth(lobby, nonce), m.sig);

/**
 * 待合室につなぐ。つながったら自動で並ぶ。
 * onWaiting(count, need)、onMatched({ room, matchId })、onError(理由)。返り値の close() で抜ける
 */
export function connectLobby({ url, lobby, device, WebSocketImpl = globalThis.WebSocket, onWaiting = () => {}, onMatched = () => {}, onError = () => {}, retryMs = [1000, 2000, 4000] }) {
  let ws = null, closed = false, tries = 0;
  const open = () => {
    if (closed) return;
    ws = new WebSocketImpl(url);
    ws.onmessage = async (ev) => {
      let m;
      try { m = JSON.parse(typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data)); } catch { return; }
      switch (m.t) {
        case 'challenge':
          if (m.lobby !== lobby) { onError('待合室が違う'); return; }
          ws.send(JSON.stringify({ t: 'hello', pub: device.pub, sig: await sign(device, lobbyAuth(lobby, m.nonce)) }));
          return;
        case 'ready': tries = 0; ws.send('{"t":"join"}'); return;
        case 'waiting': onWaiting(m.count, m.need); return;
        case 'matched': closed = true; ws.close(); onMatched({ room: m.room, matchId: m.matchId }); return;
        case 'error': closed = true; ws.close(); onError(m.reason); return;
        default: return;
      }
    };
    ws.onclose = (ev) => {
      if (closed) return;
      // ログインしていない・端末がつながっていないなどで断られた(サーバーが理由を付けて閉じる)
      if (ev?.code === 4001) { closed = true; onError(ev.reason || '入れませんでした'); return; }
      setTimeout(open, retryMs[Math.min(tries++, retryMs.length - 1)]);
    };
    ws.onerror = () => {};
  };
  open();
  return { close() { if (closed) return; closed = true; try { ws?.send('{"t":"leave"}'); } catch { /* 切れている */ } ws?.close(); } };
}
