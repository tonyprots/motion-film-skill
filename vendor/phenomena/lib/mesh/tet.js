/** lib/mesh/tet.js — tetrahedral lattices for soft bodies and FEM. Every tet is positively oriented: dot(cross(b-a, c-a), d-a) > 0. */
import { bounds } from './topology.js';
import { TriBVH } from './bvh.js';
const FACES = [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]];

/** Fill in the derived arrays of { positions, tets }: surface (outward CCW triangle indices), edges, volumes (rest volume per tet). */
export function finishTets(positions, tets) {
  const n = positions.length / 3, S = new Map(), E = new Set(), volumes = new Float32Array(tets.length / 4), P = positions;
  for (let t = 0; t < tets.length; t += 4) {
    const v = [tets[t], tets[t + 1], tets[t + 2], tets[t + 3]]; volumes[t / 4] = tetVolume(P, ...v); for (const f of FACES) { const q = f.map((k) => v[k]), s = q.slice().sort((a, b) => a - b), k = `${s[0]},${s[1]},${s[2]}`; if (S.has(k)) S.delete(k); else S.set(k, q); }
    for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) E.add(Math.min(v[i], v[j]) * n + Math.max(v[i], v[j]));
  } const edges = new Uint32Array(E.size * 2); let i = 0; for (const k of E) { edges[i++] = Math.floor(k / n); edges[i++] = k % n; } return { positions, tets, surface: Uint32Array.from([...S.values()].flat()), edges, volumes };
}
export function tetVolume(P, a, b, c, d) { a *= 3; b *= 3; c *= 3; d *= 3; const x = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], y = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]], z = [P[d] - P[a], P[d + 1] - P[a + 1], P[d + 2] - P[a + 2]]; return ((x[1] * y[2] - x[2] * y[1]) * z[0] + (x[2] * y[0] - x[0] * y[2]) * z[1] + (x[0] * y[1] - x[1] * y[0]) * z[2]) / 6; }

/** Box as a conforming Kuhn lattice, six tets per cell. */
export function tetBox({ size = 1, divisions = 4 } = {}) {
  const s = size.length ? size : [size, size, size], n = divisions.length ? divisions : [divisions, divisions, divisions], P = [], T = [], id = (i, j, k) => i + (n[0] + 1) * (j + (n[1] + 1) * k); for (let k = 0; k <= n[2]; k++) for (let j = 0; j <= n[1]; j++) for (let i = 0; i <= n[0]; i++) P.push((i / n[0] - 0.5) * s[0], (j / n[1] - 0.5) * s[1], (k / n[2] - 0.5) * s[2]);
  const perm = [[0, 1, 2, 1], [1, 2, 0, 1], [2, 0, 1, 1], [0, 2, 1, -1], [2, 1, 0, -1], [1, 0, 2, -1]]; for (let k = 0; k < n[2]; k++) for (let j = 0; j < n[1]; j++) for (let i = 0; i < n[0]; i++) for (const p of perm) { const c = [i, j, k], v = [id(...c)]; for (let a = 0; a < 3; a++) { c[p[a]]++; v.push(id(...c)); } if (p[3] < 0) [v[1], v[2]] = [v[2], v[1]]; T.push(...v); }
  return finishTets(Float32Array.from(P), Uint32Array.from(T));
}

/**
 * Tetrahedralise {p : f(p) < 0} on a body-centred cubic lattice whose boundary vertices are snapped to the surface (after isosurface stuffing,
 * Labelle & Shewchuk 2007; clipped prisms are split by lowest vertex index so neighbours conform). f need not be a true distance.
 */
