// 場決め(設計書「場決め」): 東南西北の4枚(三人打ちは東南西の3枚)を、牌山と同じ方式で全員が混ぜ、入室順に1枚ずつ引く。
// 引いた風がその人の席で、東を引いた人が起家。1人でも正しく混ぜれば、誰がどの風を引くかは偏らない。
//
// 通信(入室順の4人が送る。局の番号 r は付かない):
//   seatkey     場決め用の鍵の公開部分と、秘密を持っている証明
//   seatshuffle 入室順に1人ずつ、4枚を混ぜ直した山と証明
//   seatsecret  場決め用の秘密(公開して、4枚を全員で開ける)
import { Deck } from './deck.js';
import { roundSecret } from './device.js';

export const WIND_TILES = [108, 112, 116, 120]; // 東南西北(各1枚目の牌の番号)

/**
 * device: この端末(の席)の秘密。players: 入室順の参加者(4人か3人)の公開鍵。inbox: 送り手の公開鍵で待つ Mailbox(Session.pubMailbox())
 * send: 通信を送る(この端末の席の分)。matchId: 対局の番号
 * 返り値: seats(席の順 = 東南西北の公開鍵)と winds(入室順の i 人目が引いた風。0 東 〜 3 北)
 */
export async function drawSeats({ device, players, inbox, send, matchId }) {
  const me = players.indexOf(device.pub);
  const n = players.length, all = players.map((_, i) => i);
  const x = await roundSecret(device, matchId, 'seat');
  const deck = new Deck({ ctx: `${matchId}/seat`, tiles: WIND_TILES.slice(0, n), members: all, seat: me, x });
  if (me >= 0) send('seatkey', deck.keyMsg());
  for (let i = 0; i < n; i++) deck.addKey(i, await inbox.take(players[i], 'seatkey'));
  for (let i = 0; i < n; i++) {
    if (i === me && !inbox.find(players[i], 'seatshuffle')) send('seatshuffle', deck.shuffleMsg());
    deck.addShuffle(i, await inbox.take(players[i], 'seatshuffle'));
  }
  if (me >= 0) send('seatsecret', deck.secretMsg());
  for (let i = 0; i < n; i++) deck.addSecret(i, await inbox.take(players[i], 'seatsecret'));
  const order = deck.openAll();
  const winds = order.map((t) => WIND_TILES.indexOf(t));
  const seats = all.map((w) => players[winds.indexOf(w)]);
  return { seats, winds };
}
