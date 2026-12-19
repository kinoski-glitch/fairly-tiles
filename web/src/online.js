// オンラインの部屋(段階3・4)。部屋を作る・招待リンクで入る・空き席を CPU で埋める・開始・対局・続けて対局・部屋の成績表。
// 暗号と進行役は core/ の部品だけを使い、この画面は表示と操作だけを受け持つ(鍵には触れない)。
//
// 部屋の中の出来事もすべてログに載る(読み方は core/src/online/roomstate.js):
//   join   { name, icon, voice, cpu }   入室。最初に入った人が部屋を作った人(開始する人)
//   start  { matchId, tag, players, rules, firstDealer, draw }   開始(部屋を作った人だけが送れる)。players は入室順の参加者の公開鍵
//   result { matchId, tag, seats, ... } 終局の結果(参加した人の端末が送る)。全員の結果が一致したものが部屋の成績表に載る
// 開始の通信から先が、その対局の区切り。席と起家は、開始のあとに全員で場決めをして決める。
import { loadDevice, idbStore, memoryStore, Session, connectRoom, fingerprint, ProtocolError, MatchAborted, b64u, sanitizeRules, RoomState, playRoomMatch, bindProof, connectLobby, LOBBIES, cleanName as cleanName0 } from '../../core/src/online/index.js';
import { createLocalLink, attachCpu } from '../../core/src/game/index.js';
import { randomInt, randomBytes } from '../../core/src/random.js';
import { iconEl, iconIndex } from './icons.js';
const CPU_ICONS = [20, 6, 23]; // CPU のアイコン(猫・雀・兎)

