/**
 * lib/rigid/convex.js — convex polyhedra: construction, plane clipping, exact mass properties and the compact `Hull` used for collision.
 * No GPU, no scene knowledge. A "solid" is { faces: [{ pts: [[x,y,z],...] CCW from outside, n: [x,y,z], d, tag }] }.
 * tag >= 0 : exterior face id;  tag < 0 : interior (cut) face, -1 - tag = index of the neighbour cell.
 */
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

export function tangents(n) { const a = Math.abs(n[0]) < 0.57 ? [1, 0, 0] : Math.abs(n[1]) < 0.57 ? [0, 1, 0] : [0, 0, 1]; const u = norm(cross(a, n)); return [u, cross(n, u)]; }
/** Sort coplanar points counter-clockwise around n and drop duplicates. */
function orderLoop(pts, n, eps) {
  const c = [0, 0, 0]; for (const p of pts) { c[0] += p[0] / pts.length; c[1] += p[1] / pts.length; c[2] += p[2] / pts.length; }
  const [u, v] = tangents(n); const s = pts.map((p) => { const r = sub(p, c); return { p, a: Math.atan2(dot(r, v), dot(r, u)) }; }).sort((a, b) => a.a - b.a).map((x) => x.p);
  const o = []; for (const p of s) { const q = o[o.length - 1]; if (!q || Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) > eps) o.push(p); }
  while (o.length > 1 && Math.hypot(...sub(o[0], o[o.length - 1])) <= eps) o.pop(); return o;
}

/** Half-space clip: keeps n·x <= d. Returns the same object when nothing is cut, null when nothing is left. */
export function clipSolid(solid, n, d, tag, eps = 1e-9) {
  const F = solid.faces; let cut = false, inside = false;
  for (let i = 0; i < F.length; i++) { const P = F[i].pts; for (let k = 0; k < P.length; k++) { const s = n[0] * P[k][0] + n[1] * P[k][1] + n[2] * P[k][2] - d; if (s > eps) cut = true; else if (s < -eps) inside = true; } }
  if (!cut) return solid; if (!inside) return null;
  const out = [], cap = [];
  for (let i = 0; i < F.length; i++) {
    const f = F[i], P = f.pts, m = P.length, s = new Array(m); let any = false, all = true;
    for (let k = 0; k < m; k++) { s[k] = n[0] * P[k][0] + n[1] * P[k][1] + n[2] * P[k][2] - d; if (s[k] > eps) all = false; else any = true; if (Math.abs(s[k]) <= eps) cap.push(P[k]); }
    if (all) { out.push(f); continue; } if (!any) continue;
    const q = [];
    for (let k = 0; k < m; k++) { const k2 = (k + 1) % m, a = s[k], b = s[k2];
      if (a <= eps) q.push(P[k]);
      if ((a > eps && b < -eps) || (a < -eps && b > eps)) { const t = a / (a - b), A = P[k], B = P[k2], x = [A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t]; q.push(x); cap.push(x); } }
    if (q.length >= 3) out.push({ ...f, pts: q });
  }
  const loop = cap.length >= 3 ? orderLoop(cap, n, eps * 4) : []; if (loop.length >= 3) out.push({ pts: loop, n: [n[0], n[1], n[2]], d, tag });
  return out.length >= 4 ? { faces: out } : null;
}

const face = (pts, tag) => { const n = [0, 0, 0]; for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; n[0] += (a[1] - b[1]) * (a[2] + b[2]); n[1] += (a[2] - b[2]) * (a[0] + b[0]); n[2] += (a[0] - b[0]) * (a[1] + b[1]); } const u = norm(n); let d = 0; for (const p of pts) d += dot(p, u) / pts.length; return { pts, n: u, d, tag }; };

