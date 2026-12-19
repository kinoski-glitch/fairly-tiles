// 利用者が付ける名前の決まり(部屋の入室とアカウントで同じものを使う)
export const NAME_MAX = 12;
// 名前から取り除く文字: 制御文字、幅のない文字、文字の向きを変える文字(表示を偽装できるため)
const CONTROL = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u2028-\\u202e\\u2066-\\u2069\\ufeff]', 'g');
export const cleanName = (s, fallback = '名無し') => {
  const t = String(s ?? '').replace(CONTROL, '').trim().slice(0, NAME_MAX);
  return t || fallback;
};
