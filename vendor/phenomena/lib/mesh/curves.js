/** lib/mesh/curves.js — curves, rotation-minimising frames, tubes, sweeps, polygon triangulation and bevelled extrusion. */
import { creaseNormals } from './normals.js';
const TAU = Math.PI * 2, sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], mad = (a, b, s) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], len = (a) => Math.hypot(a[0], a[1], a[2]), norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** Centripetal Catmull-Rom through points, resampled to `samples` points evenly spaced by arc length. Closed curves do not repeat the first point. */
export function spline(points, { samples = 128, closed = false, alpha = 0.5 } = {}) {
  const n = points.length, seg = closed ? n : n - 1, D = [], get = (i) => { if (closed) return points[((i % n) + n) % n]; if (i < 0) return mad(points[0], sub(points[1], points[0]), -1); if (i >= n) return mad(points[n - 1], sub(points[n - 1], points[n - 2]), 1); return points[i]; }, K = Math.max(8, Math.ceil(samples / seg * 6));
  for (let s = 0; s < seg; s++) {
    const p = [get(s - 1), get(s), get(s + 1), get(s + 2)], t = [0]; for (let i = 0; i < 3; i++) t.push(t[i] + Math.max(1e-6, len(sub(p[i + 1], p[i])) ** alpha));
    for (let k = 0; k < K; k++) { const u = t[1] + (t[2] - t[1]) * k / K, L = (a, b, x, y) => a.map((q, j) => (q * (y - u) + b[j] * (u - x)) / (y - x)), a1 = L(p[0], p[1], t[0], t[1]), a2 = L(p[1], p[2], t[1], t[2]), a3 = L(p[2], p[3], t[2], t[3]); D.push(L(L(a1, a2, t[0], t[2]), L(a2, a3, t[1], t[3]), t[1], t[2])); }
  } D.push(closed ? points[0].slice() : points[n - 1].slice()); return resample(D, samples, closed);
}
/** Sample a function f(t in 0..1) -> [x,y,z] evenly by arc length. */
export function curve(f, { samples = 128, closed = false } = {}) { const K = samples * 8, D = []; for (let i = 0; i <= K; i++) D.push(f(i / K)); return resample(D, samples, closed); }
/** Resample a dense polyline (for closed input the last point equals the first). */
export function resample(D, samples, closed = false) { const L = [0]; for (let i = 1; i < D.length; i++) L.push(L[i - 1] + len(sub(D[i], D[i - 1]))); const T = L[L.length - 1], o = [], m = closed ? samples : samples - 1; let j = 0; for (let i = 0; i < samples; i++) { const s = T * i / m; while (j < D.length - 2 && L[j + 1] < s) j++; const u = (s - L[j]) / ((L[j + 1] - L[j]) || 1); o.push(D[j].map((x, k) => x + (D[j + 1][k] - x) * Math.min(1, u))); } return o; }
export const helix = ({ radius = 0.5, height = 1, turns = 3 } = {}) => (t) => [radius * Math.cos(t * turns * TAU), (t - 0.5) * height, radius * Math.sin(t * turns * TAU)];
export const torusKnot = ({ p = 2, q = 3, radius = 0.6, tube = 0.25 } = {}) => (t) => { const a = t * TAU * p, b = t * TAU * q, r = radius + tube * Math.cos(b); return [r * Math.cos(a), tube * Math.sin(b), r * Math.sin(a)]; };

/**
 * Rotation-minimising frames by double reflection (Wang et al. 2008). Returns [{p, t, n, b, s}] with b = t × n and s = normalised arc length.
 * For closed curves the leftover holonomy angle is spread evenly so the frame closes.
 */
