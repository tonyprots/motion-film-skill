/**
 * vase.js — profile of a thrown baluster vase as a parametric shell. No GPU, no scene knowledge.
 * Surface parameters: angle a (radians, about +Y) and arc length s (metres) along the outer profile, from the centre of the base to the lip.
 */
const KEYS = [[0, 0.012], [0.03, 0.012], [0.056, 0.011], [0.064, 0.001], [0.069, 0], [0.074, 0.0008], [0.079, 0.007], [0.0785, 0.02], [0.074, 0.045], [0.0775, 0.08], [0.1, 0.16], [0.132, 0.25], [0.156, 0.33], [0.165, 0.39], [0.157, 0.441], [0.127, 0.48], [0.084, 0.505], [0.058, 0.528], [0.05, 0.56], [0.051, 0.6], [0.062, 0.635], [0.079, 0.655], [0.085, 0.6595]];
const N = 2048;

export class VaseProfile {
  constructor({ keys = KEYS, wall = 0.0062, foot = 0.0095, scale = 1 } = {}) {
    // centripetal-like spline: tangents limited by the shorter neighbour, so the foot ring stays crisp and nothing overshoots
    const P = [], seg = Math.ceil(N / (keys.length - 1)), L = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    const tan = keys.map((k, i) => { const a = keys[Math.max(0, i - 1)], b = keys[Math.min(keys.length - 1, i + 1)], d = L(a, b) || 1; return [(b[0] - a[0]) / d, (b[1] - a[1]) / d]; }); tan[0] = [1, 0];
    for (let i = 0; i + 1 < keys.length; i++) { const a = keys[i], b = keys[i + 1], h = L(a, b); for (let j = 0; j < seg; j++) { const t = j / seg, t2 = t * t, t3 = t2 * t; P.push([0, 1].map((k) => scale * ((2 * t3 - 3 * t2 + 1) * a[k] + (t3 - 2 * t2 + t) * h * tan[i][k] + (3 * t2 - 2 * t3) * b[k] + (t3 - t2) * h * tan[i + 1][k]))); } }
    P.push(keys.at(-1).map((x) => x * scale)); const S = [0]; for (let i = 1; i < P.length; i++) S.push(S[i - 1] + L(P[i], P[i - 1]));
    this.P = P; this.S = S; this.length = S.at(-1); this.rMax = Math.max(...P.map((p) => p[0])); this.height = Math.max(...P.map((p) => p[1])); this.wall = wall * scale; this.foot = foot * scale; this.scale = scale;
  }
  /** { r, y, tr, ty } at arc length s: radius, height and unit tangent. */
  at(s) {
    const S = this.S; let a = 0, b = S.length - 1; s = Math.min(Math.max(s, 0), this.length); while (b - a > 1) { const m = (a + b) >> 1; if (S[m] <= s) a = m; else b = m; }
    const p = this.P[a], q = this.P[b], t = (s - S[a]) / (S[b] - S[a] || 1), i = Math.max(0, a - 3), j = Math.min(S.length - 1, b + 3), d = S[j] - S[i], l = Math.hypot(this.P[j][0] - this.P[i][0], this.P[j][1] - this.P[i][1]) || d;
    return { r: p[0] + (q[0] - p[0]) * t, y: p[1] + (q[1] - p[1]) * t, tr: (this.P[j][0] - this.P[i][0]) / l, ty: (this.P[j][1] - this.P[i][1]) / l };
  }
  /** Arc length where the outside reaches height y (above the foot ring). */
  arcAt(y) { for (let i = this.P.length - 1; i > 0; i--) if (this.P[i - 1][1] <= y && this.P[i][1] >= y) { const k = (y - this.P[i - 1][1]) / (this.P[i][1] - this.P[i - 1][1] || 1); return this.S[i - 1] + k * (this.S[i] - this.S[i - 1]); } return y <= 0 ? 0 : this.length; }
  /** Outer point, outward normal, up-the-wall tangent and wall thickness. a = 0 faces +Z, increasing towards +X. */
  point(a, s) {
    const p = this.at(s), c = Math.cos(a), n = Math.sin(a), h = p.y / this.scale, k = Math.max(0, 1 - Math.abs(h - 0.03) / 0.09);
    return { p: [p.r * n, p.y, p.r * c], n: [p.ty * n, -p.tr, p.ty * c], t: [p.tr * n, p.ty, p.tr * c], w: this.wall + (this.foot - this.wall) * k };
  }
}
