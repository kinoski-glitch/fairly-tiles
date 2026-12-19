// 部屋の成績表。終局ごとの記録を集め、合計を出し、CSV に書き出す。
import { UMA_LABEL } from './match.js';
import { emptyStats, mergeStats, rates } from './stats.js';

const WIND = ['東', '南', '西', '北'];

// 終局の出来事(matchEnd)から、1対局分の記録を作る。names は席ごとの名前
export function makeRecord(end, names, endedAt = new Date()) {
  return {
    endedAt: endedAt.toISOString(),
    sanma: end.results.length === 3,
    length: end.rules.length,
    uma: end.rules.uma,
    players: end.results.map((r) => ({
      name: names[r.seat],
      seat: WIND[(r.seat - end.firstDealer + end.results.length) % end.results.length], // 起家から見た席
      rank: r.rank + 1, points: r.points, score: r.score,
      stats: end.stats?.[r.seat] ?? emptyStats(),
    })),
  };
}

// プレイヤーごとの合計(成績の合計の高い順)。集計(stats)と割合(rates)も付ける
export function totals(records) {
  const by = new Map();
  // 同じ人は、見分け(id。オンラインでは本人確認の公開鍵)か、なければ名前でまとめる。名前は最後の対局のもの
  for (const rec of records) for (const p of rec.players) {
    const key = p.id ?? p.name;
    const t = by.get(key) || { name: p.name, games: 0, total: 0, stats: emptyStats() };
    t.name = p.name;
    t.games++; t.total = Math.round((t.total + p.score) * 10) / 10;
    // 古い記録には集計がないので、順位だけ数える
    const st = { ...emptyStats(), ...(p.stats || {}), ranks: [0, 0, 0, 0] };
    st.ranks[p.rank - 1] = 1;
    t.stats = mergeStats(t.stats, st);
    by.set(key, t);
  }
  return [...by.values()].map((t) => ({ ...t, ...rates(t.stats), ranks: t.stats.ranks })).sort((a, b) => b.total - a.total);
}

// CSV の1つの値。必ず " で囲み、" は二重にする。
// 名前など文字の値は、表計算ソフトで式として動かないよう = + - @ などで始まるとき先頭に ' を付ける
export function csvField(v) {
  let s = String(v ?? '');
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}

const LENGTH_LABEL = { hanchan: '半荘', tonpuu: '東風' };
const pad = (n) => String(n).padStart(2, '0');
// 終了日時は端末の時刻で「2026-11-03 15:41」の形にする
export function localTime(iso) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// 1行に「1対局 × 1人」
export function toCsv(records) {
  const rows = [['対局番号', '終了日時', 'ルール', 'ウマ', '名前', '席', '順位', '素点', '成績',
    '局数', '和了', 'ツモ', '放銃', '立直', '副露', '和了点', '放銃点', 'ドラ', '荒牌平局', '流局時聴牌', '焼き鳥', 'チップ']];
  records.forEach((rec, i) => {
    for (const p of rec.players) {
      const x = { ...emptyStats(), ...(p.stats || {}) };
      rows.push([rec.n ?? i + 1, localTime(rec.endedAt), (rec.sanma ? '三人打ち ' : '') + (LENGTH_LABEL[rec.length] ?? rec.length), UMA_LABEL[rec.uma] ?? rec.uma, p.name, p.seat, p.rank, p.points, p.score,
        x.rounds, x.agari, x.tsumo, x.houjuu, x.riichi, x.furo, x.agariPoints, x.houjuuPoints, x.dora, x.ryuukyoku, x.tenpai, x.yakitori, x.chips]);
    }
  });
  return rows.map((r) => r.map(csvField).join(',')).join('\r\n') + '\r\n';
}

// 役の回数: 1行に「1対局 × 1人 × 1役」
export function yakuCsv(records) {
  const rows = [['対局番号', '名前', '役', '回数']];
  records.forEach((rec, i) => {
    for (const p of rec.players) for (const [name, n] of Object.entries(p.stats?.yaku || {})) rows.push([rec.n ?? i + 1, p.name, name, n]);
  });
  return rows.map((r) => r.map(csvField).join(',')).join('\r\n') + '\r\n';
}