export function frames(points, { closed = false, up } = {}) {
  const m = points.length, at = (i) => points[(i + m) % m], T = points.map((p, i) => norm(closed || (i > 0 && i < m - 1) ? sub(at(i + 1), at(i - 1)) : i === 0 ? sub(at(1), p) : sub(p, at(i - 1))));
  for (let i = 0; i < m; i++) if (!(len(T[i]) > 0.5)) { let q = null; for (let k = 1; k < m && !q; k++) { if (i - k >= 0 && len(T[i - k]) > 0.5) q = T[i - k]; else if (i + k < m && len(sub(points[i + k], points[i])) > 0) q = norm(sub(points[i + k], points[i])); } T[i] = q || [0, 1, 0]; } // coincident points borrow a neighbour's tangent
  let r = up || (Math.abs(T[0][1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]); r = norm(mad(r, T[0], -dot(r, T[0]))); const R = [r];
  const step = (a, b, ta, tb, r) => { const v1 = sub(b, a), c1 = dot(v1, v1) || 1e-20, rl = mad(r, v1, -2 / c1 * dot(v1, r)), tl = mad(ta, v1, -2 / c1 * dot(v1, ta)), v2 = sub(tb, tl), c2 = dot(v2, v2); const q = c2 > 1e-20 ? mad(rl, v2, -2 / c2 * dot(v2, rl)) : rl; return norm(mad(q, tb, -dot(q, tb))); };
  for (let i = 0; i + 1 < m; i++) R.push(step(points[i], points[i + 1], T[i], T[i + 1], R[i]));
  let hol = 0; if (closed) { const e = step(points[m - 1], points[0], T[m - 1], T[0], R[m - 1]); hol = Math.atan2(dot(cross(e, R[0]), T[0]), dot(e, R[0])); }
  const S = [0]; for (let i = 1; i < m + (closed ? 1 : 0); i++) S.push(S[i - 1] + len(sub(at(i), at(i - 1)))); const total = S[S.length - 1] || 1;
  return points.map((p, i) => { const s = S[i] / total, a = hol * s, b0 = cross(T[i], R[i]), n = [0, 1, 2].map((k) => R[i][k] * Math.cos(a) + b0[k] * Math.sin(a)); return { p, t: T[i], n, b: cross(T[i], n), s, length: total }; });
}
/** number | array | function -> f(s in 0..1). An array with one value per point is matched to the points; any other length is spread evenly along the arc. Closed curves wrap. */
const alongFn = (r, F, closed) => {
  if (typeof r === 'function') return r; if (!(Array.isArray(r) || ArrayBuffer.isView(r))) return () => r;
  const n = r.length, k = closed ? n : n - 1, per = n === F.length; if (n < 2) return () => r[0];
  return (s) => {
    s = Math.min(1, Math.max(0, s)); let i, u;
    if (per) { let lo = 0, hi = k; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (F[m].s <= s) lo = m; else hi = m; } i = lo; const a = F[i].s, b = i + 1 < n ? F[i + 1].s : 1; u = b > a ? (s - a) / (b - a) : 0; } else { const x = s * k; i = Math.min(k - 1, Math.floor(x)); u = x - i; }
    return r[i] + (r[(i + 1) % n] - r[i]) * u; };
};

/**
 * Round tube along points with analytic normals. radius = number | array along the curve (per point when the lengths match) | (s in 0..1) => r. A radius that reaches 0 at an end closes to a point.
 * caps: 'round' | 'flat' | 'none' (ignored when closed). uv = (around, along).
 */
