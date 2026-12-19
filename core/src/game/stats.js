// プレイヤーごとの集計(和了率・放銃率・立直率・副露率・平均和了点・ドラ・役の回数など)。
// 局の結果(Round の戻り値・agari / ryuukyoku の出来事)だけから数える。数え方は docs/design.md「部屋の成績表」
export function emptyStats() {
  return {
    rounds: 0, agari: 0, tsumo: 0, houjuu: 0, riichi: 0, furo: 0,
    agariPoints: 0, houjuuPoints: 0, dora: 0, ryuukyoku: 0, tenpai: 0, yakitori: 0, chips: 0,
    ranks: [0, 0, 0, 0], yaku: {},
  };
}

// 1局分を4人の集計に足す
export function addRound(stats, res) {
  const n = stats.length; // 人数
  for (let s = 0; s < n; s++) {
    const x = stats[s];
    x.rounds++;
    if (res.riichi?.[s]) x.riichi++;
    if (res.open?.[s]) x.furo++;
    if (res.chips) x.chips += res.chips[s];
  }
  if (res.type === 'agari') {
    const dealtIn = new Set();
    for (const w of res.wins) {
      const x = stats[w.seat], r = w.result;
      x.agari++;
      if (w.from === null) x.tsumo++;
      else { dealtIn.add(w.from); stats[w.from].houjuuPoints += r.total; }
      x.agariPoints += r.total; // 本場・供託を含まない手の点数
      x.dora += r.dora.dora + r.dora.aka + r.dora.ura + (r.dora.nuki || 0);
      for (const y of r.yaku) x.yaku[y.name] = (x.yaku[y.name] || 0) + 1;
    }
    for (const s of dealtIn) stats[s].houjuu++;
  } else if (res.reason === '荒牌平局' && res.tenpai) {
    for (let s = 0; s < n; s++) { stats[s].ryuukyoku++; if (res.tenpai[s]) stats[s].tenpai++; }
  }
}

export function mergeStats(a, b) {
  const out = emptyStats();
  for (const k of Object.keys(out)) {
    if (k === 'ranks') out.ranks = out.ranks.map((_, i) => (a.ranks?.[i] || 0) + (b.ranks?.[i] || 0));
    else if (k === 'yaku') for (const src of [a.yaku || {}, b.yaku || {}]) for (const [n, c] of Object.entries(src)) out.yaku[n] = (out.yaku[n] || 0) + c;
    else out[k] = (a[k] || 0) + (b[k] || 0);
  }
  return out;
}

// 割合と平均。分母が0なら null(画面では「—」)
export function rates(x) {
  const div = (a, b, digits = 3) => (b ? Math.round((a / b) * 10 ** digits) / 10 ** digits : null);
  const games = x.ranks.reduce((s, n) => s + n, 0);
  return {
    games,
    avgRank: div(x.ranks.reduce((s, n, i) => s + n * (i + 1), 0), games, 2),
    agariRate: div(x.agari, x.rounds), tsumoRate: div(x.tsumo, x.agari), houjuuRate: div(x.houjuu, x.rounds),
    riichiRate: div(x.riichi, x.rounds), furoRate: div(x.furo, x.rounds),
    avgAgari: div(x.agariPoints, x.agari, 0), avgHoujuu: div(x.houjuuPoints, x.houjuu, 0),
    avgDora: div(x.dora, x.agari, 2), tenpaiRate: div(x.tenpai, x.ryuukyoku),
  };
}
