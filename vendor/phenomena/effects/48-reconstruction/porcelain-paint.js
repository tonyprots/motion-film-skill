/**
 * porcelain-paint.js — blue-and-white decoration drawn with a virtual brush on a 2D canvas: a scaled dragon chasing a pearl through clouds,
 * between lotus panels, a cloud collar, plantain leaves and key-fret borders. No scene knowledge.
 * The image is an unrolled vase: x = angle, y = arc length (top row = lip). Black = thick cobalt, white = bare porcelain, greys = washes.
 */
import { rng as makeRng } from '../../core/math.js';
const TAU = Math.PI * 2, { sin, cos, hypot, atan2, max, min, abs, sqrt, PI, floor } = Math;

/** Even resampling of a Catmull-Rom curve through 2D points: [{ x, y, tx, ty, nx, ny, u, d }] (n is left of travel, u is 0..1, d is length). */
export function curve(P, n = 64) {
  const raw = [], m = P.length; for (let i = 0; i + 1 < m; i++) { const a = P[max(0, i - 1)], b = P[i], c = P[i + 1], d = P[min(m - 1, i + 2)]; for (let j = 0; j < 24; j++) { const t = j / 24, q = (k) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t); raw.push([q(0), q(1)]); } } raw.push(P[m - 1]);
  const L = [0]; for (let i = 1; i < raw.length; i++) L.push(L[i - 1] + hypot(raw[i][0] - raw[i - 1][0], raw[i][1] - raw[i - 1][1])); const T = L.at(-1) || 1, o = []; let k = 0;
  for (let i = 0; i < n; i++) { const d = T * i / (n - 1); while (k < L.length - 2 && L[k + 1] < d) k++; const t = (d - L[k]) / (L[k + 1] - L[k] || 1); o.push({ x: raw[k][0] + (raw[k + 1][0] - raw[k][0]) * t, y: raw[k][1] + (raw[k + 1][1] - raw[k][1]) * t, u: i / (n - 1), d }); }
  for (let i = 0; i < n; i++) { const a = o[max(0, i - 1)], b = o[min(n - 1, i + 1)], l = hypot(b.x - a.x, b.y - a.y) || 1; o[i].tx = (b.x - a.x) / l; o[i].ty = (b.y - a.y) / l; o[i].nx = -o[i].ty; o[i].ny = o[i].tx; } return o;
}

/** Brush: strokes with pressure, washes that pool at their edge. Units are millimetres on the widest part of the vase, y up. */
class Brush {
  constructor(c, R) { this.c = c; this.R = R; c.lineCap = c.lineJoin = 'round'; }
  tone(v) { const g = floor(255 * (1 - v)); return `rgb(${g},${g},${g})`; }
  path(pts, close = true) { const c = this.c; c.beginPath(); pts.forEach((p, i) => (i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1]))); if (close) c.closePath(); }
  /** Opaque bare porcelain: hides what is behind (figures overlap cleanly). */
  mask(pts) { this.path(pts); this.c.fillStyle = '#fff'; this.c.fill(); }
  wash(pts, v) { const c = this.c; this.path(pts); c.save(); c.globalCompositeOperation = 'multiply'; c.fillStyle = this.tone(v); c.fill(); c.clip(); c.strokeStyle = this.tone(v * 0.35); c.lineWidth = 1.5; c.stroke(); c.restore(); }
  line(pts, w, v = 0.92, close = false) { const c = this.c; this.path(pts, close); c.save(); c.globalCompositeOperation = 'multiply'; c.strokeStyle = this.tone(v); c.lineWidth = w; c.stroke(); c.restore(); }
  shape(pts, wash, w = 0.8, v = 0.92) { this.mask(pts); if (wash) this.wash(pts, wash); this.line(pts, w, v, true); }
  /** Pressure stroke through control points; width(u) in mm. */
  stroke(P, width, v = 0.92, n = 40) { const k = curve(P, n), a = [], b = []; for (const p of k) { const w = 0.5 * (typeof width === 'function' ? width(p.u) : width * sin(PI * min(1, 0.12 + p.u * 0.88)) ** 0.7) * (1 + 0.1 * sin(p.d * 0.9 + p.x)); a.push([p.x + p.nx * w, p.y + p.ny * w]); b.unshift([p.x - p.nx * w, p.y - p.ny * w]); }
    this.path(a.concat(b)); const c = this.c; c.save(); c.globalCompositeOperation = 'multiply'; c.fillStyle = this.tone(v); c.fill(); c.restore(); }
  /** Spiral curl: the unit of clouds, waves and scrolls. */
  curl(x, y, r, a0, turns, w, v = 0.9) { const P = []; const n = 14; for (let i = 0; i <= n; i++) { const t = i / n, a = a0 + turns * TAU * t, q = r * (1 - 0.86 * t); P.push([x + cos(a) * q, y + sin(a) * q]); } this.stroke(P, (u) => w * (1 - 0.55 * u), v, 44); }
}

