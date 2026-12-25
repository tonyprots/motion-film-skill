/** core/math.js — vectors are plain arrays, matrices are column-major Float32Array(16), clip z is [0,1]. */
export const V = {
  add: (a, b) => a.map((x, i) => x + b[i]), sub: (a, b) => a.map((x, i) => x - b[i]), mul: (a, s) => a.map((x, i) => x * (s.length ? s[i] : s)),
  mad: (a, b, s) => a.map((x, i) => x + b[i] * s), dot: (a, b) => a.reduce((s, x, i) => s + x * b[i], 0), len: (a) => Math.hypot(...a),
  norm: (a) => { const l = Math.hypot(...a) || 1; return a.map((x) => x / l); }, cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  lerp: (a, b, t) => a.map((x, i) => x + (b[i] - x) * t), dist: (a, b) => Math.hypot(...a.map((x, i) => x - b[i])),
};
export const M = {
  ident: () => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
  mul(a, b) { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s; } return o; },
  perspective(fovY, aspect, near, far) { const f = 1 / Math.tan(fovY / 2), o = new Float32Array(16); o[0] = f / aspect; o[5] = f; o[10] = far / (near - far); o[11] = -1; o[14] = (near * far) / (near - far); return o; },
  ortho(l, r, b, t, n, f) { const o = M.ident(); o[0] = 2 / (r - l); o[5] = 2 / (t - b); o[10] = 1 / (n - f); o[12] = (l + r) / (l - r); o[13] = (b + t) / (b - t); o[14] = n / (n - f); return o; },
  basis(eye, right, up, fwd) { const o = new Float32Array(16); for (let i = 0; i < 3; i++) { o[i * 4] = right[i]; o[i * 4 + 1] = up[i]; o[i * 4 + 2] = -fwd[i]; } o[12] = -V.dot(right, eye); o[13] = -V.dot(up, eye); o[14] = V.dot(fwd, eye); o[15] = 1; return o; },
  lookAt(eye, target, up = [0, 1, 0]) { const f = V.norm(V.sub(target, eye)), r = V.norm(V.cross(f, up)); return M.basis(eye, r, V.cross(r, f), f); },
  trs(t, q = [0, 0, 0, 1], s = [1, 1, 1]) { const [x, y, z, w] = q; s = s.length ? s : [s, s, s]; return new Float32Array([(1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0, 2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0, 2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0, t[0], t[1], t[2], 1]); },
  invert(m) {
    const a = Array.from(m), o = Array.from(M.ident());
    for (let c = 0; c < 4; c++) { let p = c; for (let r = c + 1; r < 4; r++) if (Math.abs(a[c * 4 + r]) > Math.abs(a[c * 4 + p])) p = r;
      for (let k = 0; k < 4; k++) { [a[k * 4 + c], a[k * 4 + p]] = [a[k * 4 + p], a[k * 4 + c]]; [o[k * 4 + c], o[k * 4 + p]] = [o[k * 4 + p], o[k * 4 + c]]; }
      const d = a[c * 4 + c]; for (let k = 0; k < 4; k++) { a[k * 4 + c] /= d; o[k * 4 + c] /= d; }
      for (let r = 0; r < 4; r++) if (r !== c) { const f = a[c * 4 + r]; for (let k = 0; k < 4; k++) { a[k * 4 + r] -= f * a[k * 4 + c]; o[k * 4 + r] -= f * o[k * 4 + c]; } } }
    return new Float32Array(o);
  },
};
export const Q = {
  axis(ax, a) { const s = Math.sin(a / 2), n = V.norm(ax); return [n[0] * s, n[1] * s, n[2] * s, Math.cos(a / 2)]; },
  mul: (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]],
  rot(q, v) { const u = [q[0], q[1], q[2]], t = V.mul(V.cross(u, v), 2); return V.add(V.add(v, V.mul(t, q[3])), V.cross(u, t)); },
};
export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x)), lerp = (a, b, t) => a + (b - a) * t, sstep = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
export const ease = { inOut: (t) => { t = clamp(t); return t * t * t * (t * (t * 6 - 15) + 10); }, out: (t) => 1 - (1 - clamp(t)) ** 3, in: (t) => clamp(t) ** 3, inOutCubic: (t) => { t = clamp(t); return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2; }, expoOut: (t) => 1 - 2 ** (-10 * clamp(t)) };
/** Deterministic RNG (mulberry32). rng() in [0,1); has .range .gauss .sphere .pick .int */
export function rng(seed = 1) {
  let a = seed >>> 0; const f = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  f.range = (lo, hi) => lo + (hi - lo) * f(); f.int = (n) => Math.floor(f() * n); f.pick = (arr) => arr[f.int(arr.length)]; f.gauss = () => Math.sqrt(-2 * Math.log(1 - f())) * Math.cos(6.283185307 * f());
  f.sphere = () => { const z = f() * 2 - 1, p = f() * 6.283185307, r = Math.sqrt(1 - z * z); return [r * Math.cos(p), r * Math.sin(p), z]; }; return f;
}
/** Catmull-Rom through keys [[t, value|array], ...] with smooth arrival at the ends. */
export function track(keys) {
  return (t) => { const n = keys.length; if (t <= keys[0][0]) return keys[0][1]; if (t >= keys[n - 1][0]) return keys[n - 1][1]; let i = 0; while (keys[i + 1][0] < t) i++;
    const k0 = keys[Math.max(0, i - 1)], k1 = keys[i], k2 = keys[i + 1], k3 = keys[Math.min(n - 1, i + 2)], h = k2[0] - k1[0], u = (t - k1[0]) / h;
    const f = (a, b, c, d) => { const m1 = i === 0 ? 0 : ((c - a) / (k2[0] - k0[0])) * h, m2 = i === n - 2 ? 0 : ((d - b) / (k3[0] - k1[0])) * h, u2 = u * u, u3 = u2 * u; return (2 * u3 - 3 * u2 + 1) * b + (u3 - 2 * u2 + u) * m1 + (-2 * u3 + 3 * u2) * c + (u3 - u2) * m2; };
    return Array.isArray(k1[1]) ? k1[1].map((_, j) => f(k0[1][j], k1[1][j], k2[1][j], k3[1][j])) : f(k0[1], k1[1], k2[1], k3[1]); };
}
/** Smooth pseudo-random camera drift: returns [x,y,z] in about [-1,1]. */
export function drift(t, seed = 0) { const s = (f, p) => Math.sin(t * f + p + seed * 12.9898); return [0.5 * s(0.71, 0) + 0.3 * s(1.33, 2.1) + 0.2 * s(2.77, 4.2), 0.5 * s(0.83, 1.3) + 0.3 * s(1.57, 3.7) + 0.2 * s(2.39, 0.4), 0.5 * s(0.61, 2.6) + 0.3 * s(1.19, 5.1) + 0.2 * s(2.97, 1.9)]; }
/** Orbit helper: azimuth/elevation in degrees around a target. */
export const orbit = (target, dist, az, el) => { const a = az * Math.PI / 180, e = el * Math.PI / 180; return [target[0] + dist * Math.cos(e) * Math.sin(a), target[1] + dist * Math.sin(e), target[2] + dist * Math.cos(e) * Math.cos(a)]; };
export const halton = (i, b) => { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; };