export function tube(points, { radius = 0.05, segments = 16, closed = false, caps = 'round', capSegments = Math.max(3, segments >> 2), up } = {}) {
  const F = frames(points, { closed, up }), m = F.length, rf = alongFn(radius, F, closed), w = segments + 1, P = [], N = [], U = [], I = [], C = [], S = []; for (let j = 0; j < w; j++) { const a = (j % segments) / segments * TAU; C.push(Math.cos(a)); S.push(Math.sin(a)); }
  const rows = [], row = (c, r, f, nt, nr, v) => { rows.push(P.length / 3); for (let j = 0; j < w; j++) { const e = [0, 1, 2].map((k) => f.n[k] * C[j] + f.b[k] * S[j]); const g = nr(e); for (let k = 0; k < 3; k++) P.push(c[k] + e[k] * r); const q = norm([0, 1, 2].map((k) => e[k] * g + f.t[k] * nt)); N.push(...q); U.push(j / segments, v); } };
  const slope = (i) => { const h = 0.5 / m, s = F[i].s, a = closed ? (s - h + 1) % 1 : Math.max(0, s - h), b = closed ? (s + h) % 1 : Math.min(1, s + h), d = closed ? 2 * h : b - a; return (rf(b) - rf(a)) / (d * F[i].length); };
  const cap = (f, r, sg, v) => { if (closed || caps === 'none' || r <= 1e-9) return []; const L = []; if (caps === 'flat') { L.push([f.p, r, 1, 0], [f.p, 0, 1, 0]); } else for (let k = 0; k <= capSegments; k++) { const a = k / capSegments * Math.PI / 2, c = k === capSegments ? 0 : Math.cos(a); L.push([mad(f.p, f.t, sg * r * Math.sin(a)), r * c, Math.sin(a), c]); } return L.map((l) => [l[0], l[1], f, sg * l[2], () => l[3], v]); };
  const start = cap(F[0], rf(0), -1, 0).reverse(), bands = []; const run = (list) => { const a = rows.length; for (const l of list) row(...l); bands.push([a, rows.length]); }; if (start.length) run(start);
  const body = rows.length; for (let i = 0; i < m; i++) { const a = F[i], q = closed ? F[(i + 1) % m] : F[Math.min(m - 1, i + 1)], o = closed ? F[(i + m - 1) % m] : F[Math.max(0, i - 1)], ds = len(sub(q.p, a.p)) + len(sub(a.p, o.p)) || 1, k = sub(q.t, o.t).map((x) => x / ds), r = Math.max(0, rf(a.s)); row(a.p, r, a, -slope(i), (e) => Math.max(0.05, 1 - r * dot(k, e)), a.s); }
  if (closed) { const s = rows.length; rows.push(P.length / 3); for (let j = 0; j < w; j++) { const src = (rows[body] + j) * 3; P.push(P[src], P[src + 1], P[src + 2]); N.push(N[src], N[src + 1], N[src + 2]); U.push(j / segments, 1); } bands.push([body, s + 1]); } else bands.push([body, rows.length]);
  if (!closed) { const e = cap(F[m - 1], rf(1), 1, 1); if (e.length) run(e); }
  const same = (a, b) => P[a * 3] === P[b * 3] && P[a * 3 + 1] === P[b * 3 + 1] && P[a * 3 + 2] === P[b * 3 + 2];
  for (const [a, b] of bands) for (let i = a; i + 1 < b; i++) for (let j = 0; j < segments; j++) { const x = rows[i] + j, y = rows[i + 1] + j; if (!same(x, x + 1)) I.push(x, x + 1, y + 1); if (!same(y, y + 1)) I.push(x, y + 1, y); }
  return { positions: Float32Array.from(P), normals: Float32Array.from(N), uvs: Float32Array.from(U), indices: Uint32Array.from(I) };
}

/**
 * Sweep a closed 2D profile ([[x,y],...], counter-clockwise) along points. x follows the frame normal, y the binormal.
 * scale = number | array | (s)=>k; twist = total radians or (s)=>angle (for closed curves a multiple of the profile's symmetry angle, or the ends do not meet). Flat caps; scale 0 at an end closes to a point. Normals split at `crease` degrees.
 */
