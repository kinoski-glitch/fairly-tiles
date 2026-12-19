// 牌譜の再生(設計書「段階7: 牌譜の再生」)。アドレスは /?replay=<部屋の番号>&m=<対局>&r=<局>(どちらも1から)。
// 部屋の記録を受け取り、この端末の中で検証し直して(検証のページと同じ部品)、検証OKの局を1手ずつ再生する。
// 卓の描き方は main.js のものをそのまま使い、この画面は「どの席の見え方を、何手目まで」描くかを決めるだけ。
// 名前は利用者が入力した文字なので、すべて textContent で表示する(HTML として解釈しない)
import { fetchRoomLog, verifyRoomLog } from '../../core/src/online/verify.js';
import { viewsAt, wallAt, eventAt } from '../../core/src/online/replay.js';
import { kindOf, isRed, numOf, suitOf, isFlower, FLOWER_NAMES, FLOWER_BASE } from '../../core/src/rules/tiles.js';

const ROOM = /^[A-Za-z0-9_-]{22}$/;
const WIND = ['東', '南', '西', '北'];
const KANJI = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];
const CALL = { chi: 'チー', pon: 'ポン', minkan: 'カン(大明槓)', ankan: 'カン(暗槓)', kakan: 'カン(加槓)' };
// 自動再生の速さ(設計書「自動再生の速さ」): [ツモの間, ほかの出来事の間](ミリ秒)。1 がいちばんゆっくり
const SPEEDS = [[380, 820], [190, 410], [95, 205]];
const SPEED_KEY = 'ft.replaySpeed';

// アドレスの ?replay=… を読む。部屋の番号の形でなければ null
export function replayFromUrl() {
  const q = new URLSearchParams(location.search);
  const room = q.get('replay');
  if (!room || !ROOM.test(room)) return null;
  const num = (k) => { const v = Number(q.get(k)); return Number.isInteger(v) && v >= 1 ? v : null; };
  return { room, m: num('m'), r: num('r') };
}
export const replayUrl = (room, m, r) => `/?replay=${room}` + (m ? `&m=${m}` : '') + (m && r ? `&r=${r}` : '');

// 牌の名前(説明の文に使う。例「赤五萬」「中」)
export function tileName(id) {
  if (isFlower(id)) return FLOWER_NAMES[id - FLOWER_BASE];
  const k = kindOf(id);
  if (k >= 27) return ['東', '南', '西', '北', '白', '發', '中'][k - 27];
  return (isRed(id) ? '赤' : '') + KANJI[numOf(k) - 1] + ['萬', '筒', '索'][suitOf(k)];
}

/**
 * d: main.js から渡す部品
 *   el, tileEl, showOverlay, hideOverlay, overlayOpen, showResult(ev, opts), setBadge,
 *   setTable({ view, names, icons, open })  卓に描く見え方(open: 席ごとの表にした手牌。null なら裏)
 */
