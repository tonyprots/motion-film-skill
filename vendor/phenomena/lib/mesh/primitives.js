/** lib/mesh/primitives.js — closed, outward (CCW) primitives with analytic normals and uvs. +Y up, centred on the origin unless noted. */
import { smoothNormals } from './normals.js';
const TAU = Math.PI * 2;

/** Grid on XZ facing +Y. */
export function plane({ width = 1, depth = 1, segments = 1 } = {}) {
  const [nx, nz] = segments.length ? segments : [segments, segments], P = [], N = [], U = [], I = [], Q = [];
  for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) { P.push((i / nx - 0.5) * width, 0, (j / nz - 0.5) * depth); N.push(0, 1, 0); U.push(i / nx, j / nz); }
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) { const a = j * (nx + 1) + i, b = a + nx + 1; I.push(a, b, b + 1, a, b + 1, a + 1); Q.push(a, b, b + 1, a + 1); }
  return { positions: Float32Array.from(P), normals: Float32Array.from(N), uvs: Float32Array.from(U), indices: Uint32Array.from(I), quads: Uint32Array.from(Q) };
}

/**
 * Box. `bevel` > 0 gives truly rounded edges and spherical corners (radius = bevel) with exact normals; `bevelSegments` per 90°/2.
 * `segments` subdivides the flat part of each side. Carries `quads` for Catmull-Clark.
 */
export function box({ size = 1, bevel = 0, bevelSegments = 3, segments = 1 } = {}) {
  const S = (size.length ? size : [size, size, size]).map((x) => x / 2), r = Math.min(bevel, ...S), ns = segments.length ? segments : [segments, segments, segments], k = r > 0 ? bevelSegments : 0;
  const line = (ax) => { // surface coordinate c, core coordinate q, bevel offset o (tangent of angle)
    const L = [], n = ns[ax], h = S[ax] - r; for (let i = k; i > 0; i--) L.push([-h, i === k ? -1 : -Math.tan(i / k * Math.PI / 4)]); for (let i = 0; i <= n; i++) L.push([-h + 2 * h * i / n, 0]); for (let i = 1; i <= k; i++) L.push([h, i === k ? 1 : Math.tan(i / k * Math.PI / 4)]); return L; };
  const lines = [line(0), line(1), line(2)], P = [], N = [], U = [], I = [], Q = [];
  for (let ax = 0; ax < 3; ax++) for (const sg of [1, -1]) {
    const u = (ax + 1) % 3, v = (ax + 2) % 3, A = lines[u], B = lines[v], base = P.length / 3, w = A.length;
    for (const b of B) for (const a of A) { const n = [0, 0, 0], q = [0, 0, 0]; n[ax] = sg; n[u] = a[1]; n[v] = b[1]; const l = Math.hypot(...n); q[ax] = sg * (S[ax] - r); q[u] = a[0]; q[v] = b[0]; for (let c = 0; c < 3; c++) { n[c] /= l; P.push(q[c] + r * n[c]); N.push(n[c]); } U.push(0.5 + 0.5 * sg * (a[0] + r * a[1]) / S[u], 0.5 + 0.5 * (b[0] + r * b[1]) / S[v]); }
    for (let j = 0; j + 1 < B.length; j++) for (let i = 0; i + 1 < w; i++) { const a = base + j * w + i, f = sg > 0 ? [a, a + 1, a + w + 1, a + w] : [a, a + w, a + w + 1, a + 1]; Q.push(...f); I.push(f[0], f[1], f[2], f[0], f[2], f[3]); }
  }
  return { positions: Float32Array.from(P), normals: Float32Array.from(N), uvs: Float32Array.from(U), indices: Uint32Array.from(I), quads: Uint32Array.from(Q) };
}

