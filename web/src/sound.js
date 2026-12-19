// 効果音と発声。音のファイルは使わず、効果音はその場で合成し(Web Audio)、
// 発声は端末の読み上げ機能(Web Speech API の日本語音声)を使う。素材の権利の心配がない。
// スマホは画面を触るまで音を出せないので、最初の操作で unlock() を呼ぶ。

let ac = null;
let enabled = true;
let noise = null;

export function setSoundEnabled(on) {
  enabled = on;
  if (!on) try { speechSynthesis.cancel(); } catch { /* 読み上げがない端末 */ }
}

export function unlock() {
  try {
    if (!ac) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) ac = new AC();
    }
    if (ac && ac.state === 'suspended') ac.resume();
  } catch { ac = null; }
  decodeVoices();
  // iPhone は最初の読み上げを操作の中で始める必要がある(音量0の空の読み上げ)
  try {
    if (!unlock.spoken && 'speechSynthesis' in window) {
      const u = new SpeechSynthesisUtterance(' ');
      u.volume = 0; speechSynthesis.speak(u); unlock.spoken = true;
    }
  } catch { /* 読み上げがない端末 */ }
}

function noiseBuffer() {
  if (!noise) {
    const len = Math.floor(ac.sampleRate * 0.25);
    noise = ac.createBuffer(1, len, ac.sampleRate);
    const d = noise.getChannelData(0);
    // 効果音の質感のための雑音。公平性には関わらないので暗号用乱数でなくてよいが、
    // ゲームのどこにも Math.random を使わない方針に合わせて、決まった式で作る
    let x = 12345;
    for (let i = 0; i < len; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; d[i] = (x / 0x3fffffff - 1); }
  }
  return noise;
}

// 木の牌が当たる音: 短い雑音を帯域で絞り、低い音を少し重ねる
function click({ freq = 1900, q = 6, dur = 0.07, gain = 0.5, thump = 0.25, at = 0 } = {}) {
  const t = ac.currentTime + at;
  const src = ac.createBufferSource(); src.buffer = noiseBuffer();
  const bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = freq; bp.Q.value = q;
  const g = ac.createGain(); g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  src.connect(bp).connect(g).connect(ac.destination);
  src.start(t); src.stop(t + dur + 0.02);
  if (thump) {
    const o = ac.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(220, t); o.frequency.exponentialRampToValueAtTime(90, t + 0.06);
    const og = ac.createGain(); og.gain.setValueAtTime(thump, t); og.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
    o.connect(og).connect(ac.destination); o.start(t); o.stop(t + 0.1);
  }
}