// つながっていない状態がこれだけ続いたら、切断の票を送る(設計書「切断と復帰」)。
// 通しの確認用に、端末の保存領域の ft.dropAfterMs で短くできる(票は残りの全員がそろわないと決まらないので、1台だけ短くしても誰かを切断にはできない)
const DROP_AFTER_MS = (() => { try { const v = Number(localStorage.getItem('ft.dropAfterMs')); return v >= 3000 ? v : 120000; } catch { return 120000; } })();
export const cleanName = cleanName0;
export const roomFromHash = () => (/^#[A-Za-z0-9_-]{22}$/.test(location.hash) ? location.hash.slice(1) : null);

export function createOnline(d) {
  let keyStore;
  try { keyStore = idbStore(); } catch { keyStore = memoryStore(); }
  let cur = null;
  let wakeLock = null;

  async function keepAwake() {
    try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { wakeLock = null; }
  }
  document.addEventListener('visibilitychange', () => { if (cur?.playing && document.visibilityState === 'visible') keepAwake(); });

  async function createRoom() {
    let room;
    try {
      const res = await fetch('/api/rooms', { method: 'POST' });
      ({ room } = await res.json());
    } catch { d.toast('部屋を作れませんでした。通信を確かめてください'); return; }
    history.replaceState(null, '', '#' + room);
    return enter(room);
  }

  function leave() {
    if (!cur) return;
    cur.closed = true;
    cur.ctl?.abort();
    if (cur.waitTimer) clearInterval(cur.waitTimer);
    d.setWait(null);
    cur.conn?.close();
    try { wakeLock?.release(); } catch { /* なし */ }
    cur = null;
  }

  async function enter(room) {
    leave();
    let device;
    try { device = await loadDevice(keyStore, 'device'); } catch { d.toast('この端末では鍵を保存できません(プライベートブラウズなど)'); return; }
    // state: 部屋の出来事(全員が同じ規則で読む)。playing: この端末で進めている対局。busy: これから進める対局の数
    const st = { room, device, state: new RoomState(), online: new Set(), status: 'connecting', synced: false, playing: null, busy: 0, queue: Promise.resolve(), note: null, closed: false };
    cur = st;
    st.session = new Session({
      room,
      post: (by, s) => st.conn.post(by, s),
      onError: (e) => { if (!st.closed) d.fatal('ログの確かめで問題が見つかりました: ' + e.message); },
    });
    st.session.onEntry = (e) => onEntry(st, e);
    st.session.onPresence = (online) => { st.online = new Set(online); refresh(st); };
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    st.conn = connectRoom({
      url: `${proto}//${location.host}/api/rooms/${room}/ws`, session: st.session, device,
      onStatus: (s) => { st.status = s; refresh(st); },
      onSynced: () => { if (!st.synced) { st.synced = true; afterSync(st); } },
    });
    showRoom(st);
  }
  const me = (st) => st.device.pub;
  const isHost = (st) => st.state.host === me(st);
  // 部屋の画面を出しているときだけ描き直す(対局中や終局の画面の上には出さない)
  const refresh = (st) => { if (st.roomShown && !st.playing && !st.closed) showRoom(st); };

  function onEntry(st, e) {
    const kind = st.state.apply(e);
    if (kind === 'start') {
      const m = st.state.current;
      m.epoch = st.session.newEpoch(); // ここから先がこの対局の区切り
      if (st.synced) schedule(st, m);
    } else if (kind) refresh(st);
  }

  async function afterSync(st) {
    const mine = st.state.joins.get(me(st));
    if (!mine && !st.state.table) {
      st.session.sender(st.device)('join', { name: cleanName(d.settings.name, 'あなた'), icon: iconIndex(d.settings.icon), voice: d.myVoice() ?? null, cpu: false });
    } else if (st.state.table && mine && mine.voice === null && d.myVoice() != null) {
      // ランダム戦: 名前とアイコンは卓の知らせのもの。声だけを知らせる
      st.session.sender(st.device)('join', { voice: d.myVoice() });
    }
    // 読み直し: 最後の対局に参加していて、まだ結果を送っていなければ、続きから打つ(終わっていれば結果を送る)
    const m = st.state.current;
    if (m && m.start.players.includes(me(st)) && !m.results.has(me(st))) schedule(st, m);
    else showRoom(st);
  }

  // 対局は1つずつ、届いた順に進める(前の対局が終わってから次の対局)
  function schedule(st, m) {
    st.busy++;
    st.queue = st.queue.then(() => play(st, m)).catch(() => {}).finally(() => { st.busy--; refresh(st); });
  }

  // ---- 部屋の画面 ----
  function showRoom(st) {
    if (st.playing || st.closed || cur !== st) return;
    st.roomShown = true;
    d.showOverlay((card, close) => {
      st.closeRoom = () => { st.roomShown = false; close(); };
      if (st.state.table) return randomRoom(st, card, close);
      card.append(d.el('h2', 'オンラインの部屋'));
      const status = { connecting: 'サーバーにつないでいます…', open: st.synced ? 'つながっています' : 'ログを受け取っています…', closed: '切れました。つなぎ直しています…', 'wrong-room': '部屋の番号が合いません' }[st.status] || '';
      card.append(d.el('div', status, 'who'));
      if (st.note) card.append(d.el('div', st.note, 'note'));
      // 招待リンク
      const link = `${location.origin}/#${st.room}`;
      const linkRow = d.el('div', null, 'row');
      const input = document.createElement('input'); input.readOnly = true; input.value = link; input.className = 'link'; input.setAttribute('aria-label', '招待リンク');
      const copy = d.el('button', '招待リンクをコピー', 'sub'); copy.type = 'button';
      copy.addEventListener('click', () => {
        const done = () => { copy.textContent = 'コピーしました'; };
        try { navigator.clipboard.writeText(link).then(done, () => { input.focus(); input.select(); }); } catch { input.focus(); input.select(); }
      });
      linkRow.append(input, copy);
      card.append(d.el('div', 'このリンクを一緒に遊ぶ人に送ってください(LINE など)。', 'who'), linkRow);
      if (d.iosHint) card.append(d.el('div', d.iosHint, 'who'));
      // 入っている人(CPU は、いまの対局に入っているものだけ)
      const m = st.state.current;
      const t = d.el('table');
      for (const j of st.state.joins.values()) {
        if (j.cpu && !m?.start.players.includes(j.pub)) continue;
        const tr = d.el('tr');
        const mine = j.pub === me(st);
        const name = d.el('td');
        if (j.icon !== null) name.append(iconEl(j.icon, 22), ' ');
        name.append(j.name + (mine ? '(あなた)' : '') + (j.pub === st.state.host ? '・部屋を作った人' : ''));
        const fp = d.el('td', '鍵 ' + fingerprint(j.pub), 'num');
        const on = d.el('td', j.cpu ? 'CPU' : (mine || st.online.has(j.pub)) ? 'オンライン' : 'オフライン', 'who');
        tr.append(name, fp, on); t.append(tr);
      }
      card.append(t);
      card.append(d.el('div', '「鍵」の文字は各自の本人確認の鍵の指紋です。気になるときは、相手の画面と同じか見比べてください。', 'who'));
      // アカウント(招待リンクから直接入ると、タイトルの画面を通らないため、ここでも作れるようにする)
      const accBox = d.accountBox?.(() => showRoom(st));
      if (accBox) {
        const acc = d.el('details');
        acc.open = !!st.accountOpen;
        acc.addEventListener('toggle', () => { st.accountOpen = acc.open; });
        acc.append(d.el('summary', 'アカウント(ランダム戦で使います。友達部屋はなくても遊べます)'), accBox);
        card.append(acc);
      }
      // これまでの対局
      if (st.state.matches.length) {
        const lines = st.state.matches.slice(-5).map((x) => {
          const o = st.state.outcome(x);
          const label = { ok: '終局', aborted: '中断', conflict: '結果が一致しない', none: '対局中' }[o.status];
          return `対局${x.n + 1}: ${label}`;
        });
        card.append(d.el('div', lines.join('・'), 'who'));
      }
      // テスト用: この端末の席も CPU に打たせる(4台の実機で、人が打たずに1半荘を通すため)
      const auto = d.el('button', 'この端末は自動で打つ(テスト用)', 'chip'); auto.type = 'button';
      const syncAuto = () => auto.setAttribute('aria-pressed', String(d.getAuto()));
      auto.addEventListener('click', () => { d.setAuto(!d.getAuto()); syncAuto(); });
      syncAuto();
      const autoRow = d.el('div', null, 'choice'); autoRow.append(auto);
      card.append(autoRow);
      const row = d.el('div', null, 'row');
      const exit = d.el('button', '退出', 'sub'); exit.type = 'button';
      exit.addEventListener('click', () => { leave(); history.replaceState(null, '', location.pathname); close(); d.showTitle(); });
      row.append(exit);
      if (st.state.records().length) {
        const rec = d.el('button', '部屋の成績表', 'sub'); rec.type = 'button';
        rec.addEventListener('click', () => { st.roomShown = false; showRecords(st).then(() => showRoom(st)); });
        row.append(rec);
      }
      const inProgress = m && st.state.outcome(m).status === 'none';
      if (isHost(st) && st.synced && !st.busy) {
        const humans = nextPlayers(st);
        const seats = seatCount(); // 四人打ちか三人打ちか(ルールの欄の「人数」)
        card.append(d.ruleBox(false, { onPlayers: () => showRoom(st) }));
        if (humans.length > seats) card.append(d.el('div', `つながっている人が${humans.length}人いるので始められません(${seats}人まで)`, 'who'));
        const cpuN = seats - humans.length;
        const label = (st.state.matches.length ? '次の対局を始める' : '始める') + (cpuN > 0 ? `(空き席は CPU ${cpuN}人)` : '');
        const go = d.el('button', label); go.type = 'button';
        go.disabled = humans.length > seats;
        go.addEventListener('click', () => { go.disabled = true; hostStart(st); });
        row.append(go);
        card.append(d.el('div', 'いまつながっている人で始めます。席と起家は、始めたあとに全員で場決めをして決めます。', 'who'));
        if (cpuN > 0) card.append(d.el('div', 'CPU はあなたの端末で動きます。あなたは CPU の手牌を覗けてしまうので、CPU 入りの卓はそのことを表示します。', 'who'));
      } else if (st.synced && inProgress && !m.start.players.includes(me(st))) {
        card.append(d.el('div', `いまは対局${m.n + 1}の途中です。終わったら、次の対局から入れます。`, 'who'));
      } else if (st.synced && !isHost(st)) {
        card.append(d.el('div', '部屋を作った人が始めるのを待っています。', 'who'));
      }
      card.append(row);
    });
  }

  // 次の対局に入る人: 部屋につながっている人(入室順)
  function nextPlayers(st) {
    return [...st.state.joins.values()].filter((j) => !j.cpu && (j.pub === me(st) || st.online.has(j.pub))).sort((a, b) => a.seq - b.seq);
  }

  const seatCount = () => (d.rulesFromSettings().players === 3 ? 3 : 4);
  async function hostStart(st) {
    const humans = nextPlayers(st);
    const seats = seatCount();
    if (humans.length > seats) return;
    const cpus = [];
    for (let i = 0; humans.length + cpus.length < seats; i++) {
      const dev = await loadDevice(keyStore, `cpu:${st.room}:${i}`);
      cpus.push(dev);
      if (!st.state.joins.has(dev.pub)) st.session.sender(dev)('join', { name: `CPU ${i + 1}`, icon: CPU_ICONS[i % CPU_ICONS.length], voice: null, cpu: true });
    }
    const players = [...humans.map((j) => j.pub), ...cpus.map((x) => x.pub)];
    const matchId = b64u(randomBytes(12));
    // 席と起家は、開始のあとに全員で場決めをして決める(draw)。firstDealer は古い部屋との互換のため
    st.session.sender(st.device)('start', { matchId, tag: matchId, players, rules: sanitizeRules(d.rulesFromSettings()), firstDealer: randomInt(4), draw: true });
  }

  // ---- 対局 ----
  async function play(st, m) {
    if (st.closed || cur !== st) return;
    const b = m.start;
    if (!b.players.includes(me(st))) { st.note = null; refresh(st); return; }
    // ランダム戦: 60秒たっても場決めがそろわなければ(来ない人がいる)、抜けて探し直せるようにする
    let seated = false;
    const absent = st.state.table ? setTimeout(() => { if (!seated && !st.closed && cur === st) askRequeue(st); }, 60000) : null;
    st.playing = m; st.note = null;
    st.closeRoom?.();
    st.roomShown = false;
    st.ctl = new AbortController();
    keepAwake();
    const rules = sanitizeRules(b.rules);
    // この端末が受け持つ席の端末(自分と、部屋を作った人なら CPU)
    const locals = [{ device: st.device, human: true, connect: () => { const link = createLocalLink(); d.attachHuman(link.client); return link.host; } }];
    if (isHost(st)) {
      for (let i = 0; i < 4; i++) {
        const dev = await keyStore.get(`cpu:${st.room}:${i}`).catch(() => null);
        if (dev && b.players.includes(dev.pub)) locals.push({ device: dev, human: false, connect: () => { const l = createLocalLink(); attachCpu(l.client); return l.host; } });
      }
    }
    if (b.draw) d.toast(b.players.length === 3 ? '場決め中… 東南西の3枚を全員で混ぜています' : '場決め中… 東南西北の4枚を全員で混ぜています');
    let members = null;
    try {
      await playRoomMatch({
        session: st.session, state: st.state, m, locals, dropAfterMs: DROP_AFTER_MS, signal: st.ctl.signal,
        onSeats: (seats, firstDealer, channel) => {
          seated = true; clearTimeout(absent);
          members = seats.map((p) => st.state.joins.get(p));
          const seat = seats.indexOf(me(st));
          d.toast(null);
          d.beginOnline({ names: members.map((x) => x.name), voices: members.map((x) => x.voice), icons: members.map((x) => x.icon), seat, cpu: members.some((x) => x.cpu), rules, drawn: !!b.draw, replay: { room: st.room, match: m.n + 1 } });
          watchWaiting(st, channel.mailbox(seat), seats, members, seat);
        },
      });
      // 終局: 終局の画面は main.js が出す(「部屋に戻る」で部屋の画面へ)
    } catch (e) {
      if (st.closed) return;
      if (e instanceof MatchAborted) {
        st.note = `対局${m.n + 1}は、${e.dropped.map((x) => members?.[x]?.name).join('さんと')}さんが切断したので中断しました(2人以上の切断は無効)`;
        d.toast(st.note);
        st.playing = null;
        showRoom(st);
      } else if (e instanceof ProtocolError) d.fatal(`${e.seat === null ? '' : members?.[e.seat]?.name + ' の'}通信が決まりに反していたので、対局を止めました(${e.message})`);
      else d.fatal((b.draw && !members ? '場決めで問題が見つかりました: ' : 'エラーが起きました: ') + e.message);
    } finally {
      clearTimeout(absent);
      if (st.waitTimer) { clearInterval(st.waitTimer); st.waitTimer = null; }
      d.setWait(null);
      if (st.playing === m) st.playing = null;
    }
  }

  // 待っている相手を表示する(10秒以上。つながっていなければ、切断として扱うまでの残り時間)
  function watchWaiting(st, box, seats, members, seat) {
    if (st.waitTimer) clearInterval(st.waitTimer);
    st.waitTimer = setInterval(() => {
      if (st.closed) return;
      const now = Date.now();
      const who = [...new Set(box.waiting().filter((w) => now - w.since > 10000 && w.seat !== null && w.seat !== seat).map((w) => w.seat))];
      if (!who.length) { d.setWait(null); return; }
      d.setWait(who.map((s) => {
        const pub = members[s].cpu ? st.state.host : seats[s];
        const off = st.session.offlineFor(pub);
        if (!off) return `${members[s].name}さんを待っています`;
        const left = Math.max(0, Math.ceil((DROP_AFTER_MS - off) / 1000));
        return `${members[s].name}さんの接続が切れています。戻らなければ あと ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} で切断として扱います`;
      }).join('\n'));
    }, 1000);
  }

  // ---- ランダム戦 ----
  // 待合室に並ぶ(lobby: 'p4' | 'p3')。卓ができたら、その部屋に入る
  let finding = null;
  async function findMatch(lobby) {
    leave();
    let device;
    try { device = await loadDevice(keyStore, 'device'); } catch { d.toast('この端末では鍵を保存できません(プライベートブラウズなど)'); return; }
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    let countEl = null, closeOv = null;
    const stop = () => { finding?.close(); finding = null; };
    d.showOverlay((card, close) => {
      closeOv = close;
      card.append(d.el('h2', `ランダム戦(${LOBBIES[lobby] === 3 ? '三人打ち' : '四人打ち'}・東風戦)`));
      countEl = d.el('div', 'つないでいます…', 'who'); countEl.setAttribute('aria-live', 'polite');
      card.append(d.el('div', '相手を探しています。人数がそろったら、自動で卓に入ります(CPU では埋めません)。', 'who'), countEl);
      const row = d.el('div', null, 'row');
      const cancel = d.el('button', 'やめる', 'sub'); cancel.type = 'button';
      cancel.addEventListener('click', () => { stop(); close(); d.showTitle(); });
      row.append(cancel); card.append(row);
    });
    finding = connectLobby({
      url: `${proto}//${location.host}/api/lobby/${lobby}/ws`, lobby, device,
      onWaiting: (count, need) => { if (countEl) countEl.textContent = `待っている人: ${count}人(${need}人そろうと始まります)`; },
      onMatched: ({ room }) => { finding = null; closeOv?.(); history.replaceState(null, '', '#' + room); enter(room); },
      onError: (reason) => { finding = null; if (countEl) countEl.textContent = '入れませんでした: ' + reason; },
    });
  }
  // 来ない人がいて場決めが進まないとき
  function askRequeue(st) {
    d.showOverlay((card, close) => {
      card.append(d.el('h2', '全員がそろいません'));
      card.append(d.el('div', '卓ができてから60秒たっても、そろっていない人がいます。この卓を抜けて探し直せます(この卓は流れます)。', 'who'));
      const row = d.el('div', null, 'row');
      const wait = d.el('button', '待つ', 'sub'); wait.type = 'button'; wait.addEventListener('click', close);
      const again = d.el('button', '抜けて探し直す'); again.type = 'button';
      again.addEventListener('click', () => { close(); const lobby = st.state.table.lobby; leave(); findMatch(lobby); });
      row.append(wait, again); card.append(row);
    });
  }
  // ランダム戦の部屋の画面(対局のあと)
  function randomRoom(st, card, close) {
    const t = st.state.table;
    card.append(d.el('h2', `ランダム戦(${LOBBIES[t.lobby] === 3 ? '三人打ち' : '四人打ち'}・東風戦)`));
    const tb = d.el('table');
    for (const p of t.players) {
      const j = st.state.joins.get(p.pub);
      const tr = d.el('tr'); const name = d.el('td');
      if (j.icon !== null) name.append(iconEl(j.icon, 22), ' ');
      name.append(j.name + (p.pub === me(st) ? '(あなた)' : ''));
      tr.append(name, d.el('td', '鍵 ' + fingerprint(p.pub), 'num')); tb.append(tr);
    }
    card.append(tb);
    if (st.note) card.append(d.el('div', st.note, 'note'));
    const m = st.state.current, o = m && st.state.outcome(m);
    if (o?.status === 'ok') card.append(d.el('div', '対局が終わりました。全員の結果が一致したので、戦績に入ります。', 'who'));
    else if (o?.status === 'none') card.append(d.el('div', '対局の途中です。', 'who'));
    const row = d.el('div', null, 'row');
    const exit = d.el('button', '退出', 'sub'); exit.type = 'button';
    exit.addEventListener('click', () => { leave(); history.replaceState(null, '', location.pathname); close(); d.showTitle(); });
    const again = d.el('button', 'もう一度探す'); again.type = 'button';
    again.addEventListener('click', () => { const lobby = t.lobby; leave(); history.replaceState(null, '', location.pathname); findMatch(lobby); });
    row.append(exit, again); card.append(row);
  }

  // 部屋の成績表(結果が一致した対局だけ)
  function showRecords(st) {
    return d.showRecords({ records: st.state.records(), title: '部屋の成績表', note: (n) => `この部屋で終わった ${n} 対局の記録です(全員の端末が送った結果が一致したもの)。` });
  }
  // 終局の画面から部屋の画面へ戻る
  function backToRoom() { if (cur && !cur.playing) showRoom(cur); }
  function roomRecords() { return cur ? showRecords(cur) : Promise.resolve(); }

  // この端末の対局の鍵をアカウントにつなぐ証明(署名は core の部品で作る。画面は鍵に触れない)
  async function deviceProof(accountId) {
    const device = await loadDevice(keyStore, 'device');
    return bindProof(device, accountId);
  }

  return { createRoom, enter, leave, backToRoom, roomRecords, deviceProof, findMatch, stopFinding: () => { finding?.close(); finding = null; }, get active() { return !!cur; } };
}