/** Geodesic sphere: icosahedron split `detail` times (20·4^detail triangles), welded, near-uniform triangles, no uvs. */
export function icosphere({ radius = 1, detail = 3 } = {}) {
  const t = (1 + Math.sqrt(5)) / 2; let P = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map((p) => p.map((x) => x / Math.hypot(1, t)));
  let F = [0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11, 1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8, 3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9, 4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1];
  for (let d = 0; d < detail; d++) {
    const m = new Map(), G = [], mid = (a, b) => { const k = a < b ? a * 1e7 + b : b * 1e7 + a; let i = m.get(k); if (i === undefined) { const q = P[a].map((x, j) => x + P[b][j]), l = Math.hypot(...q); i = P.length; P.push(q.map((x) => x / l)); m.set(k, i); } return i; };
    for (let i = 0; i < F.length; i += 3) { const [a, b, c] = [F[i], F[i + 1], F[i + 2]], x = mid(a, b), y = mid(b, c), z = mid(c, a); G.push(a, x, z, b, y, x, c, z, y, x, y, z); } F = G;
  }
  const n = Float32Array.from(P.flat()); return { positions: n.map((x) => x * radius), normals: n, indices: Uint32Array.from(F) };
}

/**
 * Surface of revolution around +Y. `profile` = [[r, y], ...] with r >= 0, listed so that the solid is on the left of travel towards +Y
 * (bottom to top along the outside). Profiles that enclose a solid are reversed for you when listed the other way; repeated points are dropped. Points on the axis (r = 0) close the shape. `closed` joins last to first (rings, torus-like).
 * Profile corners sharper than `crease` degrees become hard edges. Pass `normals` ([[nr, ny], ...]) to override. uv = (angle/2π, arc length).
 */
export function lathe({ profile, segments = 64, closed = false, crease = 30, normals } = {}) {
  let pts = profile.map(([r, y]) => [Math.max(0, r), y]); const same = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) < 1e-9 * size, size = Math.max(...pts.map((p) => p[0]), ...pts.map((p) => Math.abs(p[1])));
  const keep = pts.map((p, i) => { const j = i ? i - 1 : closed ? pts.length - 1 : -1; return j < 0 || !same(p, pts[j]) || (normals && !same(normals[i], normals[j])); }); pts = pts.filter((_, i) => keep[i]); if (normals) normals = normals.filter((_, i) => keep[i]);
  if (closed || (pts[0][0] === 0 && pts[pts.length - 1][0] === 0)) { let v = 0; pts.forEach((a, i) => { const b = pts[(i + 1) % pts.length]; v += (b[1] - a[1]) * (a[0] * a[0] + a[0] * b[0] + b[0] * b[0]); }); if (v < 0) { pts.reverse(); if (normals) normals = normals.slice().reverse(); } } // a closed solid always comes out outward
  const n = pts.length, m = closed ? n : n - 1, seg = [], len = [0];
  for (let i = 0; i < m; i++) { const a = pts[i], b = pts[(i + 1) % n], d = [b[0] - a[0], b[1] - a[1]], l = Math.hypot(...d) || 1; seg.push([d[1] / l, -d[0] / l]); len.push(len[i] + l); }
  // Each profile segment owns two rings; rings are shared between segments when the corner is smooth.
  const rings = [], ring = (i, nr, L) => { rings.push([pts[i][0], pts[i][1], nr[0], nr[1], L]); return rings.length - 1; }, cs = Math.cos(crease * Math.PI / 180), start = [], end = [];
  const joined = (i, j) => { const a = seg[i], b = seg[j]; return a[0] * b[0] + a[1] * b[1] >= cs; }, avg = (i, j, v) => { if (normals) return normals[v]; const a = seg[i], b = seg[j], x = [a[0] + b[0], a[1] + b[1]], l = Math.hypot(...x); return [x[0] / l, x[1] / l]; };
  for (let i = 0; i < m; i++) {
    const p = i > 0 ? i - 1 : closed ? m - 1 : -1, q = i < m - 1 ? i + 1 : closed ? 0 : -1, e = (i + 1) % n, sm = (a, b) => normals || joined(a, b);
    if (i > 0 && sm(p, i)) start[i] = end[i - 1]; else start[i] = ring(i, normals ? normals[i] : p >= 0 && sm(p, i) ? avg(p, i, i) : !closed && i === 0 && pts[0][0] === 0 && Math.abs(seg[0][1]) > 0.7 ? [0, Math.sign(seg[0][1])] : seg[i], len[i]);
    end[i] = ring(e, normals ? normals[e] : q >= 0 && sm(i, q) ? avg(i, q, e) : !closed && i === m - 1 && pts[e][0] === 0 && Math.abs(seg[i][1]) > 0.7 ? [0, Math.sign(seg[i][1])] : seg[i], len[i + 1]);
  }
  const P = [], N = [], U = [], I = [], w = segments + 1, T = len[m] || 1;
  for (const [r, y, nr, ny, L] of rings) for (let j = 0; j < w; j++) { const a = (j % segments) / segments * TAU, s = Math.sin(a), c = Math.cos(a); P.push(r * s, y, r * c); N.push(nr * s, ny, nr * c); U.push(j / segments, L / T); }
  for (let i = 0; i < m; i++) { const A = start[i] * w, B = end[i] * w, ra = pts[i][0], rb = pts[(i + 1) % n][0]; if (ra === 0 && rb === 0) continue; for (let j = 0; j < segments; j++) { if (ra > 0) I.push(A + j, A + j + 1, B + j + 1); if (rb > 0) I.push(A + j, B + j + 1, B + j); if (ra === 0) I[I.length - 3] = A + j; } }
  return { positions: Float32Array.from(P), normals: Float32Array.from(N), uvs: Float32Array.from(U), indices: Uint32Array.from(I) };
}
const arc = (cx, cy, r, a0, a1, n, skip = 0) => { const o = []; for (let i = skip; i <= n; i++) { const a = a0 + (a1 - a0) * i / n; o.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); } return o; };
const H = Math.PI / 2, snap0 = (p) => { for (const i of [0, p.length - 1]) if (Math.abs(p[i][0]) < 1e-9) p[i][0] = 0; return p; };

