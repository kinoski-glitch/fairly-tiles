// ランダム戦の名前の禁止語(設計書「ランダム戦の実装の細部」)。最初は少しだけ。作者と相談して足す。
// 見分けるときは、全角・半角、カタカナ・ひらがな、大文字・小文字の違いをならしてから探す。
// 見つかったら、その部分を「*」に置き換える(名前そのものは残す)。
export const BANNED = [
  // 性的な言葉
  'ちんこ', 'ちんぽ', 'まんこ', 'せっくす', 'おまんこ', 'fuck', 'sex',
  // 人を傷つける言葉
  // 「しね」は「よしね」など普通の名前にも引っかかるので入れない(2026年11月19日に作者が決定)
  '死ね', 'ころす', '殺す', 'きちがい', '基地外', 'がいじ',
  // 差別の言葉
  'nigger', 'nigga',
];

// ならす: NFKC(全角英数→半角など)・小文字・カタカナ→ひらがな・長音や記号を除く
const kataToHira = (s) => s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
function fold(ch) { return kataToHira(ch.normalize('NFKC').toLowerCase()); }
const SKIP = /[\s\-_.・ー〜~*]/;
const WORDS = BANNED.map((w) => [...w].map(fold).join(''));

/** 名前の禁止語を「*」に置き換える(禁止語の文字の間に空白や記号を挟んでも見つける) */
export function maskName(name) {
  const chars = [...String(name)];
  // ならした文字の並びと、元の文字の位置の対応
  const map = [];
  let folded = '';
  chars.forEach((c, i) => {
    if (SKIP.test(c)) return;
    for (const f of fold(c)) { folded += f; map.push(i); }
  });
  const hit = new Set();
  for (const w of WORDS) {
    for (let at = folded.indexOf(w); at >= 0; at = folded.indexOf(w, at + 1)) {
      const from = map[at], to = map[at + w.length - 1];
      for (let i = from; i <= to; i++) hit.add(i);
    }
  }
  return chars.map((c, i) => (hit.has(i) ? '*' : c)).join('');
}