const poly = (n, f) => Array.from({ length: n }, (_, i) => f(i / n));
/** Trefoil cloud head with curls and a drifting tail. */
function cloud(B, x, y, s, dir, R) {
  const lobes = [[0, 0.1, 1], [-0.95, -0.25, 0.72], [0.95, -0.25, 0.72]], c = B.c; c.save(); c.translate(x, y); c.scale(dir * s, s);
  const tail = [[0.7, -0.5], [1.9, -0.95], [3.0, -0.6], [4.1, -0.95]]; const T = curve(tail, 24), a = [], b = []; for (const p of T) { const w = 0.42 * (1 - p.u) ** 0.8 + 0.02; a.push([p.x + p.nx * w, p.y + p.ny * w]); b.unshift([p.x - p.nx * w, p.y - p.ny * w]); } const lw = 0.8 / s;
  B.shape(a.concat(b), 0.34, lw); const body = poly(90, (t) => { const q = t * TAU, d = [cos(q), sin(q)]; let r = 0; for (const [lx, ly, lr] of lobes) { const p = d[0] * lx + d[1] * ly, h = lr * lr * 0.62 - (lx * lx + ly * ly - p * p); if (h > 0) r = max(r, p + sqrt(h)); } return [d[0] * r, d[1] * r]; });
  B.shape(body, 0.3, lw * 1.15); for (const [lx, ly, lr] of lobes) B.curl(lx * 0.86, ly * 0.86 + 0.04, lr * 0.5, lx > 0 ? 0.4 : PI - 0.4, lx > 0 ? 1.15 : -1.15, lw * 1.25); c.restore();
}
/** Flame wisp: three curved tongues. */
function flame(B, x, y, ang, s, v = 0.85) { const c = B.c; c.save(); c.translate(x, y); c.rotate(ang); c.scale(s, s); for (const [o, l, k] of [[0, 1, 0.22], [-0.16, 0.72, -0.25], [0.18, 0.66, 0.35]]) B.stroke([[0, o * 0.6], [l * 0.35, o + k * 0.5], [l * 0.7, o + k * 0.15], [l, o + k]], (u) => 0.2 * sin(PI * min(1, 0.25 + u * 0.75)) + 0.01, v, 22); c.restore(); }
/** Leg with haunch, scaled forearm, tufted elbow and four spread claws. */
function leg(B, hip, knee, foot, s, rnd) {
  const k = curve([hip, knee, foot], 40), side = (g) => k.map((p) => { const w = s * (0.62 - 0.38 * p.u + 0.12 * sin(p.u * 9)); return [p.x + g * p.nx * w, p.y + g * p.ny * w]; }), out = side(1).concat(side(-1).reverse()); const e = k.at(-1), an = atan2(e.ty, e.tx);
  for (let i = 0; i < 4; i++) flame(B, k[17].x, k[17].y, an + PI + (i - 1.5) * 0.36, s * (1.9 - 0.25 * abs(i - 1.5)), 0.8);
  for (let i = 0; i < 4; i++) { const a = an + (i < 3 ? (i - 1) * 0.62 : 2.5), l = s * (i < 3 ? 1.35 : 1.0), dx = cos(a), dy = sin(a), nx = -dy, ny = dx, g = i === 0 ? -1 : 1, P = [[e.x, e.y], [e.x + dx * l * 0.5 + nx * g * l * 0.13, e.y + dy * l * 0.5 + ny * g * l * 0.13], [e.x + dx * l, e.y + dy * l]], q = curve(P, 16), pad = q.map((p) => [p.x + p.nx * s * 0.2, p.y + p.ny * s * 0.2]).concat(q.map((p) => [p.x - p.nx * s * 0.2, p.y - p.ny * s * 0.2]).reverse());
    B.shape(pad, 0.42, 0.7); B.stroke([[e.x + dx * l * 0.9, e.y + dy * l * 0.9], [e.x + dx * l * 1.35 + nx * g * l * 0.05, e.y + dy * l * 1.35 + ny * g * l * 0.05], [e.x + dx * l * 1.75 - nx * g * l * 0.22, e.y + dy * l * 1.75 - ny * g * l * 0.22]], (u) => s * 0.26 * (1 - u) + 0.1, 0.95, 16); }
  B.shape(out, 0.48, 0.9); for (let i = 3; i < 36; i += 3) { const p = k[i], w = s * (0.5 - 0.3 * p.u); for (let j = -1; j <= 1; j++) { const x = p.x + p.nx * w * j * 0.62, y = p.y + p.ny * w * j * 0.62, r = s * 0.17, a = atan2(p.ty, p.tx); B.line(poly(8, (t) => [x + cos(a + (t - 0.44) * PI * 1.1) * r, y + sin(a + (t - 0.44) * PI * 1.1) * r]), 0.5, 0.8); } }
}