/** Latitude/longitude sphere with uvs. */
export function sphere({ radius = 1, segments = 64, rings = 32 } = {}) { const p = snap0(arc(0, 0, radius, -H, H, rings)); return lathe({ profile: p, segments, normals: p.map(([r, y]) => [r / radius, y / radius]) }); }
/** Cylinder or truncated cone (radiusTop), optional rounded rim of radius `bevel`. */
export function cylinder({ radius = 0.5, radiusTop = radius, height = 1, segments = 64, bevel = 0, bevelSegments = 4 } = {}) {
  const h = height / 2, b = Math.min(bevel, h, radius, radiusTop || radius); if (!(b > 0)) return lathe({ profile: radiusTop > 0 ? [[0, -h], [radius, -h], [radiusTop, h], [0, h]] : [[0, -h], [radius, -h], [0, h]], segments });
  const s = Math.atan2(radius - radiusTop, height), k = Math.max(2, bevelSegments); // fillet between cap and (possibly slanted) side
  const f = (R, y, sg) => { const ph = sg * H, th = s, t = b * Math.tan((sg > 0 ? H - th : H + th) / 2), cx = R - t; return arc(cx, y - sg * b, b, sg < 0 ? ph : th, sg < 0 ? th : ph, k); };
  const prof = [[0, -h], ...f(radius, -h, -1), ...(radiusTop > 0 ? f(radiusTop, h, 1) : []), [0, h]]; return lathe({ profile: prof, segments, crease: 50 / k + 20 });
}
export const cone = (o = {}) => cylinder({ ...o, radiusTop: 0 });
/** Torus around +Y. radius = ring centre, tube = tube radius. */
export function torus({ radius = 0.7, tube = 0.28, segments = 96, tubeSegments = 48 } = {}) { const p = [], n = []; for (let i = 0; i < tubeSegments; i++) { const a = i / tubeSegments * TAU, c = Math.cos(a), s = Math.sin(a); p.push([radius + tube * c, tube * s]); n.push([c, s]); } return lathe({ profile: p, normals: n, segments, closed: true }); }
/** Capsule along +Y. height = length of the straight part. */
export function capsule({ radius = 0.3, height = 0.8, segments = 48, rings = 16 } = {}) { const h = height / 2, p = snap0([...arc(0, -h, radius, -H, 0, rings), ...arc(0, h, radius, 0, H, rings)]), n = p.map(([r, y], i) => [r / radius, (y - (i <= rings ? -h : h)) / radius]); return lathe({ profile: p, normals: n, segments }); }

