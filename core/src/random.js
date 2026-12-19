// 乱数は OS の暗号用乱数(crypto.getRandomValues)だけを使う。Math.random は使わない。
export function randomBytes(n) {
  const b = new Uint8Array(n);
  for (let o = 0; o < n; o += 65536) crypto.getRandomValues(b.subarray(o, Math.min(n, o + 65536)));
  return b;
}
// uniform integer in [0, k) by rejection sampling (no modulo bias)
export function randomInt(k) {
  const limit = Math.floor(0x100000000 / k) * k, u = new Uint32Array(1);
  for (;;) { crypto.getRandomValues(u); if (u[0] < limit) return u[0] % k; }
}
// Fisher–Yates
export function randomPermutation(n) {
  const p = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) { const j = randomInt(i + 1); [p[i], p[j]] = [p[j], p[i]]; }
  return p;
}