export function sweep(profile, points, { scale = 1, twist = 0, closed = false, caps = true, crease = 40, up } = {}) {
  const pr = signedArea(profile) < 0 ? profile.slice().reverse() : profile, F = frames(points, { closed, up }), m = F.length, n = pr.length, kf = alongFn(scale, F, closed), tw = typeof twist === 'function' ? twist : (s) => twist * s, P = [], U = [], I = [];
  const L = [0]; for (let j = 0; j < n; j++) { const a = pr[j], b = pr[(j + 1) % n]; L.push(L[j] + Math.hypot(b[0] - a[0], b[1] - a[1])); }
  const size = [], rows = closed ? m + 1 : m; for (let i = 0; i < rows; i++) { const f = F[i % m], s = i === m ? 1 : f.s, a = tw(s), k = kf(s), c = Math.cos(a), q = Math.sin(a); size.push(Math.abs(k)); for (let j = 0; j <= n; j++) { const [x, y] = pr[j % n], u = (x * c - y * q) * k, v = (x * q + y * c) * k; for (let d = 0; d < 3; d++) P.push(f.p[d] + f.n[d] * u + f.b[d] * v); U.push(L[j] / L[n], s); } }
  for (let i = 0; i + 1 < rows; i++) for (let j = 0; j < n; j++) { const a = i * (n + 1) + j, b = a + n + 1; if (size[i] > 1e-9) I.push(a, a + 1, b + 1); if (size[i + 1] > 1e-9) I.push(a, b + 1, b); }
  if (!closed && caps) { const { triangles: T } = triangulate(pr); for (const [r, sg] of [[0, -1], [m - 1, 1]]) { if (size[r] <= 1e-9) continue; const base = P.length / 3; for (let j = 0; j < n; j++) { const s = (r * (n + 1) + j) * 3; P.push(P[s], P[s + 1], P[s + 2]); U.push(pr[j][0], pr[j][1]); } for (let i = 0; i < T.length; i += 3) I.push(base + T[i], base + T[i + (sg > 0 ? 1 : 2)], base + T[i + (sg > 0 ? 2 : 1)]); } }
  return creaseNormals({ positions: Float32Array.from(P), uvs: Float32Array.from(U), indices: Uint32Array.from(I) }, crease);
}