/* ---------------- polygon cages, for Catmull-Clark modelling: { positions, faces: number[][] } */
/** Box cage with shared vertices, subdivided into segments. */
export function boxCage({ size = 1, segments = 1 } = {}) {
  const b = box({ size, segments }), map = new Map(), P = [], id = (i) => { const p = [...b.positions.subarray(i * 3, i * 3 + 3)], k = p.map((x) => Math.round(x * 1e5)).join(); let j = map.get(k); if (j === undefined) { j = P.length / 3; map.set(k, j); P.push(...p); } return j; }, faces = [];
  for (let i = 0; i < b.quads.length; i += 4) faces.push([...b.quads.subarray(i, i + 4)].map(id)); return { positions: Float32Array.from(P), faces };
}
/** Extrude one or several faces of a cage individually along their normals. `scale` tapers the new cap, `twist` rotates it (radians). Returns a new cage; face ids keep meaning (the cap replaces the face). */
export function extrudeFaces(cage, ids, { distance = 0.5, scale = 1, twist = 0 } = {}) {
  const P = Array.from(cage.positions), faces = cage.faces.map((f) => f.slice());
  for (const id of [].concat(ids)) {
    const f = faces[id], q = f.map((v) => P.slice(v * 3, v * 3 + 3)), c = [0, 1, 2].map((k) => q.reduce((s, p) => s + p[k], 0) / q.length), n = [0, 0, 0];
    q.forEach((a, i) => { const b = q[(i + 1) % q.length]; n[0] += (a[1] - b[1]) * (a[2] + b[2]); n[1] += (a[2] - b[2]) * (a[0] + b[0]); n[2] += (a[0] - b[0]) * (a[1] + b[1]); }); const l = Math.hypot(...n); for (let k = 0; k < 3; k++) n[k] /= l;
    const base = P.length / 3, cs = Math.cos(twist), sn = Math.sin(twist);
    for (const p of q) { const d = p.map((x, k) => (x - c[k]) * scale), nd = d[0] * n[0] + d[1] * n[1] + d[2] * n[2], x = [n[1] * d[2] - n[2] * d[1], n[2] * d[0] - n[0] * d[2], n[0] * d[1] - n[1] * d[0]]; for (let k = 0; k < 3; k++) P.push(c[k] + d[k] * cs + x[k] * sn + n[k] * nd * (1 - cs) + n[k] * distance); }
    f.forEach((v, i) => { const j = (i + 1) % f.length; faces.push([v, f[j], base + j, base + i]); }); faces[id] = f.map((_, i) => base + i);
  } return { positions: Float32Array.from(P), faces };
}
/** Triangulate a cage into a mesh with smooth normals (fan per face; also provides `quads` when all faces are quads). */
export function cageToMesh(cage) { const I = [], Q = []; for (const f of cage.faces) { for (let i = 1; i + 1 < f.length; i++) I.push(f[0], f[i], f[i + 1]); if (f.length === 4) Q.push(...f); } const m = { positions: Float32Array.from(cage.positions), indices: Uint32Array.from(I) }; if (Q.length === cage.faces.length * 4) m.quads = Uint32Array.from(Q); return smoothNormals(m); }
