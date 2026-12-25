/** lib/mesh/subdivide.js — Loop (triangles) and Catmull-Clark (any polygons) subdivision with boundaries and semi-sharp creases (DeRose et al. 1998). */
import { weld } from './topology.js';
import { smoothNormals, creaseNormals } from './normals.js';

/** Edges whose dihedral deviation exceeds `angle` degrees as [[a, b, sharpness], ...]. Indices refer to the mesh you pass; it must be welded. */
export function creaseEdges(mesh, angle = 40, sharpness = 10) { const faces = []; for (let i = 0; i < mesh.indices.length; i += 3) faces.push([mesh.indices[i], mesh.indices[i + 1], mesh.indices[i + 2]]); return faceCreases(mesh.positions, faces, angle, sharpness); }
function faceCreases(P, faces, angle, sharpness) {
  const nv = P.length / 3, E = new Map(), cs = Math.cos(angle * Math.PI / 180), out = [];
  const N = faces.map((f) => { const n = [0, 0, 0]; f.forEach((a, i) => { const b = f[(i + 1) % f.length]; for (let k = 0; k < 3; k++) n[k] += (P[a * 3 + (k + 1) % 3] - P[b * 3 + (k + 1) % 3]) * (P[a * 3 + (k + 2) % 3] + P[b * 3 + (k + 2) % 3]); }); const l = Math.hypot(...n) || 1; return n.map((x) => x / l); });
  faces.forEach((f, i) => f.forEach((a, j) => { const b = f[(j + 1) % f.length], k = Math.min(a, b) * nv + Math.max(a, b), o = E.get(k); if (o === undefined) E.set(k, i); else if (N[o][0] * N[i][0] + N[o][1] * N[i][1] + N[o][2] * N[i][2] < cs) out.push([a, b, sharpness]); })); return out;
}