/** Axis-aligned box solid. Face ids: 0 +x, 1 -x, 2 +y, 3 -y, 4 +z, 5 -z. */
export function box(size, center = [0, 0, 0]) {
  const [x, y, z] = size.map((s) => s / 2), P = (a, b, c) => [center[0] + a * x, center[1] + b * y, center[2] + c * z];
  return { faces: [face([P(1, -1, -1), P(1, 1, -1), P(1, 1, 1), P(1, -1, 1)], 0), face([P(-1, -1, 1), P(-1, 1, 1), P(-1, 1, -1), P(-1, -1, -1)], 1), face([P(-1, 1, -1), P(-1, 1, 1), P(1, 1, 1), P(1, 1, -1)], 2), face([P(-1, -1, 1), P(-1, -1, -1), P(1, -1, -1), P(1, -1, 1)], 3), face([P(-1, -1, 1), P(1, -1, 1), P(1, 1, 1), P(-1, 1, 1)], 4), face([P(1, -1, -1), P(-1, -1, -1), P(-1, 1, -1), P(1, 1, -1)], 5)] };
}
/** Extrude a convex 2D outline (CCW, [x,y]) along z, centred on z = 0. Faces: 0 front (+z), 1 back (-z), 2+i sides. */
export function prism(outline, thickness, center = [0, 0, 0]) {
  const h = thickness / 2, [cx, cy, cz] = center, n = outline.length, F = [face(outline.map((p) => [p[0] + cx, p[1] + cy, cz + h]), 0), face(outline.map((p) => [p[0] + cx, p[1] + cy, cz - h]).reverse(), 1)];
  for (let i = 0; i < n; i++) { const a = outline[i], b = outline[(i + 1) % n]; F.push(face([[a[0] + cx, a[1] + cy, cz - h], [b[0] + cx, b[1] + cy, cz - h], [b[0] + cx, b[1] + cy, cz + h], [a[0] + cx, a[1] + cy, cz + h]], 2 + i)); }
  return { faces: F };
}
/** Vertical (y) cylinder or cone frustum approximated by `sides` planes. */
export function cylinder(radius, height, sides = 24, radiusTop = radius) {
  const b = [], t = []; for (let i = 0; i < sides; i++) { const a = -i / sides * 2 * Math.PI; b.push([radius * Math.cos(a), -height / 2, radius * Math.sin(a)]); t.push([radiusTop * Math.cos(a), height / 2, radiusTop * Math.sin(a)]); }
  const F = [face(t, 0), face(b.slice().reverse(), 1)]; for (let i = 0; i < sides; i++) { const j = (i + 1) % sides; F.push(face([b[i], b[j], t[j], t[i]], 2 + i)); } return { faces: F };
}
/** Convex hull of up to ~150 points (brute force with coplanar merge; meant for authoring, not for per-frame use). */
export function hullOf(points, eps = 1e-6) {
  const n = points.length, seen = [], F = [];
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) for (let k = j + 1; k < n; k++) {
    let N = cross(sub(points[j], points[i]), sub(points[k], points[i])); const l = Math.hypot(...N); if (l < eps * eps) continue; N = N.map((x) => x / l); let d = dot(N, points[i]), pos = false, neg = false;
    for (let m = 0; m < n && !(pos && neg); m++) { const s = dot(N, points[m]) - d; if (s > eps) pos = true; else if (s < -eps) neg = true; }
    if (pos && neg) continue; if (pos) { N = N.map((x) => -x); d = -d; }
    if (seen.some((s) => dot(s.n, N) > 1 - 1e-7 && Math.abs(s.d - d) < eps * 4)) continue; seen.push({ n: N, d });
    F.push({ pts: orderLoop(points.filter((p) => Math.abs(dot(p, N) - d) <= eps * 2), N, eps), n: N, d, tag: F.length });
  }
  return { faces: F.filter((f) => f.pts.length >= 3) };
}
/** Rigidly move (and optionally scale per axis) a solid: { position, rotation (quat), scale (number | [x,y,z]) }. */
export function transformSolid(solid, { position = [0, 0, 0], rotation = [0, 0, 0, 1], scale = 1 } = {}) {
  const s = scale.length ? scale : [scale, scale, scale]; return { faces: solid.faces.map((f) => face(f.pts.map((p) => { const r = qrot(rotation, [p[0] * s[0], p[1] * s[1], p[2] * s[2]]); return [r[0] + position[0], r[1] + position[1], r[2] + position[2]]; }), f.tag)) };
}
export function qrot(q, v) { const [x, y, z, w] = q, tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]); return [v[0] + w * tx + y * tz - z * ty, v[1] + w * ty + z * tx - x * tz, v[2] + w * tz + x * ty - y * tx]; }
export function solidBounds(solid) { const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (const f of solid.faces) for (const p of f.pts) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], p[k]); } return { lo, hi }; }
export const insideSolid = (solid, p, margin = 0) => solid.faces.every((f) => dot(f.n, p) - f.d <= -margin);