function dragon(B, C, W, rnd) {
  const k = curve(C, 420), L = k.at(-1).d, half = (u) => W * (0.74 + 0.36 * sin(PI * min(1, u * 1.35)) ** 0.8) * (1 - u ** 3.2) ** 0.8 + 0.6;
  // tail tuft and dorsal fins sit behind the body
  const e = k.at(-1); for (let i = 0; i < 7; i++) flame(B, k[405].x, k[405].y, atan2(e.ty, e.tx) + (i - 3) * 0.3, 40 - 5 * abs(i - 3), 0.86);
  for (let i = 14; i < 408; i += 5) { const p = k[i], h = half(p.u), l = h * (0.62 + 0.14 * sin(i)) + 1.2, x = p.x + p.nx * h * 0.93, y = p.y + p.ny * h * 0.93, w = L / 420 * 3.1; B.shape([[x - p.tx * w, y - p.ty * w], [x + p.nx * l * 0.7 + p.tx * w * 0.2, y + p.ny * l * 0.7 + p.ty * w * 0.2], [x + p.nx * l + p.tx * w * 1.9, y + p.ny * l + p.ty * w * 1.9], [x + p.nx * l * 0.35 + p.tx * w * 1.15, y + p.ny * l * 0.35 + p.ty * w * 1.15], [x + p.tx * w, y + p.ty * w]], 0.62, 0.6); }
  const legs = [[0.13, 1, [-8, 40], [-52, 44]], [0.2, -1, [6, -44], [-40, -66]], [0.55, -1, [18, -34], [-14, -66]], [0.63, 1, [26, 30], [2, 66]]], place = ([u, g, a, b], front) => { const p = k[floor(u * 419)], o = half(u) * 0.35 * g; leg(B, [p.x + p.nx * o, p.y + p.ny * o], [p.x + a[0], p.y + a[1]], [p.x + b[0], p.y + b[1]], W * 0.72, rnd); };
  place(legs[1]); place(legs[3]);
  const edge = (g, f = 1) => k.map((p) => [p.x + g * f * p.nx * half(p.u), p.y + g * f * p.ny * half(p.u)]), all = edge(1).concat(edge(-1).reverse()); B.shape(all, 0.2, 1.3);
  // belly plates along the inner side, scales everywhere else (rows of overlapping arcs, darker at the root)
  const c = B.c; c.save(); B.path(all); c.clip(); const belly = 0.42;
  B.mask(edge(-1, 1.05).concat(edge(-1, belly).reverse())); B.wash(edge(-1, 1.05).concat(edge(-1, belly).reverse()), 0.12); B.line(edge(-1, belly), 0.9);
  for (let i = 4; i < 418; i += 5) { const p = k[i], h = half(p.u); B.stroke([[p.x - p.nx * h * belly, p.y - p.ny * h * belly], [p.x - p.nx * h * 0.75 + p.tx * 1.6, p.y - p.ny * h * 0.75 + p.ty * 1.6], [p.x - p.nx * h, p.y - p.ny * h]], (u) => 0.9 - 0.5 * u, 0.8, 8); }
  const rows = 6, step = 5.1; for (let j = Math.ceil(L / step); j--;) { const at = (d) => k[min(419, max(0, Math.round(d / L * 419)))]; for (let r = 0; r <= rows; r++) { const d = (j + (r % 2) * 0.5) * step, p = at(d), h = half(p.u), v = -belly + (1 + belly) * (r + 0.1) / rows, x = p.x + p.nx * h * v, y = p.y + p.ny * h * v, q = (h * (1 + belly) / rows) * 0.98, a = atan2(p.ty, p.tx), S = poly(12, (t) => { const b = (t * 12 / 11 - 0.5) * PI; return [x + cos(a) * cos(b) * step * 1.12 - sin(a) * sin(b) * q, y + sin(a) * cos(b) * step * 1.12 + cos(a) * sin(b) * q]; });
    B.mask(S); B.wash(S, 0.3 + 0.16 * v); B.line(S, 0.62, 0.95); if (h > 6) B.stroke([[x + p.tx * 0.6, y + p.ty * 0.6], [x + p.tx * step * 0.62, y + p.ty * step * 0.62]], (u) => q * 0.75 * (1 - u) + 0.2, 0.62, 6); } }
  c.restore(); B.line(all, 1.35, 0.95, true); place(legs[0]); place(legs[2]);
  head(B, k[0], W);
}