function tone(freq, { at = 0, dur = 0.35, gain = 0.18, type = 'sine' } = {}) {
  const t = ac.currentTime + at;
  const o = ac.createOscillator(); o.type = type; o.frequency.value = freq;
  const g = ac.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(gain, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(ac.destination); o.start(t); o.stop(t + dur + 0.02);
}

export function sfx(name) {
  if (!enabled || !ac) return;
  try {
    switch (name) {
      case 'discard': click({ freq: 1800, gain: 0.55, thump: 0.3 }); break;
      case 'draw': click({ freq: 2600, gain: 0.18, dur: 0.05, thump: 0 }); break;
      case 'call': click({ freq: 1500, gain: 0.5, thump: 0.3 }); click({ freq: 1700, gain: 0.45, thump: 0.25, at: 0.09 }); break;
      case 'riichi': click({ freq: 3200, q: 10, gain: 0.35, dur: 0.05, thump: 0 }); tone(1320, { at: 0.03, dur: 0.25, gain: 0.08 }); break;
      case 'dora': tone(1568, { dur: 0.5, gain: 0.08 }); tone(2093, { at: 0.08, dur: 0.6, gain: 0.06 }); break;
      case 'flower': tone(1175, { dur: 0.3, gain: 0.07 }); tone(1568, { at: 0.07, dur: 0.35, gain: 0.06 }); break;
      case 'agari': [523, 659, 784, 1047].forEach((f, i) => tone(f, { at: i * 0.07, dur: 0.6, gain: 0.1, type: 'triangle' })); break;
      case 'draw-game': tone(392, { dur: 0.5, gain: 0.08, type: 'triangle' }); tone(330, { at: 0.18, dur: 0.6, gain: 0.08, type: 'triangle' }); break;
      case 'tick': click({ freq: 4000, q: 12, gain: 0.08, dur: 0.03, thump: 0 }); break;
      // 鳴き・ロンの選択が出たときの知らせ(高い2音)
      case 'prompt': tone(1760, { dur: 0.12, gain: 0.12, type: 'triangle' }); tone(2349, { at: 0.1, dur: 0.18, gain: 0.12, type: 'triangle' }); break;
    }
  } catch { /* 音が出せなくても遊べるようにする */ }
}

// ---- 発声 ----
// VOICEVOX で書き出した声のまとまり(キャラクターごと)を、言葉ごとにつなげて喋る。
// 声のまとまりは別ファイル(voices/<スタイルID>.json、ナレーションは voices/n.json)で、使う分だけ読み込む。
// 声がまだ読めていないときは、言葉の読み(カタカナ)を端末の読み上げ機能に渡して代わりに喋る。
let voiceMeta = { packs: {}, defaults: [], narrator: null, vocab: { seat: [], narrator: [] } };
const voiceBuf = new Map(); // '声のまとまり/言葉' → { buf, gain }
const loading = new Map(); // 声のまとまり → 読み込み中の Promise
const nameToKey = new Map(); // 役名 → 言葉の鍵
const reads = new Map(); // 'seat/key' または 'n/key' → 読み
let seatPacks = [null, null, null, null]; // 席ごとの声のまとまり
export function setVoices(v) {
  if (v) voiceMeta = v;
  for (const w of voiceMeta.vocab?.seat || []) { reads.set('seat/' + w.key, w.read); if (w.name) nameToKey.set(w.name, w.key); }
  for (const w of voiceMeta.vocab?.narrator || []) reads.set('n/' + w.key, w.read);
}
export const keyOfName = (name) => nameToKey.get(name);
// 選べる声(既定の割り当ての順、残りはスタイルIDの順)
export const voicePacks = () => {
  const order = voiceMeta.defaults || [];
  const rank = (p) => (order.includes(p.style) ? order.indexOf(p.style) : 100 + p.style);
  return Object.values(voiceMeta.packs).sort((a, b) => rank(a) - rank(b));
};
export const defaultVoices = () => voiceMeta.defaults.filter((s) => voiceMeta.packs[s]);
export const hasNarrator = () => !!voiceMeta.narrator;
export function voiceCredits() {
  const list = [...voicePacks(), ...(voiceMeta.narrator ? [voiceMeta.narrator] : [])].map((p) => p.credit);
  return [...new Set(list)];
}
function ensureAc() {
  if (!ac) try { const AC = window.AudioContext || window.webkitAudioContext; if (AC) ac = new AC(); } catch { ac = null; }
  return ac;
}
function loadPack(id) {
  if (id == null || loading.has(String(id))) return loading.get(String(id));
  const p = (async () => {
    try {
      const res = await fetch(`voices/${id}.json`);
      if (!res.ok) return;
      const data = await res.json();
      if (!ensureAc()) return;
      for (const [key, uri] of Object.entries(data)) {
        try {
          const bytes = Uint8Array.from(atob(uri.slice(uri.indexOf(',') + 1)), (c) => c.charCodeAt(0));
          const buf = await ac.decodeAudioData(bytes.buffer);
          // 声ごとの大きさをそろえる: 一番大きい所が同じ高さになるようにする
          let peak = 0;
          for (const x of buf.getChannelData(0)) peak = Math.max(peak, Math.abs(x));
          voiceBuf.set(`${id}/${key}`, { buf, gain: peak > 0 ? Math.min(4, 0.8 / peak) : 1 });
        } catch { /* 読めない声は飛ばす(読み上げで代わりに喋る) */ }
      }
    } catch { /* 読み込めなくても遊べるようにする */ }
  })();
  loading.set(String(id), p);
  return p;
}
// 席ごとの声のまとまりを決めて、読み込みを始める
export function setSeatVoices(ids) {
  seatPacks = ids.slice();
  for (const id of new Set(ids)) loadPack(id);
  if (voiceMeta.narrator) loadPack('n');
}
function decodeVoices() { for (const id of new Set(seatPacks)) loadPack(id); if (voiceMeta.narrator) loadPack('n'); }

const PITCH = [1.0, 1.3, 0.75, 1.55];
let jaVoice = null;
function pickVoice() {
  if (jaVoice) return jaVoice;
  try { jaVoice = speechSynthesis.getVoices().find((v) => /^ja/i.test(v.lang)) || null; } catch { jaVoice = null; }
  return jaVoice;
}
function tts(text, pitch) {
  return new Promise((done) => {
    try {
      if (!('speechSynthesis' in window)) return done();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'ja-JP'; u.rate = 1.15; u.pitch = pitch;
      const v = pickVoice(); if (v) u.voice = v;
      u.onend = u.onerror = () => done();
      speechSynthesis.speak(u);
      setTimeout(done, 400 + text.length * 180); // 終わりの知らせが来ない端末のため
    } catch { done(); }
  });
}

// 言葉の鍵の並びを、間を空けて続けて喋る。group は席の番号(0〜3)か、ナレーションの 'n'。
// 喋り終わる(おおよその)時に解決する
export function speak(group, keys, { gap = 0.06 } = {}) {
  if (!enabled || !keys.length) return Promise.resolve();
  const narr = group === 'n';
  const pack = narr ? 'n' : seatPacks[Number(group) % 4];
  const bufs = keys.map((k) => voiceBuf.get(`${pack}/${k}`));
  if (ac && bufs.every(Boolean)) {
    let t = ac.currentTime + 0.02;
    for (const v of bufs) {
      const src = ac.createBufferSource(); src.buffer = v.buf;
      const gn = ac.createGain(); gn.gain.value = v.gain;
      src.connect(gn).connect(ac.destination); src.start(t);
      t += v.buf.duration + gap;
    }
    return new Promise((r) => setTimeout(r, (t - ac.currentTime) * 1000));
  }
  const text = keys.map((k) => reads.get((narr ? 'n/' : 'seat/') + k) || '').filter(Boolean).join('、');
  return tts(text, narr ? 1.0 : PITCH[Number(group) % 4]);
}

// 鳴き・和了の発声(ポン・チー・カン・リーチ・ツモ・ロン)
const WORD_KEY = { ポン: 'pon', チー: 'chi', カン: 'kan', リーチ: 'riichi', ツモ: 'tsumo', ロン: 'ron', キタ: 'kita' };
export function say(text, seat = 0) {
  const key = WORD_KEY[text];
  if (key) speak(seat % 4, [key]);
}