export function createReplay(d) {
  const { el } = d;
  let room = null;
  let matches = []; // 検証した対局。局は検証が進むたびに増える
  let status = ''; // 検証の進み具合
  let cur = null; // 再生中の局: { mr, row, rp, k, seat, open, names, icons }
  let timer = null;
  let refreshList = null; // 局の一覧を出しているときの描き直し
  // 自動再生の速さ(0〜2)。この端末に覚えておく(保存できない環境でも、その場では選べる)
  let speed = 0;
  try { const v = Number(localStorage.getItem(SPEED_KEY)); if (Number.isInteger(v) && v >= 0 && v < SPEEDS.length) speed = v; } catch { /* 保存できない環境 */ }

  // ---- 操作の部品(卓の左と右) ----
  const bar = el('div'); bar.id = 'replay'; bar.hidden = true;
  const info = el('div', null, 'rp-info');
  const cap = el('div', null, 'rp-cap'); cap.setAttribute('aria-live', 'polite');
  const count = el('div', '', 'rp-count'), text = el('div', '');
  cap.append(count, text);
  const button = (label, run, cls) => { const b = el('button', label, cls); b.type = 'button'; b.addEventListener('click', run); return b; };
  const seatBtn = button('', () => { if (!cur) return; cur.seat = (cur.seat + 1) % cur.rp.n; show(cur.k); }, 'wide');
  const openBtn = button('', () => { if (!cur) return; cur.open = !cur.open; show(cur.k); }, 'wide');
  const menu = el('div', null, 'rp-menu');
  menu.append(seatBtn, openBtn, button('山を見る', () => showWall()), button('局の一覧', () => showList()));
  info.append(cap, menu);
  const steps = el('div', null, 'rp-steps');
  const first = button('最初', () => { stopAuto(); show(0); });
  const prev = button('前', () => { stopAuto(); show(cur.k - 1); });
  const next = button('次', () => { stopAuto(); show(cur.k + 1, { result: true }); }, 'next');
  const last = button('最後', () => { stopAuto(); show(cur.rp.walls.length - 1, { result: true }); });
  const auto = button('自動再生', () => toggleAuto());
  // 速さ: 押すたびに 1→2→3→1。再生中なら次の1手から変わる
  const speedBtn = button('', () => { speed = (speed + 1) % SPEEDS.length; syncSpeed(); try { localStorage.setItem(SPEED_KEY, String(speed)); } catch { /* 保存できない環境 */ } });
  const syncSpeed = () => {
    speedBtn.textContent = `速さ ${speed + 1}`;
    speedBtn.setAttribute('aria-label', `自動再生の速さ ${speed + 1}(3段階。押すと変わる)`);
  };
  syncSpeed();
  first.setAttribute('aria-label', '最初の出来事へ'); prev.setAttribute('aria-label', '1手戻る');
  next.setAttribute('aria-label', '1手進む'); last.setAttribute('aria-label', '最後の出来事へ');
  // 最初と最後は1行に並べる(右の列が手牌の帯にかからないように)
  const ends = el('div', null, 'rp-ends');
  ends.append(first, last);
  steps.append(ends, prev, next, auto, speedBtn);
  bar.append(info, steps);

  // ---- 1手ずつ ----
  const lastOf = () => cur.rp.walls.length - 1;
  function show(k, { result = false } = {}) {
    if (!cur) return;
    const end = lastOf();
    k = Math.max(0, Math.min(end, k));
    cur.k = k;
    const views = viewsAt(cur.rp, k);
    const open = cur.open ? views.map((v, s) => (s === cur.seat ? null : { hand: v.hand, drawn: v.drawn })) : null;
    d.setTable({ view: views[cur.seat], names: cur.names, icons: cur.icons, open });
    count.textContent = `${k + 1} / ${end + 1}手`;
    text.textContent = describe(views[cur.seat], eventAt(cur.rp, k));
    seatBtn.textContent = `視点: ${cur.names[cur.seat]}`;
    openBtn.textContent = cur.open ? '手牌: 全員を表に' : '手牌: その人の目線';
    openBtn.setAttribute('aria-pressed', String(cur.open));
    first.disabled = prev.disabled = k === 0;
    next.disabled = last.disabled = false; // 最後の出来事で「次」を押すと、結果をもう一度出す
    if (result && k === end) { stopAuto(); d.showResult(eventAt(cur.rp, k), { voice: false, next: '閉じる' }); }
  }

  // 今の出来事を文にする(例「南家 たろう: 打 五萬 リーチ」)。目線のときは、ほかの人のツモの牌は書かない
  function describe(v, ev) {
    const names = cur.names;
    const who = (s) => `${WIND[v.windOf(s)]}家 ${names[s]}`;
    const see = (s) => cur.open || s === cur.seat;
    switch (ev.type) {
      case 'roundStart': return `${WIND[ev.roundWind]}${ev.roundNumber + 1}局 ${ev.honba}本場。配牌(親: ${names[ev.dealer]})`;
      case 'draw': return `${who(ev.seat)}: ${ev.rinshan ? '嶺上牌を' : ''}ツモ${see(ev.seat) && ev.tile !== null ? ' ' + tileName(ev.tile) : ''}`;
      case 'discard': return `${who(ev.seat)}: 打 ${tileName(ev.tile)}${ev.tsumogiri ? '(ツモ切り)' : ''}${ev.riichi ? ' リーチ' : ''}`;
      case 'riichi': return `${who(ev.seat)}: リーチ成立(供託 ${ev.kyotaku}本)`;
      case 'call': return `${who(ev.seat)}: ${CALL[ev.call]} ${ev.tiles.map(tileName).join('・')}${ev.from !== null && ev.call !== 'kakan' ? `(${names[ev.from]}から)` : ''}`;
      case 'flower': return `${who(ev.seat)}: 花牌を抜く ${tileName(ev.tile)}`;
      case 'kita': return `${who(ev.seat)}: 北を抜く`;
      case 'dora': return `新しいドラ表示牌 ${tileName(ev.indicator)}`;
      case 'agari': return ev.wins.map((w) => `${who(w.seat)}: ${w.from === null ? 'ツモ' : `ロン(${names[w.from]}から)`} ${w.result.total}点`).join('・');
      case 'ryuukyoku': return `流局(${ev.reason})`;
      default: return '';
    }
  }

  // 自動再生: ツモは短く、ほかは少し長く間を置く。最後まで行ったら止まる
  function toggleAuto() {
    if (timer) { stopAuto(); return; }
    if (cur.k >= lastOf()) show(0);
    auto.textContent = '止める'; auto.setAttribute('aria-pressed', 'true');
    const tick = () => {
      const ev = cur.rp.events[0][cur.k + 1];
      const [drawMs, otherMs] = SPEEDS[speed];
      timer = setTimeout(() => { show(cur.k + 1, { result: true }); if (timer && cur.k < lastOf()) tick(); else stopAuto(); }, ev?.type === 'draw' ? drawMs : otherMs);
    };
    tick();
  }
  function stopAuto() {
    if (timer) clearTimeout(timer);
    timer = null; auto.textContent = '自動再生'; auto.setAttribute('aria-pressed', 'false');
  }

  // パソコン: ← → で1手、Home End で最初と最後、空白で自動再生
  document.addEventListener('keydown', (e) => {
    if (!cur || d.overlayOpen() || e.altKey || e.ctrlKey || e.metaKey) return;
    const keys = { ArrowRight: () => next.click(), ArrowLeft: () => { if (!prev.disabled) prev.click(); }, Home: () => first.click(), End: () => last.click(), ' ': () => auto.click() };
    if (keys[e.key]) { e.preventDefault(); keys[e.key](); }
  });

  // ---- 局を開く ----
  function open(mr, row) {
    stopAuto();
    const same = cur?.mr === mr;
    cur = {
      mr, row, rp: row.replay, k: 0, seat: same ? cur.seat : 0, open: cur ? cur.open : true,
      names: mr.players.map((p) => p.name), icons: mr.players.map((p) => p.icon),
    };
    history.replaceState(null, '', replayUrl(room, mr.n, row.n));
    refreshList = null; d.hideOverlay();
    bar.hidden = false;
    d.setBadge(`牌譜の再生・対局${mr.n}の${row.n}局目(検証OK)`);
    show(0);
  }

  // ---- 局の一覧 ----
  const roundLabel = (row) => `${row.n}局目 ${row.label.replace(/ 0本場$/, '')}`;
  const withNames = (s, mr) => String(s || '').replace(/席 ?(\d)/g, (all, i) => mr.players?.[i]?.name ?? all);
  function showList() {
    stopAuto();
    d.showOverlay((card, close) => {
      const fill = () => {
        card.replaceChildren();
        card.append(el('h2', '牌譜の再生'));
        card.append(el('div', '部屋の記録を受け取り、この端末の中で全局を検証し直します。検証OKの局は、1手ずつ再生できます。局が終わって全員の秘密が公開されたので、全員の手牌と山の並びも見られます。', 'who'));
        const st = el('div', status, 'who rp-status'); st.setAttribute('aria-live', 'polite');
        card.append(st);
        for (const mr of matches) {
          card.append(el('h3', matches.length > 1 ? `対局${mr.n}` : '対局'));
          if (mr.seats) card.append(el('div', '場決め: ' + withNames(mr.seats.join('・'), mr), 'who'));
          const list = el('div', null, 'rp-rounds');
          for (const row of mr.rounds) {
            if (row.replay) {
              const b = button('', () => { close(); open(mr, row); }, 'rp-round');
              if (cur?.row === row) b.setAttribute('aria-current', 'true');
              b.append(el('b', roundLabel(row)), el('span', '検証OK', 'ok'), el('span', withNames(row.result, mr)));
              list.append(b);
            } else {
              const mark = row.ok === false ? '検証NG' : '検証なし';
              list.append(el('div', `${roundLabel(row)} ${mark}: ${withNames(row.ok === false ? row.reason : row.result, mr)}(再生できません)`, 'who'));
            }
          }
          card.append(list);
        }
        const r = el('div', null, 'row');
        r.append(button('はじめの画面へ', () => { location.href = '/'; }, 'sub'));
        if (cur) r.append(button('再生に戻る', () => { refreshList = null; close(); }));
        card.append(r);
      };
      refreshList = fill;
      fill();
    });
  }

  // ---- 山を見る ----
  function showWall() {
    if (!cur) return;
    stopAuto();
    const w = wallAt(cur.rp, cur.k);
    d.showOverlay((card, close) => {
      card.append(el('h2', `山(${cur.k + 1}手目の時点)`));
      card.append(el('div', '局が終わって全員の秘密が公開されたので、山の並びを開けられるようになりました。対局中は、誰も(サーバーも)この並びを知りませんでした。', 'who'));
      // marks: 牌の前に置く文字の印(色だけで区別しない)
      const tiles = (list, marks = {}) => {
        const box = el('div', null, 'tiles');
        list.forEach((id, i) => {
          if (i && i % 10 === 0) box.append(el('span', null, 'gap'));
          if (marks[i]) box.append(el('span', marks[i], 'rp-mark'));
          box.append(d.tileEl(id, 22));
        });
        return box;
      };
      card.append(el('h3', `この先にツモる牌(残り${w.live.length}枚。左から順に)`));
      card.append(w.live.length ? tiles(w.live, { 0: '次' }) : el('div', 'もうありません', 'who'));
      card.append(el('h3', '王牌'));
      card.append(el('div', '嶺上牌(カン・花牌・北の補充で、左から順に取る)', 'who'), tiles(w.rinshan));
      card.append(el('div', `ドラ表示牌(めくったのは左の${w.shown}枚)`, 'who'), tiles(w.dora, w.shown < 5 ? { [w.shown]: 'まだ' } : {}));
      card.append(el('div', '裏ドラ表示牌(リーチして和了したとき、めくったドラ表示牌と同じ枚数を左から使う)', 'who'), tiles(w.ura));
      const r = el('div', null, 'row');
      r.append(button('閉じる', close));
      card.append(r);
    });
  }

  // ---- 始める ----
  async function start(target) {
    room = target.room;
    d.stage.insertBefore(bar, d.stage.querySelector('#overlay')); // 結果や一覧の画面(#overlay)の下に置く
    d.toggles.prepend(button('局の一覧', () => showList(), 'toggle'), button('閉じる', () => { location.href = '/'; }, 'toggle'));
    d.setBadge('牌譜の再生');
    const refresh = () => refreshList?.();
    status = '部屋の記録を受け取っています…';
    showList();
    let opened = false;
    const want = (mr, row) => target.m && target.r && mr.n === target.m && row.n === target.r;
    try {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const entries = await fetchRoomLog({ wsUrl: `${proto}//${location.host}/api/rooms/${room}/ws`, room });
      if (!entries.length) { status = 'この部屋には記録がありません(リンクを確かめてください)'; refresh(); return; }
      status = `記録 ${entries.length}件を受け取りました。検証しています…`; refresh();
      let done = 0;
      const rep = await verifyRoomLog(entries, {
        replay: true,
        onRound: (row, mr) => {
          if (!matches.includes(mr)) matches.push(mr);
          status = `検証しています…(${++done}局)`;
          if (!opened && want(mr, row)) {
            opened = true;
            if (row.replay) open(mr, row);
            else status += `。対局${mr.n}の${row.n}局目は検証OKでないので、再生できません`;
          }
          refresh();
        },
      });
      matches = rep.matches;
      status = rep.ok ? `検証が終わりました。すべて検証OK(${done}局)` : `検証が終わりました(${done}局)。${rep.problems.join('。')}`;
      if (target.m && target.r && !opened) status += `。指定された局(対局${target.m}の${target.r}局目)は見つかりませんでした`;
      refresh();
    } catch (e) {
      status = '検証できませんでした: ' + (e?.message || e);
      refresh();
    }
  }

  return { start };
}
