// ランダム戦の戦績(設計書「ランダム戦の実装の細部」): 卓の参加者が送った結果(result)をまとめ、戦績に入れる中身を作る。
// 全員分そろって中身が一致したら入れる。そろわないまま時間切れなら、届いた分が2人以上で一致していれば入れる。
// 食い違いがあれば入れない(改造した端末でしか起きない)。
import { canon } from '../../core/src/online/device.js';

const strip = ({ matchId, tag, ...rest }) => canon(rest);

/**
 * table: 卓の知らせ { matchId, lobby, players: [{ pub }] }。results: Map(公開鍵 → result の中身)。timeout: 時間切れのとき true
 * 返り値: { status: 'wait' | 'record' | 'conflict', record? }
 *   record: { matchId, lobby, aborted: 切断で中断した人の公開鍵の一覧 | null, players: [{ pub, rank, points, tenths, drops }] }
 */
export function tallyResults(table, results, { timeout = false } = {}) {
  const pubs = table.players.map((p) => p.pub);
  const bodies = [...results.entries()].filter(([pub, b]) => pubs.includes(pub) && b?.matchId === table.matchId).map(([, b]) => b);
  if (!bodies.length) return { status: 'wait' };
  const first = strip(bodies[0]);
  if (bodies.some((b) => strip(b) !== first)) return { status: 'conflict' };
  if (bodies.length < pubs.length && !(timeout && bodies.length >= 2)) return { status: 'wait' };
  const b = bodies[0];
  if (Array.isArray(b.aborted)) {
    // 中断: 対局数には入れず、切断した人(席の番号は場決めの前の並び = 卓の知らせの順)の切断の回数だけ
    return { status: 'record', record: { matchId: table.matchId, lobby: table.lobby, aborted: b.aborted.map((s) => b.seats?.[s] ?? null).filter(Boolean), players: [] } };
  }
  if (!Array.isArray(b.seats) || b.seats.length !== pubs.length || !b.seats.every((p) => pubs.includes(p))) return { status: 'conflict' };
  return {
    status: 'record',
    record: {
      matchId: table.matchId, lobby: table.lobby, aborted: null,
      players: b.players.map((p) => ({ pub: b.seats[p.seat], rank: p.rank, points: p.points, tenths: p.tenths, drops: b.drops?.[p.seat] ?? 0 })),
    },
  };
}
