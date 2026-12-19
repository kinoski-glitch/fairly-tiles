// プレイヤーのアイコン(24種類のオリジナル。設計書「名前とアイコン」)。
// 64×64 の円の中に、麻雀や和の小物にちなむ図柄を描く。見分けは形でする(色は飾り。色だけで区別しない)。
// 図柄はこのファイルの決まった文字だけで作り、利用者の入力は入らない。

const G = '#f6efdc'; // 図柄の色
const D = '#1d2426'; // 図柄の中の濃い色
const ring = (n, r, f) => Array.from({ length: n }, (_, i) => f(i, (i * 2 * Math.PI) / n - Math.PI / 2, r)).join('');
const at = (a, r) => [32 + r * Math.cos(a), 32 + r * Math.sin(a)].map((v) => v.toFixed(2));

export const ICONS = [
  { name: 'サイコロ', color: '#9b3b33', art: `<rect x="17" y="17" width="30" height="30" rx="6" fill="${G}"/>${[[24, 24], [40, 24], [32, 32], [24, 40], [40, 40]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="3.2" fill="${D}"/>`).join('')}` },
  { name: '点棒', color: '#2f4f8a', art: [19, 29, 39].map((y, i) => `<rect x="11" y="${y}" width="42" height="6" rx="3" fill="${G}"/>${i === 1 ? `<circle cx="32" cy="${y + 3}" r="2.3" fill="${D}"/>` : `<circle cx="26" cy="${y + 3}" r="1.6" fill="${D}"/><circle cx="38" cy="${y + 3}" r="1.6" fill="${D}"/>`}`).join('') },
  { name: '竹', color: '#3f7a4f', art: `<rect x="25" y="9" width="10" height="46" rx="5" fill="${G}"/>${[21, 33, 45].map((y) => `<rect x="25" y="${y}" width="10" height="2" fill="${D}"/>`).join('')}<path d="M35 27 C42 21 48 16 54 12 C51 21 44 27 35 30 Z" fill="${G}"/><path d="M25 37 C19 33 14 30 10 29 C14 36 19 39 25 40 Z" fill="${G}"/>` },
  { name: '梅', color: '#7a3f6e', art: `${ring(5, 11, (i, a) => { const [x, y] = at(a, 11); return `<circle cx="${x}" cy="${y}" r="8.5" fill="${G}"/>`; })}<circle cx="32" cy="32" r="4.5" fill="${D}"/>` },
  { name: '菊', color: '#b0822f', art: `${ring(12, 0, (i) => `<ellipse cx="32" cy="18.5" rx="3.6" ry="10" fill="${G}" transform="rotate(${i * 30} 32 32)"/>`)}<circle cx="32" cy="32" r="5.5" fill="${D}"/>` },
  { name: '蘭', color: '#2f7a7a', art: `<path d="M32 55 C30 41 23 29 11 22 C24 25 32 36 33 55 Z" fill="${G}"/><path d="M32 55 C34 41 41 29 53 22 C40 25 32 36 31 55 Z" fill="${G}"/><path d="M30 55 C29 43 30 31 32 22 C34 31 35 43 34 55 Z" fill="${G}"/><circle cx="32" cy="15" r="5" fill="${G}"/><circle cx="32" cy="15" r="2" fill="${D}"/>` },
  { name: '雀', color: '#7a5233', art: `<ellipse cx="29" cy="37" rx="15" ry="10" fill="${G}"/><circle cx="41" cy="26" r="8" fill="${G}"/><path d="M48 24 L55 27 L48 30 Z" fill="${G}"/><path d="M16 36 L6 29 L8 42 Z" fill="${G}"/><circle cx="43.5" cy="24.5" r="1.7" fill="${D}"/><path d="M22 34 C28 40 36 41 40 37" stroke="${D}" stroke-width="2" fill="none" stroke-linecap="round"/>` },
  { name: '筒', color: '#555f6b', art: `<circle cx="32" cy="32" r="18" fill="${G}"/><circle cx="32" cy="32" r="12" fill="none" stroke="${D}" stroke-width="2.5"/><circle cx="32" cy="32" r="5" fill="${D}"/>${ring(8, 0, (i, a) => { const [x, y] = at(a, 15.5); return `<circle cx="${x}" cy="${y}" r="1.3" fill="${D}"/>`; })}` },
  { name: '牌', color: '#9b3b33', art: `<rect x="18" y="11" width="28" height="42" rx="5" fill="${G}"/><rect x="22" y="15" width="20" height="34" rx="2.5" fill="none" stroke="${D}" stroke-width="2"/><path d="M32 23 L39 32 L32 41 L25 32 Z" fill="${D}"/>` },
  { name: '山', color: '#2f4f8a', art: `<path d="M7 50 L25 19 L33 32 L42 21 L57 50 Z" fill="${G}"/><path d="M25 19 L30 27.5 L26 26 L22 30 L21.5 25 Z" fill="${D}"/>` },
  { name: '月', color: '#3f7a4f', art: `<circle cx="29" cy="33" r="19" fill="${G}"/><circle cx="38" cy="27" r="16" fill="#3f7a4f"/>` },
  { name: '日', color: '#b0822f', art: `<circle cx="32" cy="32" r="10" fill="${G}"/>${ring(8, 0, (i) => `<rect x="30.5" y="7" width="3" height="10" rx="1.5" fill="${G}" transform="rotate(${i * 45} 32 32)"/>`)}` },
  { name: '星', color: '#7a3f6e', art: `<polygon fill="${G}" points="${Array.from({ length: 10 }, (_, i) => at((i * Math.PI) / 5 - Math.PI / 2, i % 2 ? 9 : 21).join(',')).join(' ')}"/>` },
  { name: '波', color: '#2f7a7a', art: [[32, 50], [18, 40], [46, 40]].map(([x, y]) => [15, 10, 5].map((r) => `<path d="M${x - r} ${y} A${r} ${r} 0 0 1 ${x + r} ${y}" stroke="${G}" stroke-width="3" fill="none"/>`).join('')).join('') },
  { name: '雲', color: '#555f6b', art: `<circle cx="23" cy="34" r="9" fill="${G}"/><circle cx="33" cy="27" r="11" fill="${G}"/><circle cx="43" cy="34" r="9" fill="${G}"/><rect x="14" y="34" width="38" height="10" rx="5" fill="${G}"/>` },
  { name: '雷', color: '#7a5233', art: `<polygon points="37,8 17,36 30,36 24,57 47,26 34,26 41,8" fill="${G}"/>` },
  { name: '松', color: '#3f7a4f', art: `<path d="M32 9 L19 26 H45 Z M32 18 L15 37 H49 Z M32 27 L12 48 H52 Z" fill="${G}"/><rect x="29" y="48" width="6" height="8" fill="${G}"/>` },
  { name: '扇', color: '#9b3b33', art: `<path d="M32 52 L9 26 A30 30 0 0 1 55 26 Z" fill="${G}"/>${[-36, -18, 0, 18, 36].map((d) => `<path d="M32 52 L32 23" stroke="${D}" stroke-width="1.6" transform="rotate(${d} 32 52)"/>`).join('')}<circle cx="32" cy="52" r="3" fill="${D}"/>` },
  { name: '提灯', color: '#b0822f', art: `<rect x="24" y="9" width="16" height="6" rx="2" fill="${G}"/><rect x="24" y="49" width="16" height="6" rx="2" fill="${G}"/><ellipse cx="32" cy="32" rx="15" ry="18" fill="${G}"/>${[22, 28, 34, 40].map((y) => `<path d="M${y === 22 || y === 40 ? 21 : 18} ${y} H${y === 22 || y === 40 ? 43 : 46}" stroke="${D}" stroke-width="1.6"/>`).join('')}` },
  { name: '茶', color: '#2f4f8a', art: `<path d="M15 29 H45 V37 C45 46 39 51 30 51 C21 51 15 46 15 37 Z" fill="${G}"/><path d="M45 32 C52 32 53 41 45 42" stroke="${G}" stroke-width="3.5" fill="none"/>${[22, 30, 38].map((x) => `<path d="M${x} 24 C${x - 4} 19 ${x + 4} 16 ${x} 10" stroke="${G}" stroke-width="2.4" fill="none" stroke-linecap="round"/>`).join('')}` },
  { name: '猫', color: '#7a3f6e', art: `<path d="M17 30 L19 11 L30 22 Z M47 30 L45 11 L34 22 Z" fill="${G}"/><circle cx="32" cy="36" r="17" fill="${G}"/><ellipse cx="25" cy="34" rx="2.3" ry="3.4" fill="${D}"/><ellipse cx="39" cy="34" rx="2.3" ry="3.4" fill="${D}"/><path d="M29.5 40 L34.5 40 L32 43 Z" fill="${D}"/><path d="M14 40 H24 M14 44 L24 42 M50 40 H40 M50 44 L40 42" stroke="${D}" stroke-width="1.3"/>` },
  { name: '狐', color: '#b0822f', art: `<path d="M10 14 L25 25 H39 L54 14 L48 37 L32 54 L16 37 Z" fill="${G}"/><path d="M21 33 L28 35 M43 33 L36 35" stroke="${D}" stroke-width="2.4" stroke-linecap="round"/><circle cx="32" cy="49" r="2.4" fill="${D}"/>` },
  { name: '鯉', color: '#2f7a7a', art: `<ellipse cx="29" cy="33" rx="17" ry="9.5" fill="${G}" transform="rotate(-12 29 33)"/><path d="M44 29 L57 19 L55 35 L57 47 Z" fill="${G}" transform="rotate(-12 44 33)"/><path d="M26 25 L33 17 L35 26 Z" fill="${G}"/><circle cx="18" cy="33" r="1.8" fill="${D}"/><path d="M14 37 C11 40 9 41 7 41" stroke="${G}" stroke-width="1.8" fill="none"/>` },
  { name: '兎', color: '#555f6b', art: `<ellipse cx="26" cy="20" rx="4.8" ry="13" fill="${G}" transform="rotate(-10 26 20)"/><ellipse cx="38" cy="20" rx="4.8" ry="13" fill="${G}" transform="rotate(10 38 20)"/><circle cx="32" cy="41" r="13" fill="${G}"/><circle cx="27" cy="39" r="1.9" fill="${D}"/><circle cx="37" cy="39" r="1.9" fill="${D}"/><path d="M30 45 Q32 47 34 45" stroke="${D}" stroke-width="1.6" fill="none"/>` },
];

// アイコンの SVG の文字列(size は表示の大きさ px)
export function iconSvg(i, size = 24) {
  const ic = ICONS[((i % ICONS.length) + ICONS.length) % ICONS.length];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="${size}" height="${size}" role="img" aria-label="${ic.name}"><circle cx="32" cy="32" r="31" fill="${ic.color}"/>${ic.art}</svg>`;
}
// 画面に置く要素(図柄は決まった文字だけなので、要素に直接入れてよい)
export function iconEl(i, size = 24) {
  const span = document.createElement('span');
  span.className = 'icon';
  span.innerHTML = iconSvg(i, size);
  return span;
}
export const iconIndex = (v) => (Number.isInteger(v) && v >= 0 && v < ICONS.length ? v : null);
