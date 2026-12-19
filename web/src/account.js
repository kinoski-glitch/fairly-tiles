// アカウント(パスキーでのログイン)の画面(設計書「ログイン(パスキー)」)。サーバーから配るページだけで使う。
// パスキーの読み書きはブラウザ(と端末)がして、確かめるのはサーバー。この画面は通信と表示だけを受け持つ。
// ログインの状態はスクリプトから読めない Cookie にあるので、この画面は合言葉に触れない。
import { startRegistration, startAuthentication, browserSupportsWebAuthn } from '@simplewebauthn/browser';
import { iconEl } from './icons.js';

async function api(path, body) {
  const res = await fetch('/api/auth/' + path, body === undefined
    ? { credentials: 'same-origin', cache: 'no-store' }
    : { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let json = {};
  try { json = await res.json(); } catch { /* 空 */ }
  if (!res.ok) throw new Error(json.error || `サーバーが断りました(${res.status})`);
  return json;
}
// パスキーの操作の失敗を、分かる言葉にする
function passkeyError(e) {
  if (e?.name === 'NotAllowedError') return '取り消されたか、時間切れになりました';
  if (e?.name === 'InvalidStateError') return 'この端末のパスキーは、もう登録されています';
  if (e?.name === 'SecurityError') return 'このページではパスキーを使えません(アドレスを確かめてください)';
  return e?.message || 'うまくいきませんでした';
}

/**
 * d: 画面の部品 { el, settings, saveSettings, showOverlay, devicePubProof(account) → { pub, t, sig } }
 * 返り値: { init(), box(rerender), account, profileChanged() }
 */
export function createAccount(d) {
  let me = null; // { account, passkeys, devices }
  const supported = (() => { try { return browserSupportsWebAuthn(); } catch { return false; } })();

  async function init() {
    try { const r = await api('me'); me = r.account ? r : null; } catch { me = null; }
    if (me) afterLogin();
    return me;
  }
  // ログインしたら: 名前とアイコンはアカウントのものを使い、この端末の対局の鍵をアカウントにつなぐ
  async function afterLogin() {
    d.settings.name = me.account.name;
    if (me.account.icon !== null) d.settings.icon = me.account.icon;
    d.saveSettings();
    try {
      const proof = await d.devicePubProof(me.account.id);
      if (proof && !me.devices.includes(proof.pub)) me = await api('device', proof);
    } catch { /* 鍵を保存できない端末(プライベートブラウズなど)では、つながないまま */ }
  }
  // タイトルで名前やアイコンを変えたら、アカウントにも保存する
  async function profileChanged() {
    if (!me) return;
    try { me = await api('profile', { name: d.settings.name, icon: d.settings.icon }); } catch { /* 次に変えたときにまた送る */ }
  }

  // 復旧用コードを1回だけ見せる
  function showCode(code, title) {
    return d.showOverlay((card, close) => {
      card.append(d.el('h2', title));
      card.append(d.el('div', '全部の端末をなくしたときに、このコードでログインできます。必ず控えてください(紙に書く、パスワード管理に保存するなど)。もう一度は表示されません。', 'who'));
      const code1 = d.el('div', code, 'code'); code1.setAttribute('aria-label', '復旧用コード');
      card.append(code1);
      const status = d.el('div', '', 'who'); status.setAttribute('aria-live', 'polite');
      const row = d.el('div', null, 'row');
      const copy = d.el('button', 'コピー', 'sub'); copy.type = 'button';
      copy.addEventListener('click', () => { try { navigator.clipboard.writeText(code).then(() => { status.textContent = 'コピーしました'; }, () => {}); } catch { /* 手で控える */ } });
      const ok = d.el('button', '控えました'); ok.type = 'button'; ok.addEventListener('click', close);
      row.append(copy, ok);
      card.append(status, row);
    });
  }

  // 「アカウント」の欄。rerender() で欄を作り直す。withName: 名前の欄も置く(タイトルの画面には名前の欄がほかにあるので置かない)
  // heading: 見出しを付ける(部屋の画面では、たたんだ欄の見出しがあるので付けない)
  function box(rerender, { withName = true, heading = true } = {}) {
    const wrap = d.el('div');
    if (heading) wrap.append(d.el('h2', 'アカウント'));
    const msg = d.el('div', '', 'who'); msg.setAttribute('aria-live', 'polite');
    const busy = (b, on) => { b.disabled = on; };
    const run = (btn, f) => btn.addEventListener('click', async () => {
      busy(btn, true); msg.textContent = '';
      try { await f(); } catch (e) { msg.textContent = passkeyError(e); } finally { busy(btn, false); }
    });
    if (!me) {
      // 先に「なくても遊べる」「作ると何がよいか」「何を預かるか」を書く(設計書「ログインの実装の細部」)
      const why = d.el('ul', null, 'points');
      for (const t of [
        'アカウントはなくても遊べます。友達部屋と練習卓は、このままで遊べます。',
        'アカウントを作ると、ランダム戦(知らない人と自動で卓を組む)で遊べて、戦績が残ります。',
        '預かるのは、表示する名前とアイコンだけです。メールアドレス・電話番号・パスワードは預かりません。',
        'ログインには、この端末の指紋・顔・画面ロック(パスキー)を使います。指紋や顔の情報は端末から出ません。',
      ]) why.append(d.el('li', t));
      wrap.append(why);
      if (!supported) { wrap.append(d.el('div', 'このブラウザはパスキーに対応していません(アカウントなしで遊べます)。', 'note')); return wrap; }
      // はじめての人: 名前を決めて作る
      wrap.append(d.el('h3', 'はじめての人'));
      const nameRow = d.el('div', null, 'choice');
      nameRow.append(d.el('span', '名前', 'who'));
      const nameIn = document.createElement('input');
      nameIn.maxLength = 12; nameIn.value = d.settings.name || ''; nameIn.placeholder = '12文字まで'; nameIn.setAttribute('aria-label', 'アカウントの名前');
      nameRow.append(nameIn);
      if (!withName) nameRow.hidden = true; // タイトルでは上の「名前」の欄を使う
      const row = d.el('div', null, 'row');
      const make = d.el('button', 'アカウントを作る'); make.type = 'button';
      run(make, async () => {
        const name = (withName ? nameIn.value : d.settings.name || '').trim();
        if (!name) { msg.textContent = withName ? '名前を入れてください(あとで変えられます)' : '上の「名前」の欄に名前を入れてください(あとで変えられます)'; if (withName) nameIn.focus(); return; }
        d.settings.name = name; d.saveSettings();
        const o = await api('register/options', { name, icon: d.settings.icon });
        const response = await startRegistration({ optionsJSON: o.options });
        const r = await api('register/verify', { flow: o.flow, response });
        me = r; await afterLogin();
        await showCode(r.recoveryCode, 'アカウントを作りました');
        rerender();
      });
      row.append(make);
      // 同意の文言(利用規約とプライバシーポリシーへのリンク)
      const agree = d.el('div', null, 'who');
      const link = (href, text) => { const x = document.createElement('a'); x.href = href; x.textContent = text; x.target = '_blank'; x.rel = 'noopener'; return x; };
      agree.append('アカウントを作ると、', link('/terms', '利用規約'), 'と', link('/privacy', 'プライバシーポリシー'), 'に同意したことになります。');
      wrap.append(nameRow, row, agree);
      // 作ったことがある人: パスキーを選ぶだけ
      wrap.append(d.el('h3', 'アカウントを作ったことがある人'));
      const row2 = d.el('div', null, 'row');
      const login = d.el('button', 'パスキーでログイン'); login.type = 'button';
      run(login, async () => {
        const o = await api('login/options', {});
        const response = await startAuthentication({ optionsJSON: o.options });
        me = await api('login/verify', { flow: o.flow, response }); await afterLogin();
        rerender();
      });
      row2.append(login);
      wrap.append(row2, d.el('div', '名前の入力は要りません。この端末に保存されたパスキーを選ぶだけです。', 'who'));
      wrap.append(d.el('div', 'パソコンでは「パスキーでログイン」を押すと、スマホで QR コードを読んでログインすることもできます。', 'who'));
      // 全部の端末をなくしたとき
      const rec = d.el('details');
      rec.append(d.el('summary', '端末をなくしたとき(復旧用コードで入る)'));
      const codeIn = document.createElement('input');
      codeIn.className = 'link'; codeIn.placeholder = 'XXXX-XXXX-XXXX-XXXX-XXXX'; codeIn.setAttribute('aria-label', '復旧用コード'); codeIn.autocomplete = 'off';
      const go = d.el('button', '入る', 'sub'); go.type = 'button';
      run(go, async () => {
        const r = await api('recover', { code: codeIn.value });
        me = r; await afterLogin();
        await showCode(r.recoveryCode, 'ログインしました。新しい復旧用コードです');
        rerender();
      });
      const rr = d.el('div', null, 'row'); rr.append(codeIn, go);
      rec.append(rr, d.el('div', 'ログインしたら、この端末用のパスキーを足してください。使ったコードは使えなくなり、新しいコードに替わります。', 'who'));
      wrap.append(rec);
    } else {
      const who = d.el('div', null, 'who');
      who.append('ログイン中: ');
      if (me.account.icon !== null) who.append(iconEl(me.account.icon, 18), ' ');
      who.append(me.account.name);
      wrap.append(who);
      const row = d.el('div', null, 'row');
      const add = d.el('button', '別の端末用のパスキーを足す', 'sub'); add.type = 'button';
      const out = d.el('button', 'ログアウト', 'sub'); out.type = 'button';
      run(add, async () => {
        const o = await api('passkeys/options', {});
        const response = await startRegistration({ optionsJSON: o.options });
        me = await api('passkeys/verify', { flow: o.flow, response });
        msg.textContent = 'パスキーを足しました';
        rerender();
      });
      run(out, async () => { me = (await api('logout', {})).account; rerender(); });
      row.append(add, out);
      wrap.append(row);
      // アカウントの管理: パスキーの一覧・復旧用コードの作り直し・アカウントを消す
      const manage = d.el('details');
      manage.append(d.el('summary', `アカウントの管理(パスキー ${me.passkeys.length}本)`));
      const fmt = (t) => { const x = new Date(t); return `${x.getFullYear()}/${x.getMonth() + 1}/${x.getDate()}`; };
      const t = d.el('table');
      me.passkeys.forEach((p, i) => {
        const tr = d.el('tr');
        tr.append(d.el('td', `パスキー ${i + 1}`), d.el('td', `作った日 ${fmt(p.created)}`, 'who'), d.el('td', p.lastUsed ? `最後に使った日 ${fmt(p.lastUsed)}` : '', 'who'));
        const td = d.el('td');
        if (me.passkeys.length > 1) {
          const rm = d.el('button', '外す', 'chip'); rm.type = 'button';
          run(rm, async () => { me = await api('passkeys/remove', { id: p.id }); rerender(); });
          td.append(rm);
        }
        tr.append(td); t.append(tr);
      });
      manage.append(t, d.el('div', '外したパスキーは、端末の設定(パスワード管理)からも消せます。', 'who'));
      const mrow = d.el('div', null, 'row');
      const recode = d.el('button', '復旧用コードを作り直す', 'sub'); recode.type = 'button';
      run(recode, async () => { const r = await api('recovery', {}); await showCode(r.recoveryCode, '新しい復旧用コード'); rerender(); });
      let armed = false;
      const del = d.el('button', 'アカウントを消す', 'sub'); del.type = 'button';
      run(del, async () => {
        if (!armed) { armed = true; del.textContent = 'もう一度押すと消えます(戻せません)'; return; }
        me = (await api('delete', {})).account; rerender();
      });
      mrow.append(recode, del);
      manage.append(mrow);
      wrap.append(manage);
    }
    wrap.append(msg);
    return wrap;
  }

  return { init, box, profileChanged, refresh: init, get account() { return me?.account ?? null; }, get stats() { return me?.stats ?? []; } };
}