function head(B, p, W) {
  const c = B.c, s = W / 17 * 1.32; c.save(); c.translate(p.x, p.y); c.rotate(atan2(-p.ty, -p.tx) + PI); c.scale(s, s); // local frame: muzzle towards -x, y up
  // mane: long strokes swept back
  for (let i = 0; i < 15; i++) { const a = (i - 7) / 7, y = a * 19; B.stroke([[2, y * 0.75], [22, y * 1.25 + 5 * a], [40 + 10 * cos(a * 2), y * 1.55 + 9 * sin(i * 1.7)], [62 + 14 * cos(i * 2.3), y * 1.9 + 11 * sin(i * 1.1 + 0.5)]], (u) => 3.6 * (1 - u) ** 0.8 + 0.25, 0.55 + 0.35 * (i % 2), 30); }
  // antlers
  for (const [ox, v] of [[7, 0.6], [0, 0]]) { const H = [[-6 + ox, 14], [6 + ox, 27], [22 + ox, 36], [44 + ox, 38], [58 + ox, 46]], q = curve(H, 30), o = q.map((k) => [k.x + k.nx * (3.1 - 2.6 * k.u), k.y + k.ny * (3.1 - 2.6 * k.u)]).concat(q.map((k) => [k.x - k.nx * (3.1 - 2.6 * k.u), k.y - k.ny * (3.1 - 2.6 * k.u)]).reverse()); B.stroke([[20 + ox, 34], [28 + ox, 45], [38 + ox, 51]], (u) => 4.2 * (1 - u) + 0.4, 0.75); B.shape(o, 0.4 + v * 0.3, 0.9); }
  // lower jaw, mouth, tongue
  B.shape([[2, -8], [-14, -13], [-30, -19], [-42, -20], [-47, -16], [-44, -12], [-34, -11], [-20, -5], [-6, 0]].concat([[4, 2]]), 0.34, 1);
  B.shape([[-4, 2], [-20, -4], [-34, -10], [-41, -11], [-40, -3], [-30, 1], [-10, 5]], 0.86, 0.6); B.stroke([[-10, 0], [-24, -3], [-36, -5], [-46, 0], [-52, -3]], (u) => 3.4 * sin(PI * min(1, 0.3 + 0.7 * u)) + 0.2, 0.35);
  for (const x of [-38, -32, -26, -20]) B.shape([[x, -12 + (x + 38) * 0.42], [x + 1.6, -5.5 + (x + 38) * 0.36], [x + 3.4, -11 + (x + 38) * 0.42]], 0, 0.55);
  // skull and muzzle
  const S = curve([[14, 4], [15, 14], [4, 20], [-8, 18.5], [-15, 14], [-24, 12], [-35, 14], [-44, 18], [-53, 15], [-56, 8], [-52, 2], [-44, 1], [-34, 3], [-24, 3], [-12, 2], [2, 0], [14, 4]], 120).map((q) => [q.x, q.y]); B.shape(S, 0.26, 1.3);
  for (const x of [-46, -38, -31, -24, -17]) B.shape([[x, 2.4], [x + 1.2, -4.6 - (x === -46 ? 4 : 0)], [x + 4.2, 2.6]], 0, 0.6);
  B.curl(-49, 9.5, 4.6, 0.4, 1.1, 1.5); B.stroke([[-42, 15], [-34, 10], [-24, 8.6], [-14, 10]], 1.4, 0.8); for (let i = 0; i < 5; i++) B.stroke([[-40 + i * 5, 12.5 - 0.5 * i], [-38.5 + i * 5, 9.6 - 0.4 * i]], 0.9, 0.8, 8);
  // cheek whorl, eye, brow
  B.curl(5, 7, 6.2, 2.2, -1.3, 1.6); for (let i = 0; i < 5; i++) B.stroke([[9, 3 - i * 2.2], [17, -1 - i * 3.6], [24 + i, -9 - i * 5]], (u) => 2.3 * (1 - u) + 0.2, 0.86, 14);
  const E = poly(28, (t) => [-9.5 + 5.6 * cos(t * TAU), 12.4 + 4.6 * sin(t * TAU)]); B.shape(E, 0, 1.3); B.shape(poly(20, (t) => [-10.6 + 2.5 * cos(t * TAU), 12.2 + 2.7 * sin(t * TAU)]), 0.98, 0.4);
  for (let i = 0; i < 6; i++) B.stroke([[-16 + i * 4, 17 + 2 * sin(i)], [-15 + i * 4.6, 22 + i * 0.4], [-9 + i * 5.2, 27 + i * 0.3]], (u) => 3 * (1 - u) + 0.2, 0.9, 12);
  // whiskers and beard
  B.stroke([[-52, 13], [-66, 24], [-60, 42], [-40, 46], [-32, 58], [-44, 66]], (u) => 2.6 * (1 - u) + 0.45, 0.94, 60); B.stroke([[-53, 5], [-72, 2], [-84, -14], [-72, -30], [-80, -44], [-94, -42]], (u) => 2.6 * (1 - u) + 0.45, 0.94, 60);
  for (let i = 0; i < 7; i++) B.stroke([[-40 + i * 5, -18 + i * 1.2], [-38 + i * 6, -28 - 2 * sin(i)], [-28 + i * 6.5, -37 + 2 * i]], (u) => 2.2 * (1 - u) + 0.2, 0.85, 14); c.restore();
}

