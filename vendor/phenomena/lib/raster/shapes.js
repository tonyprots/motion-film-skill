/**
 * lib/raster/shapes.js — small procedural mesh kit and instance packing. CPU only, no GPU or renderer dependency.
 * Every function returns { positions, normals, uvs?, indices } with CCW front faces, +Y up.
 */
const mesh = (p, i, uv) => ({ positions: new Float32Array(p), indices: new Uint32Array(i), ...(uv ? { uvs: new Float32Array(uv) } : {}) });

/** Recompute normals: faces meeting at less than `angle` degrees are smoothed together, sharper edges are split. */
export function creaseNormals(m, angle = 35) {
  const P = m.positions, I = m.indices, nf = I.length / 3, cosA = Math.cos(angle * Math.PI / 180), key = new Map(), weld = new Uint32Array(P.length / 3);
  for (let i = 0; i < weld.length; i++) { const k = `${Math.round(P[i * 3] * 1e5)},${Math.round(P[i * 3 + 1] * 1e5)},${Math.round(P[i * 3 + 2] * 1e5)}`; let v = key.get(k); if (v === undefined) key.set(k, (v = i)); weld[i] = v; }
  const fn = new Float64Array(nf * 3), adj = new Map(), ang = new Float64Array(nf * 3), ok = new Uint8Array(nf);
  for (let f = 0; f < nf; f++) {
    const [a, b, c] = [I[f * 3] * 3, I[f * 3 + 1] * 3, I[f * 3 + 2] * 3], e = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], g = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
    const n = [e[1] * g[2] - e[2] * g[1], e[2] * g[0] - e[0] * g[2], e[0] * g[1] - e[1] * g[0]], l = Math.hypot(...n); if (l < 1e-14) continue; ok[f] = 1; for (let k = 0; k < 3; k++) fn[f * 3 + k] = n[k] / l;
    for (let k = 0; k < 3; k++) { const o = I[f * 3 + k] * 3, u = I[f * 3 + (k + 1) % 3] * 3, w = I[f * 3 + (k + 2) % 3] * 3; let d = 0, lu = 0, lw = 0; for (let q = 0; q < 3; q++) { const x = P[u + q] - P[o + q], y = P[w + q] - P[o + q]; d += x * y; lu += x * x; lw += y * y; } ang[f * 3 + k] = Math.acos(Math.max(-1, Math.min(1, d / Math.sqrt(lu * lw || 1)))); const wv = weld[I[f * 3 + k]]; let L = adj.get(wv); if (!L) adj.set(wv, (L = [])); L.push(f * 3 + k); }
  }
  const op = [], on = [], ou = [], oi = [], seen = new Map();
  for (let f = 0; f < nf; f++) { if (!ok[f]) continue; for (let k = 0; k < 3; k++) {
    const v = I[f * 3 + k]; let x = 0, y = 0, z = 0; for (const c of adj.get(weld[v])) { const g = (c / 3) | 0; if (fn[f * 3] * fn[g * 3] + fn[f * 3 + 1] * fn[g * 3 + 1] + fn[f * 3 + 2] * fn[g * 3 + 2] >= cosA - 1e-9) { x += fn[g * 3] * ang[c]; y += fn[g * 3 + 1] * ang[c]; z += fn[g * 3 + 2] * ang[c]; } }
    const l = Math.hypot(x, y, z) || 1; x /= l; y /= l; z /= l; const kk = `${weld[v]},${Math.round(x * 500)},${Math.round(y * 500)},${Math.round(z * 500)}${m.uvs ? ',' + v : ''}`; let id = seen.get(kk);
    if (id === undefined) { seen.set(kk, (id = op.length / 3)); op.push(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]); on.push(x, y, z); if (m.uvs) ou.push(m.uvs[v * 2], m.uvs[v * 2 + 1]); } oi.push(id); } }
  return { ...mesh(op, oi, m.uvs && ou), normals: new Float32Array(on) };
}
/** Concatenate meshes, each optionally with { mesh, offset:[x,y,z], scale, rotateY }. */
export function merge(...parts) {
  const p = [], n = [], u = [], idx = []; const uv = parts.every((q) => (q.mesh || q).uvs);
  for (const q of parts) { const m = q.mesh || q, o = q.offset || [0, 0, 0], s = q.scale ?? 1, a = q.rotateY || 0, c = Math.cos(a), t = Math.sin(a), base = p.length / 3;
    for (let i = 0; i < m.positions.length; i += 3) { const [x, y, z] = m.positions.subarray(i, i + 3); p.push((c * x + t * z) * s + o[0], y * s + o[1], (-t * x + c * z) * s + o[2]); const [a1, b1, c1] = m.normals.subarray(i, i + 3); n.push(c * a1 + t * c1, b1, -t * a1 + c * c1); }
    if (uv) u.push(...m.uvs); for (const i of m.indices) idx.push(i + base); }
  return { ...mesh(p, idx, uv && u), normals: new Float32Array(n) };
}
/** Bounding radius about the local origin. */
export const boundingRadius = (m) => { let r = 0; const p = m.positions; for (let i = 0; i < p.length; i += 3) r = Math.max(r, p[i] ** 2 + p[i + 1] ** 2 + p[i + 2] ** 2); return Math.sqrt(r); };

