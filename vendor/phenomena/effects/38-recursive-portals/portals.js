/**
 * portals.js: rectangular portals between any two places of a scene, with scale, rotation and a time offset. Standalone (no imports).
 * A portal is an aperture (centre c, normal n, up v, half size). A ray that crosses it is carried by the similarity X(p) = t + kR p to the exit,
 * where `k` is the size of the exit relative to the aperture. Applying X again and again is what makes the nested (Droste) image.
 *
 * WGSL chunk `portals(N)`: struct + uniforms are `PORTAL_FIELDS(N)` merged into your own uniform block, which must be bound as `P`.
 */
const add = (a, b) => a.map((x, i) => x + b[i]), sub = (a, b) => a.map((x, i) => x - b[i]), mul = (a, s) => a.map((x) => x * s), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], norm = (a) => mul(a, 1 / Math.hypot(...a));
/** Orthonormal [right, up, forward] of a viewer looking along `forward`. `roll` in degrees, clockwise as seen by that viewer. */
export function basis(forward, up = [0, 1, 0], roll = 0) {
  const f = norm(forward), r = norm(cross(f, up)), u = cross(r, f), a = roll * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  return [add(mul(r, c), mul(u, -s)), add(mul(r, s), mul(u, c)), f];
}
/** Similarity X(p) = t + k R p, stored as rows of kR. */
export class Similarity {
  constructor(rows, t, k) { this.rows = rows; this.t = t; this.k = k; }
  /** Maps a frame [right, up, forward] at `from` to another one at `to`, scaled by k. */
  static between(from, A, to, B, k) { const rows = [0, 1, 2].map((i) => [0, 1, 2].map((j) => k * (B[0][i] * A[0][j] + B[1][i] * A[1][j] + B[2][i] * A[2][j]))); return new Similarity(rows, sub(to, rows.map((r) => dot(r, from))), k); }
  point(p) { return add(this.rows.map((r) => dot(r, p)), this.t); }
  vector(v) { return this.rows.map((r) => dot(r, v)); }
  inverse() { const k2 = this.k ** 2, rows = [0, 1, 2].map((i) => [0, 1, 2].map((j) => this.rows[j][i] / k2)); return new Similarity(rows, mul(rows.map((r) => dot(r, this.t)), -1), 1 / this.k); }
  /** The point that the portal maps to itself: the centre of the spiral of nested images. */
  fixedPoint() { const m = this.rows.map((r, i) => [0, 1, 2].map((j) => (i === j ? 1 : 0) - r[j])), D = (a) => dot(a[0], cross(a[1], a[2])), T = (a) => [0, 1, 2].map((i) => a.map((r) => r[i])), d = D(m), c = T(m); return [0, 1, 2].map((i) => D(c.map((x, j) => (j === i ? this.t : x))) / d); }
  /** Rotation axis and angle of R. */
  axisAngle() { const r = this.rows, k = this.k, a = Math.acos(Math.min(1, Math.max(-1, ((r[0][0] + r[1][1] + r[2][2]) / k - 1) / 2))); return a < 1e-6 ? [[0, 0, 1], 0] : [norm([r[2][1] - r[1][2], r[0][2] - r[2][0], r[1][0] - r[0][1]]), a]; }
  /** Self-similar flight: s = 0 is `p`, s = 1 is the point that X maps back to p. Returns a function for points and one for directions. */
  flight() { const C = this.fixedPoint(), [ax, an] = this.axisAngle(), turn = (v, a) => add(add(mul(v, Math.cos(a)), mul(cross(ax, v), Math.sin(a))), mul(ax, dot(ax, v) * (1 - Math.cos(a)))); return { centre: C, point: (p, s) => add(C, mul(turn(sub(p, C), -an * s), this.k ** -s)), vector: (v, s) => turn(v, -an * s) }; }
}
/**
 * { center, normal, up, half: [w,h], trim, front, back }. front/back: { center, forward, up, roll, k, delay } = where a ray entering that side comes out,
 * `forward` = direction of travel there. A missing side is closed. trim = width of the picture frame.
 */
export function makePortal({ center, normal, up = [0, 1, 0], roll = 0, half, trim = 0.2, front, back }) {
  const A = basis(mul(normal, -1), up, roll), n = mul(A[2], -1), side = (e, B) => e && { X: Similarity.between(center, B, e.center, basis(e.forward, e.up, e.roll), e.k ?? 1), delay: e.delay || 0 };
  return { center, u: A[0], v: A[1], n, half, trim, front: side(front, A), back: side(back, [mul(A[0], -1), A[1], n]) };
}
export const PORTAL_FIELDS = (N) => ({ pN: 'i32', pc: `vec4f[${N}]`, pu: `vec4f[${N}]`, pv: `vec4f[${N}]`, pn: `vec4f[${N}]`, px: `vec4f[${6 * N}]`, pk: `vec4f[${N}]` });
export function packPortals(list) {
  const row = (s, i) => (s ? [...s.X.rows[i], s.X.t[i]] : [0, 0, 0, 0]);
  return { pN: list.length, pc: list.map((p) => [...p.center, p.trim]), pu: list.map((p) => [...p.u, p.half[0]]), pv: list.map((p) => [...p.v, p.half[1]]), pn: list.map((p) => [...p.n, (p.front ? 1 : 0) + (p.back ? 2 : 0)]), px: list.flatMap((p) => [p.front, p.back].flatMap((s) => [0, 1, 2].map((i) => row(s, i)))), pk: list.map((p) => [p.front?.X.k || 0, p.front?.delay || 0, p.back?.X.k || 0, p.back?.delay || 0]) };
}
export const portals = /* wgsl */`
struct Gate { t: f32, i: i32, side: i32 }   // side 0 = entered from the front, 1 = from the back
fn gateHit(p: vec3f, d: vec3f, tMax: f32) -> Gate {
  var g = Gate(tMax, -1, 0);
  for (var i = 0; i < P.pN; i++) { let n = P.pn[i].xyz; let k = dot(d, n); let q = P.pc[i].xyz - p; let t = dot(q, n) / k; if (!(t > 0.0) || t >= g.t) { continue; } let x = d * t - q; if (abs(dot(x, P.pu[i].xyz)) < P.pu[i].w && abs(dot(x, P.pv[i].xyz)) < P.pv[i].w) { g = Gate(t, i, select(0, 1, k > 0.0)); } }
  return g;
}
fn gateOpen(g: Gate) -> bool { return (i32(P.pn[g.i].w) & (1 << u32(g.side))) != 0; }
fn gateScale(g: Gate) -> f32 { return select(P.pk[g.i].x, P.pk[g.i].z, g.side == 1); }
fn gateDelay(g: Gate) -> f32 { return select(P.pk[g.i].y, P.pk[g.i].w, g.side == 1); }
fn gateVec(g: Gate, v: vec3f) -> vec3f { let j = g.i * 6 + g.side * 3; return vec3f(dot(P.px[j].xyz, v), dot(P.px[j + 1].xyz, v), dot(P.px[j + 2].xyz, v)); }
fn gatePoint(g: Gate, p: vec3f) -> vec3f { let j = g.i * 6 + g.side * 3; return gateVec(g, p) + vec3f(P.px[j].w, P.px[j + 1].w, P.px[j + 2].w); }
fn gateBack(g: Gate, p: vec3f) -> vec3f { let j = g.i * 6 + g.side * 3; let q = p - vec3f(P.px[j].w, P.px[j + 1].w, P.px[j + 2].w); let k = gateScale(g); return (P.px[j].xyz * q.x + P.px[j + 1].xyz * q.y + P.px[j + 2].xyz * q.z) / (k * k); }
`;