/** Exact volume, centre of mass and inertia tensor about the centre of mass for unit density. inertia = [xx, yy, zz, xy, xz, yz]. */
export function massProperties(solid) {
  const o = solid.faces[0].pts[0]; let V = 0; const C = [0, 0, 0], S = [0, 0, 0, 0, 0, 0]; // S: second moments xx yy zz xy xz yz
  for (const f of solid.faces) { const a = sub(f.pts[0], o); for (let i = 1; i + 1 < f.pts.length; i++) { const b = sub(f.pts[i], o), c = sub(f.pts[i + 1], o), v = dot(a, cross(b, c)) / 6; V += v;
    const s = [a[0] + b[0] + c[0], a[1] + b[1] + c[1], a[2] + b[2] + c[2]]; for (let k = 0; k < 3; k++) C[k] += v * s[k] / 4;
    const m = (p, q) => v / 20 * (a[p] * a[q] + b[p] * b[q] + c[p] * c[q] + s[p] * s[q]); S[0] += m(0, 0); S[1] += m(1, 1); S[2] += m(2, 2); S[3] += m(0, 1); S[4] += m(0, 2); S[5] += m(1, 2); } }
  const c = C.map((x) => x / V); const xx = S[0] - V * c[0] * c[0], yy = S[1] - V * c[1] * c[1], zz = S[2] - V * c[2] * c[2];
  return { volume: V, com: [c[0] + o[0], c[1] + o[1], c[2] + o[2]], inertia: [yy + zz, xx + zz, xx + yy, -(S[3] - V * c[0] * c[1]), -(S[4] - V * c[0] * c[2]), -(S[5] - V * c[1] * c[2])] };
}
export const faceArea = (f) => { let s = [0, 0, 0]; for (let i = 1; i + 1 < f.pts.length; i++) { const c = cross(sub(f.pts[i], f.pts[0]), sub(f.pts[i + 1], f.pts[0])); s = [s[0] + c[0], s[1] + c[1], s[2] + c[2]]; } return 0.5 * Math.hypot(...s); };
export const faceCentroid = (f) => { let A = 0; const c = [0, 0, 0], a = f.pts[0]; for (let i = 1; i + 1 < f.pts.length; i++) { const b = f.pts[i], e = f.pts[i + 1], w = Math.hypot(...cross(sub(b, a), sub(e, a))); A += w; for (let k = 0; k < 3; k++) c[k] += w * (a[k] + b[k] + e[k]) / 3; } return A > 0 ? c.map((x) => x / A) : a.slice(); };

/** Immutable collision shape, recentred on its centre of mass. */
export class Hull {
  /** Copy whose faces are pulled in by about `d` metres (collision clearance); volume and inertia stay those of the full piece. */
  shrunk(d) { const h = Object.assign(new Hull(), this), s = Math.max(0.5, 1 - d / this.inradius); h.verts = this.verts.map((x) => x * s); h.radius *= s; h.inradius *= s; return h; }
  static fromSolid(solid, weld) {
    const mp = massProperties(solid), b = solidBounds(solid), size = Math.hypot(b.hi[0] - b.lo[0], b.hi[1] - b.lo[1], b.hi[2] - b.lo[2]), eps = weld ?? size * 1e-4, V = [], loops = [], planes = [], tags = [];
    const id = (p) => { for (let i = 0; i < V.length; i++) if (Math.abs(V[i][0] - p[0]) < eps && Math.abs(V[i][1] - p[1]) < eps && Math.abs(V[i][2] - p[2]) < eps) return i; V.push(p); return V.length - 1; };
    for (const f of solid.faces) { const l = []; for (const p of f.pts) { const i = id(p); if (l[l.length - 1] !== i && l[0] !== i) l.push(i); } if (l.length >= 3) { loops.push(l); planes.push(f.n); tags.push(f.tag); } }
    const h = new Hull(); h.volume = mp.volume; h.com = mp.com; h.inertia = Float64Array.from(mp.inertia); h.nv = V.length; h.nf = loops.length;
    h.verts = new Float64Array(3 * V.length); h.radius = 0; V.forEach((p, i) => { const r = sub(p, mp.com); h.verts.set(r, 3 * i); h.radius = Math.max(h.radius, Math.hypot(...r)); });
    h.normals = new Float64Array(3 * loops.length); planes.forEach((n, i) => h.normals.set(n, 3 * i)); h.tags = Int32Array.from(tags);
    h.faceStart = new Int32Array(loops.length + 1); loops.forEach((l, i) => (h.faceStart[i + 1] = h.faceStart[i] + l.length)); h.faceVerts = Int32Array.from(loops.flat());
    const E = new Map(), ed = []; loops.forEach((l, fi) => l.forEach((a, i) => { const c = l[(i + 1) % l.length], tw = E.get(c * 65536 + a); if (tw !== undefined) ed.push(c, a, tw, fi); else E.set(a * 65536 + c, fi); }));
    h.edges = Int32Array.from(ed); h.ne = ed.length / 4; h.inradius = Infinity; for (let i = 0; i < h.nf; i++) { const v = h.faceVerts[h.faceStart[i]] * 3; h.inradius = Math.min(h.inradius, h.normals[3 * i] * h.verts[v] + h.normals[3 * i + 1] * h.verts[v + 1] + h.normals[3 * i + 2] * h.verts[v + 2]); }
    return h;
  }
}
export const vec = { sub, dot, cross, norm };