export const signedArea = (p) => { let s = 0; for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; s += a[0] * b[1] - b[0] * a[1]; } return s / 2; };
/** Ear clipping with holes (bridged, Eberly 2002). Returns { points: [[x,y]...] outer first then holes, triangles: [i,j,k...] CCW }. */
export function triangulate(outer, holes = []) {
  const points = [...outer, ...holes.flat()], rings = []; let o = 0; for (const [i, r] of [outer, ...holes].entries()) { let id = r.map((_, k) => o + k); if ((signedArea(r) > 0) !== (i === 0)) id = id.reverse(); rings.push(id); o += r.length; }
  const cr = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]), X = (i) => points[i][0]; let poly = rings[0];
  const crossSeg = (a, b, c, d) => cr(a, b, c) * cr(a, b, d) < 0 && cr(c, d, a) * cr(c, d, b) < 0;
  const hs = rings.slice(1).map((r) => { const k = r.reduce((m, v, i) => (X(v) > X(r[m]) ? i : m), 0); return [...r.slice(k), ...r.slice(0, k)]; }).sort((a, b) => X(b[0]) - X(a[0]));
  for (const [hi, h] of hs.entries()) { // nearest visible outline vertex, tested against outline and remaining holes
    const a = points[h[0]], segs = [poly, ...hs.slice(hi)]; let best = -1, bd = Infinity;
    for (let i = 0; i < poly.length; i++) { const b = points[poly[i]], d = (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2; if (d >= bd) continue; const p = points[poly[(i + poly.length - 1) % poly.length]], n = points[poly[(i + 1) % poly.length]], cone = cr(p, b, n) >= 0 ? cr(p, b, a) > 0 && cr(b, n, a) > 0 : cr(p, b, a) > 0 || cr(b, n, a) > 0; if (!cone) continue; if (segs.some((s) => s.some((v, k) => { const w = s[(k + 1) % s.length]; return crossSeg(a, b, points[v], points[w]); }))) continue; best = i; bd = d; }
    if (best < 0) throw new Error('triangulate: hole is not inside the outline'); poly = [...poly.slice(0, best + 1), ...h, h[0], ...poly.slice(best)];
  }
  const T = [], q = poly.slice(); let guard = q.length * q.length * 2, i = 0;
  while (q.length > 3 && guard-- > 0) { // pick the ear with the largest minimum angle among candidates for better triangles
    let best = -1, bs = -Infinity; const n = q.length;
    for (i = 0; i < n; i++) { const A = q[(i + n - 1) % n], B = q[i], C = q[(i + 1) % n], a = points[A], b = points[B], c = points[C], area = cr(a, b, c); if (area <= 1e-14) continue; const l = Math.max((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2, (b[0] - c[0]) ** 2 + (b[1] - c[1]) ** 2, (c[0] - a[0]) ** 2 + (c[1] - a[1]) ** 2), sc = area / l; if (sc <= bs) continue; let ok = true; for (const v of q) { if (v === A || v === B || v === C) continue; const p = points[v]; if ((p[0] === a[0] && p[1] === a[1]) || (p[0] === b[0] && p[1] === b[1]) || (p[0] === c[0] && p[1] === c[1])) continue; if (cr(a, b, p) >= 0 && cr(b, c, p) >= 0 && cr(c, a, p) >= 0) { ok = false; break; } } if (ok) { best = i; bs = sc; } }
    if (best < 0) { best = q.findIndex((_, k) => Math.abs(cr(points[q[(k + n - 1) % n]], points[q[k]], points[q[(k + 1) % n]])) <= 1e-14); if (best < 0) throw new Error('triangulate: polygon is self-intersecting'); }
    T.push(q[(best + n - 1) % n], q[best], q[(best + 1) % n]); q.splice(best, 1);
  } if (q.length === 3) T.push(...q); return { points, triangles: T };
}

/**
 * Extrude a 2D outline (any winding) with optional holes along Z, centred on z = 0. `bevel` rounds the front and back rims by insetting the caps
 * (keep it below half the thinnest feature). Closed and outward. Normals split at `crease` degrees.
 */
export function extrude(outline, { depth = 0.2, holes = [], bevel = 0, bevelSegments = 4, crease = 35 } = {}) {
  const rings = [outline, ...holes].map((r, i) => ((signedArea(r) > 0) === (i === 0) ? r : r.slice().reverse())), h = depth / 2, b = Math.min(bevel, h), P = [], I = [];
  const inset = (r, d) => r.map((p, i) => { const a = r[(i + r.length - 1) % r.length], c = r[(i + 1) % r.length], u = [p[0] - a[0], p[1] - a[1]], v = [c[0] - p[0], c[1] - p[1]], lu = Math.hypot(...u) || 1, lv = Math.hypot(...v) || 1, n1 = [-u[1] / lu, u[0] / lu], n2 = [-v[1] / lv, v[0] / lv], k = 1 + n1[0] * n2[0] + n1[1] * n2[1], s = d / Math.max(0.3, k); return [p[0] + (n1[0] + n2[0]) * s, p[1] + (n1[1] + n2[1]) * s]; });
  const layers = []; const K = b > 0 ? bevelSegments : 0; for (let i = 0; i <= K; i++) { const a = K ? i / K * Math.PI / 2 : Math.PI / 2; layers.push([b * (1 - Math.sin(a)), -h + b * (1 - Math.cos(a))]); } for (let i = K; i >= 0; i--) layers.push([layers[i][0], -layers[i][1]]);
  for (const r of rings) { const base = P.length / 3, n = r.length; for (const [d, z] of layers) for (const p of inset(r, d)) P.push(p[0], p[1], z); for (let l = 0; l + 1 < layers.length; l++) for (let j = 0; j < n; j++) { const a = base + l * n + j, c = base + l * n + (j + 1) % n; I.push(a, c, c + n, a, c + n, a + n); } }
  const cap = rings.map((r) => inset(r, layers[0][0])), T = triangulate(cap[0], cap.slice(1)); for (const z of [-h, h]) { const base = P.length / 3; for (const p of T.points) P.push(p[0], p[1], z); for (let i = 0; i < T.triangles.length; i += 3) { const [a, c, d] = [0, 1, 2].map((k) => base + T.triangles[i + k]); z > 0 ? I.push(a, c, d) : I.push(a, d, c); } }
  return creaseNormals({ positions: Float32Array.from(P), indices: Uint32Array.from(I) }, crease);
}
/** Star / gear-like outline helper. */
export const star = ({ points = 5, outer = 0.5, inner = 0.25 } = {}) => Array.from({ length: points * 2 }, (_, i) => { const a = i / (points * 2) * TAU + Math.PI / 2, r = i % 2 ? inner : outer; return [r * Math.cos(a), r * Math.sin(a)]; });
export const circle = ({ radius = 0.5, segments = 48, center = [0, 0] } = {}) => Array.from({ length: segments }, (_, i) => { const a = i / segments * TAU; return [center[0] + radius * Math.cos(a), center[1] + radius * Math.sin(a)]; });
