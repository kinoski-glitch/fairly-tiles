// CPU のプレイヤー。人と同じ通信の形式だけで卓とつながり、自分に届いた出来事だけから手を考える。
// 強さは控えめ: 向聴数(あと何枚で聴牌か)と受け入れ枚数で打牌を選び、役牌だけポンし、
// 聴牌したらリーチする。リーチを受けて手が遠いときは、リーチした人の捨て牌(現物)を優先して切る。
import { kindOf, isRed, isYaochu, isHonor, isDragon, doraOf, EAST } from '../rules/tiles.js';
// 三人打ちでは萬子の2〜8(種類1〜7)がない
const absent = (n, k) => n === 3 && k >= 1 && k <= 7;
import { toCounts, shanten } from '../rules/agari.js';

export function attachCpu(client) {
  const st = { seat: 0, n: 4, hand: [], melds: [], visible: new Array(34).fill(0), dora: [], riichi: new Set(), rivers: [[], [], [], []], dealer: 0, roundWind: 0 };

  const see = (id) => { st.visible[kindOf(id)]++; };
  const remove = (id) => { const i = st.hand.indexOf(id); if (i >= 0) st.hand.splice(i, 1); };

  function onEvent(ev) {
    switch (ev.type) {
      case 'roundStart':
        Object.assign(st, { seat: ev.seat, n: ev.players ?? 4, hand: ev.hand.slice(), melds: [], visible: new Array(34).fill(0), dora: [], riichi: new Set(), rivers: [[], [], [], []], dealer: ev.dealer, roundWind: ev.roundWind });
        for (const d of ev.doraIndicators) { see(d); st.dora.push(doraOf(kindOf(d), st.n === 3)); }
        break;
      case 'draw': if (ev.seat === st.seat && ev.tile !== null) st.hand.push(ev.tile); break;
      case 'discard':
        see(ev.tile); st.rivers[ev.seat].push(kindOf(ev.tile));
        if (ev.seat === st.seat) remove(ev.tile);
        break;
      case 'call':
        if (ev.seat === st.seat) {
          if (ev.call === 'kakan') remove(ev.added);
          else for (const id of ev.tiles) if (id !== ev.called) remove(id);
          st.melds.push(ev);
        } else if (ev.call === 'kakan') see(ev.added);
        else for (const id of ev.tiles) if (id !== ev.called) see(id);
        break;
      case 'flower': if (ev.seat === st.seat) remove(ev.tile); break;
      case 'kita': if (ev.seat === st.seat) remove(ev.tile); else see(ev.tile); break;
      case 'dora': see(ev.indicator); st.dora.push(doraOf(kindOf(ev.indicator), st.n === 3)); break;
      case 'riichi': st.riichi.add(ev.seat); break;
    }
  }

  const yakuhai = (k) => isDragon(k) || k === EAST + st.roundWind || k === EAST + (st.seat - st.dealer + st.n) % st.n;
  const unseen = (k, c) => (absent(st.n, k) ? 0 : Math.max(0, 4 - st.visible[k] - c[k]));

  // 受け入れ: 引くと向聴数が下がる牌の、見えていない枚数の合計
  function ukeire(c, s) {
    let n = 0;
    for (let k = 0; k < 34; k++) {
      if (c[k] >= 4 || !near(c, k)) continue;
      c[k]++; if (shanten(c) < s) n += unseen(k, c) + 0; c[k]--;
    }
    return n;
  }

  function chooseDiscard(cands) {
    const c = toCounts(st.hand.map(kindOf));
    const danger = [...st.riichi].filter((s) => s !== st.seat);
    let best = null;
    const tried = new Set();
    for (const id of cands) {
      const k = kindOf(id);
      // 同じ種類なら赤ドラは残す
      const key = k * 2 + (isRed(id) ? 1 : 0);
      if (tried.has(key) || (isRed(id) && cands.some((x) => kindOf(x) === k && !isRed(x)))) continue;
      tried.add(key);
      c[k]--;
      const s = shanten(c);
      const u = ukeire(c, s);
      c[k]++;
      const safe = danger.length && danger.every((d) => st.rivers[d].includes(k)) ? 1 : 0;
      const keep = (st.dora.includes(k) ? 4 : 0) + (isRed(id) ? 4 : 0) + (isHonor(k) ? (yakuhai(k) && c[k] >= 2 ? 3 : 0) : isYaochu(k) ? 1 : 2);
      const score = { id, s, u, safe, keep };
      if (!best || better(score, best, danger.length > 0)) best = score;
    }
    return best;
  }

  function better(a, b, defend) {
    // リーチを受けて自分の手が遠ければ(2向聴以上)、現物を最優先
    if (defend && Math.min(a.s, b.s) >= 2 && a.safe !== b.safe) return a.safe > b.safe;
    if (a.s !== b.s) return a.s < b.s;
    if (a.u !== b.u) return a.u > b.u;
    return a.keep < b.keep;
  }

  function onTurn(msg) {
    const ch = msg.choices;
    if (ch.tsumo) return { type: 'tsumo' };
    if (ch.kyuushu) return { type: 'kyuushu' };
    if (ch.kita?.length) return { type: 'kita' }; // 北はいつも抜く
    const c = toCounts(st.hand.map(kindOf));
    const now = Math.min(...ch.discard.map((id) => { c[kindOf(id)]--; const s = shanten(c); c[kindOf(id)]++; return s; }));
    for (const k of ch.kakan) return { type: 'kakan', kind: k };
    for (const k of ch.ankan) {
      c[k] -= 4; const s = shanten(c); c[k] += 4;
      if (s <= now) return { type: 'ankan', kind: k };
    }
    if (ch.discard.length === 1) return { type: 'discard', tile: ch.discard[0] };
    const best = chooseDiscard(ch.discard);
    return { type: 'discard', tile: best.id, riichi: ch.riichi.includes(best.id) };
  }

  function onCall(msg) {
    const ch = msg.choices;
    if (ch.ron) return { type: 'ron' };
    const k = kindOf(msg.tile);
    const c = toCounts(st.hand.map(kindOf));
    const now = shanten(c);
    const hasYaku = st.melds.some((m) => m.call !== 'chi' && yakuhai(kindOf(m.tiles[0])));
    const after = (used) => {
      const d = c.slice(); for (const id of used) d[kindOf(id)]--;
      let s = 99; for (let x = 0; x < 34; x++) if (d[x]) { d[x]--; s = Math.min(s, shanten(d)); d[x]++; }
      return s;
    };
    for (const o of ch.pon) if ((yakuhai(k) || hasYaku) && after(o) < now) return { type: 'pon', tiles: o };
    if (hasYaku) for (const o of ch.chi) if (after(o) < now) return { type: 'chi', tiles: o };
    return { type: 'pass' };
  }

  client.onMessage((m) => {
    if (m.t === 'event') onEvent(m.ev);
    else if (m.t === 'ask') {
      const action = m.type === 'turn' ? onTurn(m) : onCall(m);
      client.send({ t: 'answer', id: m.id, action });
    }
  });
  return st;
}

// 受け入れを数える牌は、手の牌の近く(同じ色で2つ以内、字牌は同じ牌)だけに絞る
function near(c, k) {
  if (k >= 27) return c[k] > 0;
  const lo = k - (k % 9), hi = lo + 8;
  for (let x = Math.max(lo, k - 2); x <= Math.min(hi, k + 2); x++) if (c[x]) return true;
  return false;
}