export function tetSolid(f, { min, max, cell }) {
  const n = [0, 1, 2].map((k) => Math.ceil((max[k] - min[k]) / cell) + 2), o = [0, 1, 2].map((k) => (min[k] + max[k]) / 2 - n[k] * cell / 2), P = [], F = [], [nx, ny, nz] = n, add = (p) => { P.push(p); F.push(f(p)); return P.length - 1; };
  for (let k = 0; k <= nz; k++) for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) add([o[0] + i * cell, o[1] + j * cell, o[2] + k * cell]); const cb = P.length; for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) add([o[0] + (i + 0.5) * cell, o[1] + (j + 0.5) * cell, o[2] + (k + 0.5) * cell]);
  const G = (i, j, k) => i + (nx + 1) * (j + (ny + 1) * k), C = (i, j, k) => cb + i + nx * (j + ny * k), raw = [];
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) for (let ax = 0; ax < 3; ax++) { const c = [i, j, k]; c[ax]++; if (c[ax] >= n[ax]) continue; const u = (ax + 1) % 3, v = (ax + 2) % 3, q = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([a, b]) => { const g = c.slice(); g[u] += a; g[v] += b; return G(...g); }), a = C(i, j, k), b = C(...c); for (let e = 0; e < 4; e++) { const t = [a, b, q[e], q[(e + 1) % 4]]; if (t.some((x) => F[x] < 0)) raw.push(t); } }
  const cut = (a, b) => { let lo = 0, hi = 1; for (let i = 0; i < 24; i++) { const m = (lo + hi) / 2, v = f(P[a].map((x, k) => x + (P[b][k] - x) * m)); if ((v < 0) === (F[a] < 0)) lo = m; else hi = m; } return (lo + hi) / 2; };
  const Fo = F.slice(), snap = new Map(); for (const t of raw) for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) { const a = t[i], b = t[j]; if ((Fo[a] < 0) === (Fo[b] < 0)) continue; const k = Math.min(a, b) * P.length + Math.max(a, b); if (snap.has(k)) continue; snap.set(k, cut(Math.min(a, b), Math.max(a, b))); }
  const np = P.length, move = new Map(); for (const [k, s] of snap) { const a = Math.floor(k / np), b = k % np, short = (a < cb) !== (b < cb), al = short ? 0.41 : 0.25, l = Math.hypot(...P[a].map((x, i) => x - P[b][i])); for (const [v, w, t] of [[a, b, s], [b, a, 1 - s]]) if (t < al && (!move.has(v) || move.get(v)[0] > t * l)) move.set(v, [t * l, P[v].map((x, i) => x + (P[w][i] - x) * t)]); } for (const [v, m] of move) { P[v] = m[1]; F[v] = 0; }
  const cuts = new Map(), cp = (a, b) => { const [x, y] = a < b ? [a, b] : [b, a], k = x * np + y; let i = cuts.get(k); if (i === undefined) { const t = cut(x, y); i = P.length; P.push(P[x].map((u, j) => u + (P[y][j] - u) * t)); cuts.set(k, i); } return i; }, T = [], tet = (a, b, c, d) => T.push([a, b, c, d]);
  const cone = (vs, tris, quads) => { const m = Math.min(...vs); for (const t of tris) if (!t.includes(m)) tet(...t, m); for (const q of quads) if (!q.includes(m)) { const r = q.indexOf(Math.min(...q)), [a, b, c, d] = [0, 1, 2, 3].map((k) => q[(r + k) % 4]); tet(a, b, c, m); tet(a, c, d, m); } };
  for (const t of raw) {
    const N = t.filter((v) => F[v] < 0), Z = t.filter((v) => F[v] === 0), X = t.filter((v) => F[v] > 0); if (!N.length) continue; if (!X.length) { tet(...t); continue; }
    if (N.length === 1) tet(N[0], ...Z, ...X.map((x) => cp(N[0], x)));
    else if (N.length === 2 && Z.length === 1) { const [a, b] = N, z = Z[0], c = cp(a, X[0]), d = cp(b, X[0]); const q = [a, b, d, c], r = q.indexOf(Math.min(...q)), [e, g, h, i] = [0, 1, 2, 3].map((k) => q[(r + k) % 4]); tet(e, g, h, z); tet(e, h, i, z); }
    else { const A = N.length === 2 ? [N[0], cp(N[0], X[0]), cp(N[0], X[1])] : N, B = N.length === 2 ? [N[1], cp(N[1], X[0]), cp(N[1], X[1])] : N.map((v) => cp(v, X[0])); cone([...A, ...B], [A, B], [0, 1, 2].map((i) => [A[i], A[(i + 1) % 3], B[(i + 1) % 3], B[i]])); }
  }
  const map = new Map(), Q = [], O = [], flat = Float32Array.from(P.flat()), eps = 1e-7 * cell ** 3; for (const t of T) { const v = tetVolume(flat, ...t); if (Math.abs(v) < eps) continue; if (v < 0) [t[0], t[1]] = [t[1], t[0]]; for (const x of t) { let i = map.get(x); if (i === undefined) { i = Q.length; map.set(x, i); Q.push(P[x]); } O.push(i); } }
  return finishTets(Float32Array.from(Q.flat()), Uint32Array.from(O));
}
/** Solid ellipsoid. radii = number | [rx, ry, rz]; cell = lattice spacing. */
export function tetEllipsoid({ radii = 0.5, cell = 0.15 } = {}) { const r = radii.length ? radii : [radii, radii, radii]; return tetSolid((p) => Math.hypot(p[0] / r[0], p[1] / r[1], p[2] / r[2]) - 1, { min: r.map((x) => -x), max: r, cell }); }
/** Solid fill of a closed outward triangle mesh. Features thinner than about 1.5 cells are lost. */
export function tetMesh(mesh, { cell = bounds(mesh).diagonal / 20 } = {}) { const b = new TriBVH(mesh), { min, max } = bounds(mesh); return tetSolid((p) => b.signedDistance(p).distance, { min, max, cell }); }
/** Barycentric embedding of points in a tet mesh, to drive a detailed render mesh: { tet: Uint32Array, weights: Float32Array(4 per point) }. Outside points use the tet where they are least outside. */
export function embed(points, tm) {
  const P = tm.positions, nt = tm.tets.length / 4, n = points.length / 3, tet = new Uint32Array(n), weights = new Float32Array(n * 4), b = bounds(tm), h = Math.max(1e-9, b.diagonal / Math.max(2, Math.cbrt(nt) * 1.5)), dim = b.size.map((s) => Math.max(1, Math.ceil(s / h))), grid = Array.from({ length: dim[0] * dim[1] * dim[2] }, () => []), cl = (x, k) => Math.max(0, Math.min(dim[k] - 1, Math.floor((x - b.min[k]) / h))), inv = new Float64Array(nt * 12);
  for (let t = 0; t < nt; t++) { const v = [0, 1, 2, 3].map((k) => { const i = tm.tets[t * 4 + k] * 3; return [P[i], P[i + 1], P[i + 2]]; }), lo = [0, 1, 2].map((k) => cl(Math.min(...v.map((q) => q[k])), k)), hi = [0, 1, 2].map((k) => cl(Math.max(...v.map((q) => q[k])), k)); for (let z = lo[2]; z <= hi[2]; z++) for (let y = lo[1]; y <= hi[1]; y++) for (let x = lo[0]; x <= hi[0]; x++) grid[x + dim[0] * (y + dim[1] * z)].push(t);
    const e = [1, 2, 3].map((k) => v[k].map((x, i) => x - v[0][i])), cr = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], c = [cr(e[1], e[2]), cr(e[2], e[0]), cr(e[0], e[1])], d = e[0][0] * c[0][0] + e[0][1] * c[0][1] + e[0][2] * c[0][2]; for (let r = 0; r < 3; r++) { for (let k = 0; k < 3; k++) inv[t * 12 + r * 4 + k] = c[r][k] / d; inv[t * 12 + r * 4 + 3] = -(c[r][0] * v[0][0] + c[r][1] * v[0][1] + c[r][2] * v[0][2]) / d; } }
  for (let i = 0; i < n; i++) { const p = [points[i * 3], points[i * 3 + 1], points[i * 3 + 2]], c = p.map((x, k) => cl(x, k)); let best = -Infinity; for (let r = 0; r < 64 && best < -1e-6; r++) { let any = false; for (let z = Math.max(0, c[2] - r); z <= Math.min(dim[2] - 1, c[2] + r); z++) for (let y = Math.max(0, c[1] - r); y <= Math.min(dim[1] - 1, c[1] + r); y++) for (let x = Math.max(0, c[0] - r); x <= Math.min(dim[0] - 1, c[0] + r); x++) { if (Math.max(Math.abs(x - c[0]), Math.abs(y - c[1]), Math.abs(z - c[2])) !== r) continue; for (const t of grid[x + dim[0] * (y + dim[1] * z)]) { any = true; const w = [0, 1, 2].map((q) => inv[t * 12 + q * 4] * p[0] + inv[t * 12 + q * 4 + 1] * p[1] + inv[t * 12 + q * 4 + 2] * p[2] + inv[t * 12 + q * 4 + 3]), w0 = 1 - w[0] - w[1] - w[2], m = Math.min(w0, ...w); if (m > best) { best = m; tet[i] = t; weights.set([w0, ...w], i * 4); } } } if (any && r > 0 && best > -Infinity) break; } }
  return { tet, weights };
}