/** profile: VaseProfile. Returns { canvas, width, height }. */
export function paintVase(profile, { width = 8192, seed = 7 } = {}) {
  const R = profile.rMax * 1000, X = TAU * R, Y = profile.length * 1000, height = Math.round(width * Y / X / 4) * 4, canvas = new OffscreenCanvas(width, height), c = canvas.getContext('2d', { willReadFrequently: false }), rnd = makeRng(seed), px = width / X;
  c.fillStyle = '#fff'; c.fillRect(0, 0, width, height); c.setTransform(px, 0, 0, -px, 0, height); const B = new Brush(c, R), sAt = (y) => profile.arcAt(y * profile.scale) * 1000;
  const wrap = (f) => { for (const o of [-X, 0, X]) { c.save(); c.translate(o, 0); f(); c.restore(); } }, rules = (y, ...w) => { let s = sAt(y); for (const k of w) { B.line([[-5, s], [X + 5, s]], k, 0.88); s += k * 0.5 + 1.9; } };
  /** n copies around; f draws in true millimetres (stretched to undo the narrowing of the wall), cell width w. */
  const ring = (y, n, f) => { const s = sAt(y), r = profile.at(s / 1000).r * 1000, k = R / r, w = TAU * r / n; for (let i = -1; i <= n; i++) { c.save(); c.translate((i + 0.5) * X / n, s); c.scale(k, 1); f(w, i); c.restore(); } };
  const fret = (y, h, n) => ring(y, n, (w) => { const t = h * 0.13, a = w * 0.42; B.line([[-w / 2, 0], [-a, 0], [-a, h], [a * 0.7, h], [a * 0.7, h * 0.3], [-a * 0.35, h * 0.3], [-a * 0.35, h * 0.64], [a * 0.2, h * 0.64]], t, 0.9); B.line([[a, h], [a, 0], [w / 2, 0]], t, 0.9); });
  // foot and lower wall
  rules(0.0085, 1.4); fret(0.0135, 8.5, 26); rules(0.027, 0.9, 2.2); rules(0.05, 2.2, 0.9);
  ring(0.058, 13, (w) => { const h = 84, o = (g, q) => { const a = []; for (const e of [-1, 1]) { const r = []; for (let i = 0; i <= 20; i++) { const t = i / 20; r.push([e * g * w * 0.47 * (t < 0.72 ? 1 + 0.32 * t : (1 + 0.23) * sqrt(max(0, 1 - ((t - 0.72) / 0.28) ** 2)) * 1 + 0), q + (h - 2 * q) * t]); } a.push(e < 0 ? r : r.reverse()); } return a[0].concat(a[1]); };
    B.shape(o(1, 0), 0.0, 1.4); B.shape(o(0.86, 3.2), 0.72, 0.7); B.shape(o(0.7, 7.5), 0, 0.8);
    B.stroke([[0, 9], [0, 40]], 1.5, 0.85); for (const g of [-1, 1]) { B.curl(g * w * 0.12, 24, w * 0.12, g > 0 ? PI : 0, g * -1.2, 1.5); B.curl(g * w * 0.15, 43, w * 0.14, g > 0 ? PI : 0, g * 1.2, 1.6); B.stroke([[0, 34], [g * w * 0.16, 54], [g * w * 0.08, 66], [0, 72]], 2.4, 0.7); } B.shape(poly(24, (t) => [2.6 * cos(t * TAU), 57 + 5 * sin(t * TAU)]), 0.8, 0.6); });
  rules(0.158, 0.9, 2.4);
  // dragon band. Origin of the band at its lower rule.
  const y0 = sAt(0.166), D = [[430, 172], [478, 176], [528, 214], [586, 212], [622, 152], [654, 82], [714, 50], [772, 92], [796, 168], [848, 220], [912, 206], [946, 140], [984, 76], [1046, 62], [1092, 112], [1126, 178], [1182, 206], [1244, 190], [1290, 206]].map(([x, y]) => [x / 1037 * X, y + y0]), K = curve(D, 160);
  const clear = (x, y, r) => K.every((p) => { let d = abs(p.x - x) % X; d = min(d, X - d); return hypot(d, p.y - y) > r; }), done = [], busy = [[352, 196, 58], [400, 172, 80], [384, 228, 52], [340, 146, 52], [470, 225, 50], [548, 150, 44], [500, 270, 36], [470, 118, 60], [860, 142, 40], [900, 270, 30], [965, 200, 40]];
  for (let i = 0; i < 6000 && done.length < 44; i++) { const s = done.length < 16 ? 16 : 10, x = rnd() * X, y = y0 + 14 + rnd() * 236, r = s * 2.7; if (!clear(x, y, r + 15) || busy.some(([a, b, q]) => { let d = abs(a / 1037 * X - x) % X; return hypot(min(d, X - d), y0 + b - y) < q + s; }) || done.some((q) => { let d = abs(q[0] - x) % X; return hypot(min(d, X - d), (q[1] - y) * 1.5) < (q[2] + s) * 2.1; })) continue; done.push([x, y, s]); const g = rnd() < 0.5 ? -1 : 1; wrap(() => cloud(B, x, y, s, g)); }
  wrap(() => { dragon(B, D, 19.5, rnd); const x = 336 / 1037 * X, y = y0 + 196; for (let i = 0; i < 9; i++) flame(B, x + cos(i / 9 * TAU) * 10, y + sin(i / 9 * TAU) * 10, i / 9 * TAU + 0.5, 25 + 7 * sin(i * 2.1), 0.85); B.shape(poly(48, (t) => [x + 12.5 * cos(t * TAU), y + 12.5 * sin(t * TAU)]), 0.22, 1.5); B.curl(x, y, 8.5, 1, 1.6, 1.9); });
  // shoulder: cloud collar hanging from the neck
  rules(0.4445, 2.2, 0.9); ring(0.453, 11, (w) => { const h = 47, L = (g) => { const a = [[-0.5, 1], [-0.47, 0.72], [-0.36, 0.6], [-0.42, 0.44], [-0.34, 0.27], [-0.2, 0.25], [-0.12, 0.3], [0, 0.02], [0.12, 0.3], [0.2, 0.25], [0.34, 0.27], [0.42, 0.44], [0.36, 0.6], [0.47, 0.72], [0.5, 1]]; return curve(a.map(([x, y]) => [x * w * g, h - (h - y * h) * g]), 90).map((p) => [p.x, p.y]); };
    B.shape(L(1), 0.78, 1.2); B.shape(L(0.8), 0, 0.8); for (const g of [-1, 1]) B.curl(g * w * 0.17, h * 0.47, w * 0.11, g > 0 ? 0 : PI, g * 1.3, 1.6); B.stroke([[0, h * 0.4], [0, h * 0.86]], 2.2, 0.8); B.shape(poly(20, (t) => [2.4 * cos(t * TAU), h * 0.68 + 3.4 * sin(t * TAU)]), 0.85, 0.5); });
  rules(0.5035, 0.9, 2.4); ring(0.5125, 22, (w) => { B.curl(0, 5, w * 0.36, 0, 1.4, 1.5); B.stroke([[w * 0.3, 4], [w * 0.6, 1.4], [w * 0.85, 4]], 1.3, 0.85); }); rules(0.529, 2.2, 0.9);
  // neck: plantain leaves
  ring(0.538, 9, (w) => { for (const [o, hh, q] of [[w / 2, 70, 0.3], [0, 84, 0]]) { const lf = (g, b) => { const a = []; for (const e of [-1, 1]) { const r = []; for (let i = 0; i <= 24; i++) { const t = i / 24; r.push([o + e * g * w * 0.44 * (1 - t ** 1.7) * (1 + 0.25 * t), b + (hh - 2.2 * b) * t]); } a.push(e < 0 ? r : r.reverse()); } return a[0].concat(a[1]); }; B.shape(lf(1, 0), 0.1 + q, 1.2); if (q) continue; B.shape(lf(0.74, 4), 0.62, 0.7); B.shape(lf(0.3, 8), 0, 0.6); for (let i = 1; i < 11; i++) for (const e of [-1, 1]) B.stroke([[o + e * w * 0.11 * (1 - i / 12), 6 + i * 6.2], [o + e * w * 0.42 * (1 - i / 11.5), 11 + i * 6.3]], 0.8, 0.8, 8); } });
  rules(0.6335, 0.9, 2); ring(0.6405, 18, (w) => { B.curl(-w * 0.12, 5.5, w * 0.27, PI, -1.35, 1.5); B.stroke([[-w * 0.4, 5], [-w * 0.55, 9], [-w * 0.75, 6]], 1.4, 0.85); }); rules(0.6568, 2.4);
  // a hint of cobalt bleeding into the glaze
  const out = new OffscreenCanvas(width, height), o = out.getContext('2d'); o.filter = `blur(${(0.16 * px).toFixed(2)}px)`; o.drawImage(canvas, 0, 0); return { canvas: out, width, height };
}
