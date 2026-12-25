/** lib/mesh/laplacian.js — cotangent Laplacian, mixed Voronoi mass, discrete curvatures (Meyer et al. 2003), implicit fairing (Desbrun et al. 1999). */
import { smoothNormals } from './normals.js';
const cot = (P, a, b, c) => { const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2], d = ux * vx + uy * vy + uz * vz, s = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx); return d / Math.max(s, 1e-20); };
/**
 * Welded mesh in, CSR out: { n, offsets, cols, weights, diag, mass }. weights[k] = (cot α + cot β)/2 for edge (i, cols[k]); diag[i] = Σ weights.
 * (L u)_i = Σ w_ij (u_i − u_j) is positive semi-definite; the pointwise Laplacian is −(L u)_i / mass[i].
 */
export function cotanLaplacian(mesh) {
  const P = mesh.positions, I = mesh.indices, n = P.length / 3, R = Array.from({ length: n }, () => new Map()), mass = new Float64Array(n), add = (a, b, w) => { R[a].set(b, (R[a].get(b) || 0) + w); R[b].set(a, (R[b].get(a) || 0) + w); };
  for (let i = 0; i < I.length; i += 3) {
    const v = [I[i], I[i + 1], I[i + 2]], c = [0, 1, 2].map((k) => cot(P, v[k] * 3, v[(k + 1) % 3] * 3, v[(k + 2) % 3] * 3)), l2 = [0, 1, 2].map((k) => { const a = v[(k + 1) % 3] * 3, b = v[(k + 2) % 3] * 3; return (P[a] - P[b]) ** 2 + (P[a + 1] - P[b + 1]) ** 2 + (P[a + 2] - P[b + 2]) ** 2; }); // l2[k] opposite corner k
    for (let k = 0; k < 3; k++) add(v[(k + 1) % 3], v[(k + 2) % 3], c[k] / 2);
    const A = 0.25 * Math.sqrt(Math.max(0, 2 * (l2[0] * l2[1] + l2[1] * l2[2] + l2[2] * l2[0]) - l2[0] ** 2 - l2[1] ** 2 - l2[2] ** 2)), ob = c.findIndex((x) => x < 0);
    for (let k = 0; k < 3; k++) mass[v[k]] += ob >= 0 ? (k === ob ? A / 2 : A / 4) : (l2[(k + 1) % 3] * c[(k + 1) % 3] + l2[(k + 2) % 3] * c[(k + 2) % 3]) / 8;
  }
  const offsets = new Uint32Array(n + 1); for (let i = 0; i < n; i++) offsets[i + 1] = offsets[i] + R[i].size; const cols = new Uint32Array(offsets[n]), weights = new Float32Array(offsets[n]), diag = new Float32Array(n); let k = 0;
  for (let i = 0; i < n; i++) { let s = 0; for (const [j, w] of R[i]) { cols[k] = j; weights[k++] = w; s += w; } diag[i] = s; } return { n, offsets, cols, weights, diag, mass: Float32Array.from(mass) };
}
/** Discrete curvatures of a welded closed mesh: { mean, gaussian, normal } (mean > 0 on a sphere with outward normals; Σ gaussian·mass = 2πχ). Boundary vertices give meaningless values. */
export function curvature(mesh, L = cotanLaplacian(mesh)) {
  const P = mesh.positions, I = mesh.indices, N = (mesh.normals ? mesh : smoothNormals({ positions: P, indices: I })).normals, n = L.n, mean = new Float32Array(n), gaussian = new Float32Array(n), normal = new Float32Array(n * 3), ang = new Float64Array(n);
  for (let i = 0; i < I.length; i += 3) for (let k = 0; k < 3; k++) { const v = I[i + k]; ang[v] += Math.atan2(1, cot(P, v * 3, I[i + (k + 1) % 3] * 3, I[i + (k + 2) % 3] * 3)); }
  for (let i = 0; i < n; i++) { const h = [0, 0, 0]; for (let k = L.offsets[i]; k < L.offsets[i + 1]; k++) for (let d = 0; d < 3; d++) h[d] += L.weights[k] * (P[i * 3 + d] - P[L.cols[k] * 3 + d]); const A = L.mass[i] || 1e-20, l = Math.hypot(...h), s = h[0] * N[i * 3] + h[1] * N[i * 3 + 1] + h[2] * N[i * 3 + 2] < 0 ? -1 : 1; mean[i] = s * l / (2 * A); for (let d = 0; d < 3; d++) normal[i * 3 + d] = l > 1e-12 ? s * h[d] / l : N[i * 3 + d]; gaussian[i] = (2 * Math.PI - ang[i]) / A; }
  return { mean, gaussian, normal };
}
/** Solve (M + t L) x = M b for one scalar channel by Jacobi-preconditioned conjugate gradients. */
export function diffuse(L, b, t, { tolerance = 1e-7, iterations = 500 } = {}) {
  const n = L.n, x = Float64Array.from(b), D = Float64Array.from({ length: n }, (_, i) => L.mass[i] + t * L.diag[i]), A = (u, o) => { for (let i = 0; i < n; i++) { let s = D[i] * u[i]; for (let k = L.offsets[i]; k < L.offsets[i + 1]; k++) s -= t * L.weights[k] * u[L.cols[k]]; o[i] = s; } }, r = new Float64Array(n), q = new Float64Array(n), p = new Float64Array(n); A(x, q); let rz = 0, bb = 0;
  for (let i = 0; i < n; i++) { const m = L.mass[i] * b[i]; r[i] = m - q[i]; p[i] = r[i] / D[i]; rz += r[i] * p[i]; bb += m * m / D[i]; }
  for (let it = 0; it < iterations && rz > tolerance * tolerance * bb; it++) { A(p, q); let pq = 0; for (let i = 0; i < n; i++) pq += p[i] * q[i]; const a = rz / pq; let z = 0; for (let i = 0; i < n; i++) { x[i] += a * p[i]; r[i] -= a * q[i]; z += r[i] * r[i] / D[i]; } const be = z / rz; rz = z; for (let i = 0; i < n; i++) p[i] = r[i] / D[i] + be * p[i]; }
  return x;
}
/** One unconditionally stable implicit mean-curvature-flow step on a welded mesh. `time` has units of length². keepVolume rescales about the centroid. */
export function implicitSmooth(mesh, time, { keepVolume = true } = {}) {
  const L = cotanLaplacian(mesh), P = mesh.positions, n = L.n, o = { positions: new Float32Array(P.length), indices: mesh.indices.slice() }, vol = (p) => { let s = 0; const I = mesh.indices; for (let i = 0; i < I.length; i += 3) { const a = I[i] * 3, b = I[i + 1] * 3, c = I[i + 2] * 3; s += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) + p[a + 1] * (p[b + 2] * p[c] - p[b] * p[c + 2]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]); } return s; };
  for (let d = 0; d < 3; d++) { const x = diffuse(L, Float64Array.from({ length: n }, (_, i) => P[i * 3 + d]), time); for (let i = 0; i < n; i++) o.positions[i * 3 + d] = x[i]; }
  if (keepVolume) { const c = [0, 0, 0]; let m = 0; for (let i = 0; i < n; i++) { m += L.mass[i]; for (let d = 0; d < 3; d++) c[d] += o.positions[i * 3 + d] * L.mass[i]; } const s = Math.cbrt(vol(P) / vol(o.positions)); for (let i = 0; i < n; i++) for (let d = 0; d < 3; d++) o.positions[i * 3 + d] = c[d] / m + (o.positions[i * 3 + d] - c[d] / m) * s; }
  return smoothNormals(o);
}
