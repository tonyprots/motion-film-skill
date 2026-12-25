/**
 * foam.js — exact geometry of soap-bubble clusters, for ray tracing. No dependencies.
 *
 * Give every bubble the power function f_i(x) = w (|x - c_i|^2 - r_i^2) / r_i and the outside air f = 0. The bubble that owns a point is the one with the
 * smallest f; every place where the minimum changes hands is a film. When touching bubbles are spaced so that d^2 = ri^2 + rj^2 - ri rj, those films are exactly
 * Plateau's: spherical walls of curvature 1/ri - 1/rj, meeting three at a time at 120 degrees and four at a time at 109.47 degrees.
 * Along a ray each f is a quadratic, so walking from film to film is a handful of quadratic roots and never misses or needs an epsilon.
 */
export const plateauDistance = (a, b) => Math.sqrt(a * a + b * b - a * b);

/**
 * Build a cluster. `spec`: [{ r, on: [i, j, k], flip }], each new bubble touching up to three earlier ones that also touch each other. Returns [{ c, r }] centred on the origin.
 */
export function plateauCluster(spec) {
  const out = [], sub = (a, b) => a.map((x, i) => x - b[i]), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], mad = (a, b, s) => a.map((x, i) => x + b[i] * s);
  const nrm = (a) => { const l = Math.hypot(...a) || 1; return a.map((x) => x / l); }, cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  for (const { r, on = [], flip, dir = [1, 0, 0], side = [0, 1, 0] } of spec) {
    const P = on.map((i) => out[i].c), D = on.map((i) => plateauDistance(r, out[i].r)); let c = [0, 0, 0];
    if (P.length === 1) c = mad(P[0], nrm(dir), D[0]);
    else if (P.length >= 2) { // trilateration
      const ex = nrm(sub(P[1], P[0])), d = Math.hypot(...sub(P[1], P[0])), x = (D[0] ** 2 - D[1] ** 2 + d * d) / (2 * d), ref = P[2] ? sub(P[2], P[0]) : side, i = dot(ex, ref), ey = nrm(mad(ref, ex, -i));
      const j = P[2] ? dot(ey, ref) : 0, y = P[2] ? (D[0] ** 2 - D[2] ** 2 + i * i + j * j - 2 * i * x) / (2 * j) : Math.sqrt(Math.max(0, D[0] ** 2 - x * x)), ez = cross(ex, ey), z = P[2] ? Math.sqrt(Math.max(0, D[0] ** 2 - x * x - y * y)) * (flip ? -1 : 1) : 0;
      c = mad(mad(mad(P[0], ex, x), ey, y), ez, z);
    }
    out.push({ c, r });
  }
  const m = out.reduce((s, b) => mad(s, b.c, b.r ** 3), [0, 0, 0]).map((x) => x / out.reduce((s, b) => s + b.r ** 3, 0)); for (const b of out) b.c = sub(b.c, m); return out;
}

export const MAX_BUBBLES = 14;
/** Uniform fields to spread into your own block; the WGSL below reads them from `p`. */
export const FOAM_FIELDS = { count: 'u32', bub: `vec4f[${MAX_BUBBLES}]`, quad: `vec4f[${MAX_BUBBLES}]`, quad2: `vec4f[${MAX_BUBBLES}]` };
/** bubble: { c, r, strain: [xx,yy,zz,xy,xz,yz] (traceless l=2 wobble), w (weight; fade to 0 to dissolve a cell), scale, offset, yaw } */
export function foamUniforms(bubbles) {
  const z = () => Array.from({ length: MAX_BUBBLES }, () => [0, 0, 0, 0]), bub = z(), quad = z(), quad2 = z();
  bubbles.slice(0, MAX_BUBBLES).forEach((b, i) => { const s = b.strain || [0, 0, 0, 0, 0, 0]; bub[i] = [...b.c, b.r]; quad[i] = [1 + s[0], 1 + s[1], 1 + s[2], b.w ?? 1]; quad2[i] = [s[3], s[4], s[5], b.yaw || 0]; });
  return { count: Math.min(bubbles.length, MAX_BUBBLES), bub, quad, quad2 };
}
export const foamWGSL = /* wgsl */`
const OUT = ${MAX_BUBBLES}u;
alias Coefs = array<vec3f, ${MAX_BUBBLES + 1}>;
fn qmul(i: u32, v: vec3f) -> vec3f { let a = p.quad[i].xyz; let b = p.quad2[i].xyz; return vec3f(a.x * v.x + b.x * v.y + b.y * v.z, b.x * v.x + a.y * v.y + b.z * v.z, b.y * v.x + b.z * v.y + a.z * v.z); }
fn foamF(i: u32, x: vec3f) -> f32 { if (i == OUT) { return 0.0; } let v = x - p.bub[i].xyz; let r = p.bub[i].w; return (dot(v, qmul(i, v)) - r * r) * p.quad[i].w / r; }
fn foamGrad(i: u32, x: vec3f) -> vec3f { if (i == OUT) { return vec3f(0.0); } return 2.0 * qmul(i, x - p.bub[i].xyz) * p.quad[i].w / p.bub[i].w; }
fn foamCoefs(co: ptr<private, Coefs>, o: vec3f, d: vec3f) { for (var i = 0u; i < p.count; i++) { let v = o - p.bub[i].xyz; let q = qmul(i, d); let r = p.bub[i].w; (*co)[i] = vec3f(dot(d, q), 2.0 * dot(v, q), dot(v, qmul(i, v)) - r * r) * p.quad[i].w / r; } (*co)[OUT] = vec3f(0.0); }
fn foamCell(x: vec3f) -> u32 { var c = OUT; var m = 0.0; for (var i = 0u; i < p.count; i++) { let v = foamF(i, x); if (v < m) { m = v; c = i; } } return c; }
struct Cross { t: f32, cell: u32 }
// Next film after t0 for a ray inside cell 'cur': the first root at which another cell's f dips below ours. A quadratic has exactly one falling root.
fn foamNext(co: ptr<private, Coefs>, cur: u32, t0: f32) -> Cross {
  var best = Cross(1e9, cur); let k = (*co)[cur];
  for (var n = 0u; n <= p.count; n++) { let j = select(n, OUT, n == p.count); if (j == cur) { continue; } let q = (*co)[j] - k; let D = q.y * q.y - 4.0 * q.x * q.z; if (D <= 0.0) { continue; } let s = sqrt(D);
    var t: f32; if (q.y < 0.0) { t = 2.0 * q.z / (s - q.y); } else { t = (-q.y - s) / (2.0 * select(q.x, 1e-9, abs(q.x) < 1e-9)); }
    if (t > t0 && t < best.t) { best = Cross(t, j); } }
  return best;
}
// Distance from a point on the film (a|b) to the nearest Plateau border, and the in-film direction towards it.
fn foamBorder(x: vec3f, n: vec3f, a: u32, b: u32) -> vec4f {
  var r = vec4f(0.0, 0.0, 0.0, 1e9); let fa = foamF(a, x); let ga = foamGrad(a, x);
  for (var i = 0u; i <= p.count; i++) { let c = select(i, OUT, i == p.count); if (c == a || c == b) { continue; } let g = foamF(c, x) - fa; var t = ga - foamGrad(c, x); t -= n * dot(n, t); let l = max(length(t), 1e-6); if (g / l < r.w) { r = vec4f(t / l, g / l); } }
  return r;
}
`;