/** Horizontal grid in xz with uvs 0..1. */
export function plane({ size = [1, 1], segments = [1, 1] } = {}) {
  const [w, d] = size.length ? size : [size, size], [a, b] = segments.length ? segments : [segments, segments], p = [], u = [], i = [];
  for (let y = 0; y <= b; y++) for (let x = 0; x <= a; x++) { p.push((x / a - 0.5) * w, 0, (y / b - 0.5) * d); u.push(x / a, y / b); }
  for (let y = 0; y < b; y++) for (let x = 0; x < a; x++) { const q = y * (a + 1) + x; i.push(q, q + a + 1, q + 1, q + 1, q + a + 1, q + a + 2); }
  const n = new Float32Array(p.length); for (let k = 1; k < n.length; k += 3) n[k] = 1; return { ...mesh(p, i, u), normals: n };
}
/** Revolve a profile [[radius, y], ...] about +Y. List points bottom to top along the outside (closed solids: start and end at radius 0, or repeat the first point for a ring). */
export function lathe(profile, { segments = 48, crease = 35 } = {}) {
  const p = [], i = [], m = profile.length; for (let s = 0; s < segments; s++) { const a = s / segments * Math.PI * 2, c = Math.cos(a), t = Math.sin(a); for (const [r, y] of profile) p.push(r * c, y, r * t); }
  for (let s = 0; s < segments; s++) for (let k = 0; k < m - 1; k++) { const a = s * m + k, b = ((s + 1) % segments) * m + k; i.push(a, a + 1, b, b, a + 1, b + 1); } return creaseNormals(mesh(p, i), crease);
}
export const sphere = ({ radius = 1, segments = 48, rings = 24 } = {}) => lathe(Array.from({ length: rings + 1 }, (_, k) => { const a = (k / rings - 0.5) * Math.PI; return [k === 0 || k === rings ? 0 : radius * Math.cos(a), radius * Math.sin(a)]; }), { segments, crease: 80 });
export const cylinder = ({ radius = 1, height = 1, bevel = 0.05, segments = 48, bevelSteps = 3 } = {}) => { const h = height / 2, q = []; q.push([0, -h]); for (let k = 0; k <= bevelSteps; k++) { const a = (k / bevelSteps) * Math.PI / 2; q.push([radius - bevel + bevel * Math.sin(a), -h + bevel - bevel * Math.cos(a)]); } for (let k = 0; k <= bevelSteps; k++) { const a = (k / bevelSteps) * Math.PI / 2; q.push([radius - bevel + bevel * Math.cos(a), h - bevel + bevel * Math.sin(a)]); } q.push([0, h]); return lathe(q, { segments, crease: 40 }); };
export const torus = ({ radius = 1, tube = 0.3, segments = 64, sides = 24 } = {}) => lathe(Array.from({ length: sides + 1 }, (_, k) => { const a = (k / sides) * Math.PI * 2; return [radius + tube * Math.cos(a), tube * Math.sin(a)]; }), { segments, crease: 80 });
/** Sweep a circle along a path f(t) -> [x,y,z], t in 0..1, with rotation-minimising frames and capped ends (`closed` joins them). */
export function tube(f, { radius = 0.1, segments = 128, sides = 12, closed = false } = {}) {
  const sub = (a, b) => a.map((x, k) => x - b[k]), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], nrm = (a) => { const l = Math.hypot(...a) || 1; return a.map((x) => x / l); }, cr = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const C = [], T = [], N = [], count = closed ? segments : segments + 1, p = [], i = []; for (let s = 0; s < count; s++) C.push(f(s / segments));
  for (let s = 0; s < count; s++) T.push(nrm(sub(closed ? C[(s + 1) % count] : C[Math.min(s + 1, count - 1)], closed ? C[(s + count - 1) % count] : C[Math.max(s - 1, 0)])));
  N[0] = nrm(cr(T[0], Math.abs(T[0][1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])); for (let s = 1; s < count; s++) { const d = dot(N[s - 1], T[s]); N[s] = nrm(N[s - 1].map((x, k) => x - T[s][k] * d)); }
  let twist = 0; if (closed) { const d = dot(N[count - 1], T[0]), e = nrm(N[count - 1].map((x, k) => x - T[0][k] * d)); twist = Math.atan2(dot(cr(N[0], e), T[0]), dot(N[0], e)); }
  for (let s = 0; s < count; s++) { const B = cr(T[s], N[s]), r = typeof radius === 'function' ? radius(s / segments) : radius; for (let k = 0; k < sides; k++) { const a = k / sides * Math.PI * 2 - twist * s / count; for (let q = 0; q < 3; q++) p.push(C[s][q] + r * (Math.cos(a) * N[s][q] + Math.sin(a) * B[q])); } }
  for (let s = 0; s < (closed ? count : count - 1); s++) for (let k = 0; k < sides; k++) { const a = s * sides + k, b = s * sides + (k + 1) % sides, c = ((s + 1) % count) * sides + k, d = ((s + 1) % count) * sides + (k + 1) % sides; i.push(a, b, c, c, b, d); }
  if (!closed) for (const e of [0, count - 1]) { const c = p.length / 3; p.push(...C[e]); for (let k = 0; k < sides; k++) { const a = e * sides + k, b = e * sides + (k + 1) % sides; e ? i.push(c, a, b) : i.push(c, b, a); } }
  return creaseNormals(mesh(p, i), 50);
}
/** Prism whose outline is r(theta), with optional hole and bevelled edges. The base for gears, nuts, washers and stars. */
export function radial({ outer = 1, inner = 0, height = 0.2, bevel = 0.02, segments = 64, angles, crease = 30 } = {}) {
  const R = typeof outer === 'function' ? outer : () => outer, Q = typeof inner === 'function' ? inner : () => inner, h = height / 2, A = angles || Array.from({ length: segments }, (_, i) => i / segments * Math.PI * 2), p = [], i = [], n = A.length, hole = typeof inner === 'function' || inner > 0;
  for (const a of A) { const r = R(a), q = Q(a), c = Math.cos(a), s = Math.sin(a), prof = hole ? [[q + bevel, -h], [r - bevel, -h], [r, -h + bevel], [r, h - bevel], [r - bevel, h], [q + bevel, h], [q, h - bevel], [q, -h + bevel], [q + bevel, -h]] : [[0, -h], [r - bevel, -h], [r, -h + bevel], [r, h - bevel], [r - bevel, h], [0, h]]; for (const [x, y] of prof) p.push(x * c, y, x * s); }
  const m = hole ? 9 : 6; for (let s = 0; s < n; s++) for (let k = 0; k < m - 1; k++) { const a = s * m + k, b = ((s + 1) % n) * m + k; i.push(a, a + 1, b, b, a + 1, b + 1); } return creaseNormals(mesh(p, i), crease);
}
/** Box with rounded edges and corners. */
export function roundedBox({ size = [1, 1, 1], radius = 0.08, steps = 4 } = {}) {
  const p = [], i = [], h = size.map((s) => s / 2 - radius), N = 2 * steps + 2, c = Array.from({ length: N }, (_, k) => k <= steps ? -1 + k / steps : (k - steps - 1) / steps), sg = Array.from({ length: N }, (_, k) => k <= steps ? -1 : 1);
  for (let ax = 0; ax < 3; ax++) for (const d of [-1, 1]) { const base = p.length / 3, u = (ax + 1) % 3, v = (ax + 2) % 3; for (let a = 0; a < N; a++) for (let b = 0; b < N; b++) { const t = [0, 0, 0], o = [0, 0, 0]; t[ax] = d; t[u] = Math.tan(c[a] * Math.PI / 4); t[v] = Math.tan(c[b] * Math.PI / 4); o[ax] = d * h[ax]; o[u] = sg[a] * h[u]; o[v] = sg[b] * h[v]; const l = Math.hypot(...t); p.push(...t.map((x, k) => o[k] + x / l * radius)); }
    for (let a = 0; a < N - 1; a++) for (let b = 0; b < N - 1; b++) { const q = base + a * N + b; d > 0 ? i.push(q, q + N, q + 1, q + 1, q + N, q + N + 1) : i.push(q, q + 1, q + N, q + N, q + 1, q + N + 1); } }
  return creaseNormals(mesh(p, i), 40);
}
/** Convex hull-like faceted solid: 'tetra' | 'octa' | 'icosa', flat shaded. */
export function polyhedron(kind = 'icosa', radius = 1) {
  const g = (1 + Math.sqrt(5)) / 2, D = { tetra: [[1, 1, 1, -1, -1, 1, -1, 1, -1, 1, -1, -1], [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]], octa: [[1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1], [0, 2, 4, 4, 2, 1, 1, 2, 5, 5, 2, 0, 4, 3, 0, 1, 3, 4, 5, 3, 1, 0, 3, 5]], icosa: [[-1, g, 0, 1, g, 0, -1, -g, 0, 1, -g, 0, 0, -1, g, 0, 1, g, 0, -1, -g, 0, 1, -g, g, 0, -1, g, 0, 1, -g, 0, -1, -g, 0, 1], [0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11, 1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8, 3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9, 4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1]] }[kind];
  const l = Math.hypot(D[0][0], D[0][1], D[0][2]); return creaseNormals(mesh(D[0].map((x) => x / l * radius), D[1]), 1);
}
export const INSTANCE_FLOATS = 20;
/** Pack [{ position, rotation (quat xyzw), scale (number|vec3), color (rgb|rgba), data (vec4), seed }] into the 80-byte instance layout. */
export function packInstances(list) {
  const o = new Float32Array(list.length * INSTANCE_FLOATS);
  list.forEach((e, k) => { const s = e.scale ?? 1; o.set([...(e.position || [0, 0, 0]), e.seed ?? k * 0.61803398875 % 1, ...(e.rotation || [0, 0, 0, 1]), ...(s.length ? s : [s, s, s]), k, ...(e.color || [1, 1, 1]).slice(0, 3), e.color?.[3] ?? 1, ...(e.data || [0, 0, 0, 0])], k * INSTANCE_FLOATS); }); return o;
}