/** One level on polygons. S = Map(edgeKey -> sharpness). tri = Loop, else Catmull-Clark. */
function step(P, faces, S, tri) {
  const nv = P.length / 3, key = (a, b) => (a < b ? a * nv + b : b * nv + a), E = new Map(), edges = [];
  faces.forEach((f, fi) => { for (let i = 0; i < f.length; i++) { const a = f[i], b = f[(i + 1) % f.length], k = key(a, b); let e = E.get(k); if (!e) { E.set(k, (e = { a, b, f: [], opp: [], s: S.get(k) || 0, id: 0 })); edges.push(e); } e.f.push(fi); if (tri) e.opp.push(f[(i + 2) % 3]); } });
  const nF = tri ? 0 : faces.length, eBase = nv + nF, O = new Float64Array((eBase + edges.length) * 3);
  if (!tri) faces.forEach((f, i) => { for (const v of f) for (let k = 0; k < 3; k++) O[(nv + i) * 3 + k] += P[v * 3 + k] / f.length; });
  const val = new Uint32Array(nv), sum = new Float64Array(nv * 3), fsum = new Float64Array(nv * 3), sharp = Array.from({ length: nv }, () => []);
  edges.forEach((e, i) => {
    e.id = eBase + i; const bd = e.f.length !== 2, s = bd ? Infinity : e.s, w = Math.min(1, s); if (s > 0) { sharp[e.a].push([e.b, s]); sharp[e.b].push([e.a, s]); } val[e.a]++; val[e.b]++;
    for (let k = 0; k < 3; k++) { const a = P[e.a * 3 + k], b = P[e.b * 3 + k], m = (a + b) / 2; sum[e.a * 3 + k] += b; sum[e.b * 3 + k] += a; let q = m; if (!bd) q = tri ? m * 0.75 + (P[e.opp[0] * 3 + k] + P[e.opp[1] * 3 + k]) / 8 : (a + b + O[(nv + e.f[0]) * 3 + k] + O[(nv + e.f[1]) * 3 + k]) / 4; O[e.id * 3 + k] = q + (m - q) * w; }
  });
  if (!tri) faces.forEach((f, i) => { for (const v of f) for (let k = 0; k < 3; k++) fsum[v * 3 + k] += O[(nv + i) * 3 + k]; });
  for (let v = 0; v < nv; v++) {
    const n = val[v], sh = sharp[v]; if (!n) { for (let k = 0; k < 3; k++) O[v * 3 + k] = P[v * 3 + k]; continue; }
    let w = 0; if (sh.length >= 2) w = Math.min(1, sh.reduce((a, x) => a + Math.min(x[1], 1e3), 0) / sh.length);
    const beta = (5 / 8 - (3 / 8 + Math.cos(2 * Math.PI / n) / 4) ** 2) / n;
    for (let k = 0; k < 3; k++) { const x = P[v * 3 + k]; let q = x; if (w < 1) q = tri ? x * (1 - n * beta) + beta * sum[v * 3 + k] : (fsum[v * 3 + k] / n + (sum[v * 3 + k] / n + x) + (n - 3) * x) / n; const c = sh.length === 2 ? x * 0.75 + (P[sh[0][0] * 3 + k] + P[sh[1][0] * 3 + k]) / 8 : x; O[v * 3 + k] = q + (c - q) * w; }
  }
  const NF = [], NS = new Map(), nn = O.length / 3, nk = (a, b) => (a < b ? a * nn + b : b * nn + a); for (const e of edges) if (e.s > 1) { NS.set(nk(e.a, e.id), e.s - 1); NS.set(nk(e.b, e.id), e.s - 1); }
  const ei = (a, b) => E.get(key(a, b)).id; faces.forEach((f, i) => { const m = f.map((a, j) => ei(a, f[(j + 1) % f.length])); if (tri) NF.push([f[0], m[0], m[2]], [f[1], m[1], m[0]], [f[2], m[2], m[1]], m); else f.forEach((a, j) => NF.push([a, m[j], nv + i, m[(j + f.length - 1) % f.length]])); });
  return { P: O, faces: NF, S: NS };
}
function run(P, faces, { levels = 2, creases, tri, normals = 'smooth' }) {
  let list = Array.isArray(creases) ? creases : creases ? faceCreases(P, faces, creases.angle ?? 40, creases.sharpness ?? 10) : []; const nv = P.length / 3; let S = new Map(list.map(([a, b, s = 10]) => [Math.min(a, b) * nv + Math.max(a, b), s]));
  for (let l = 0; l < levels; l++) ({ P, faces, S } = step(P, faces, S, tri));
  const o = { positions: Float32Array.from(P), indices: tri ? Uint32Array.from(faces.flat()) : Uint32Array.from(faces.flatMap((f) => { const o = []; for (let i = 1; i + 1 < f.length; i++) o.push(f[0], f[i], f[i + 1]); return o; })) };
  if (!tri && faces.every((f) => f.length === 4)) o.quads = Uint32Array.from(faces.flat()); return normals === 'none' ? o : typeof normals === 'number' ? creaseNormals(o, normals) : smoothNormals(o);
}
/** Loop subdivision (Loop 1987). creases: [[a,b,sharpness]] in the indices of an already welded mesh, or {angle, sharpness} to detect them. normals: 'smooth' | 'none' | crease angle. */
export function loop(mesh, opts = {}) { const m = Array.isArray(opts.creases) ? mesh : weld(mesh), f = []; for (let i = 0; i < m.indices.length; i += 3) f.push([m.indices[i], m.indices[i + 1], m.indices[i + 2]]); return run(m.positions, f, { ...opts, tri: true }); }
/** Catmull-Clark (1978) on a cage {positions, faces} or a mesh (uses mesh.quads when present, else its triangles). Output has `quads`. */
export function catmullClark(src, opts = {}) {
  if (src.faces) return run(src.positions, src.faces, { ...opts, tri: false }); const m = Array.isArray(opts.creases) ? src : weld(src), q = m.quads, f = []; if (q) for (let i = 0; i < q.length; i += 4) f.push([...q.subarray(i, i + 4)]); else for (let i = 0; i < m.indices.length; i += 3) f.push([...m.indices.subarray(i, i + 3)]); return run(m.positions, f, { ...opts, tri: false });
}
/** Flat 1→4 split without smoothing (keeps shape; adds vertices for displacement). Welds first. */
export function tessellate(mesh, levels = 1) { const m = weld(mesh); let P = Array.from(m.positions), I = Array.from(m.indices); for (let l = 0; l < levels; l++) { const M = new Map(), n = P.length / 3, J = [], mid = (a, b) => { const k = a < b ? a * n + b : b * n + a; let i = M.get(k); if (i === undefined) { i = P.length / 3; M.set(k, i); for (let c = 0; c < 3; c++) P.push((P[a * 3 + c] + P[b * 3 + c]) / 2); } return i; }; for (let i = 0; i < I.length; i += 3) { const [a, b, c] = [I[i], I[i + 1], I[i + 2]], x = mid(a, b), y = mid(b, c), z = mid(c, a); J.push(a, x, z, b, y, x, c, z, y, x, y, z); } I = J; } return smoothNormals({ positions: Float32Array.from(P), indices: Uint32Array.from(I) }); }
