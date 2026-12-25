/** lib/mesh/deform.js — CPU noise identical in construction to core/wgsl/noise, displacement that never cracks seams, Taubin smoothing. */
import { positionGroups, vertexAdjacency, clone } from './topology.js';
import { smoothNormals, creaseNormals } from './normals.js';
const u = (x) => x >>> 0, out3 = [0, 0, 0];
function pcg3(x, y, z) { x = (Math.imul(x, 1664525) + 1013904223) | 0; y = (Math.imul(y, 1664525) + 1013904223) | 0; z = (Math.imul(z, 1664525) + 1013904223) | 0; x = (x + Math.imul(y, z)) | 0; y = (y + Math.imul(z, x)) | 0; z = (z + Math.imul(x, y)) | 0; x ^= x >>> 16; y ^= y >>> 16; z ^= z >>> 16; x = (x + Math.imul(y, z)) | 0; y = (y + Math.imul(z, x)) | 0; z = (z + Math.imul(x, y)) | 0; out3[0] = (u(x) >>> 8) / 16777216; out3[1] = (u(y) >>> 8) / 16777216; out3[2] = (u(z) >>> 8) / 16777216; return out3; }
const grad = (i, j, k, x, y, z) => { const h = pcg3(i, j, k), a = h[0] * 2 - 1 + 1e-5, b = h[1] * 2 - 1 + 1e-5, c = h[2] * 2 - 1 + 1e-5, l = Math.sqrt(a * a + b * b + c * c) || 1; return (a * x + b * y + c * z) / l; };
const q5 = (t) => t * t * t * (t * (t * 6 - 15) + 10), mix = (a, b, t) => a + (b - a) * t;
/** Gradient noise, about [-1,1]; the same function as WGSL gnoise(p). */
export function noise3(x, y, z) { const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z), a = x - i, b = y - j, c = z - k, U = q5(a), V = q5(b), W = q5(c), g = (p, q, r) => grad(i + p, j + q, k + r, a - p, b - q, c - r); return 1.5 * mix(mix(mix(g(0, 0, 0), g(1, 0, 0), U), mix(g(0, 1, 0), g(1, 1, 0), U), V), mix(mix(g(0, 0, 1), g(1, 0, 1), U), mix(g(0, 1, 1), g(1, 1, 1), U), V), W); }
/** Same as WGSL fbm(p, octaves). */
export function fbm3(x, y, z, octaves = 4) { let a = 0.5, s = 0; for (let i = 0; i < octaves; i++) { s += a * noise3(x, y, z); const X = 0.8 * y - 0.6 * z, Y = -0.8 * x + 0.36 * y + 0.48 * z, Z = 0.6 * x + 0.48 * y + 0.64 * z; x = Y * 2.03 + 17.3; y = X * 2.03 + 17.3; z = Z * 2.03 + 17.3; a *= 0.5; } return s; }
/** Same as WGSL ridged(p, octaves). */
export function ridged3(x, y, z, octaves = 4) { let a = 0.5, s = 0, w = 1; for (let i = 0; i < octaves; i++) { let n = 1 - Math.abs(noise3(x, y, z)); n = n * n * w; w = Math.min(1, Math.max(0, n * 2)); s += a * n; const X = y * 2.07 + 11.7, Y = z * 2.07 + 11.7, Z = x * 2.07 + 11.7; x = X; y = Y; z = Z; a *= 0.5; } return s; }

/**
 * Move vertices: fn([x,y,z], [nx,ny,nz], index) returns a distance along the smooth normal, or an [x,y,z] offset.
 * Coincident vertices move together, so uv seams and hard edges stay closed. crease: recompute normals split at this angle (default: smooth).
 */
export function displace(mesh, fn, { crease } = {}) {
  const o = clone(mesh), P = o.positions, { remap, count, first } = positionGroups(P, 0), S = smoothNormals({ positions: P, indices: o.indices }).normals, D = new Float64Array(count * 3);
  for (let g = 0; g < count; g++) { const i = first[g] * 3, n = [S[i], S[i + 1], S[i + 2]], d = fn([P[i], P[i + 1], P[i + 2]], n, first[g]); for (let k = 0; k < 3; k++) D[g * 3 + k] = typeof d === 'number' ? n[k] * d : d[k]; }
  for (let v = 0; v < remap.length; v++) for (let k = 0; k < 3; k++) P[v * 3 + k] += D[remap[v] * 3 + k]; delete o.tangents; return crease ? creaseNormals(o, crease) : smoothNormals(o);
}
/** Taubin (1995) λ|μ smoothing: removes noise with little shrinkage. Welded mesh; boundary vertices stay fixed when pinBoundary. */
export function taubinSmooth(mesh, { iterations = 10, lambda = 0.5, mu = -0.53, pinBoundary = true } = {}) {
  const o = clone(mesh), { offsets: O, neighbors: B } = vertexAdjacency(mesh), n = O.length - 1, pin = new Uint8Array(n); if (pinBoundary) { const E = new Map(), I = mesh.indices; for (let i = 0; i < I.length; i++) { const a = I[i], b = I[i % 3 === 2 ? i - 2 : i + 1], k = Math.min(a, b) * n + Math.max(a, b); E.set(k, (E.get(k) || 0) + 1); } for (const [k, c] of E) if (c === 1) { pin[k % n] = 1; pin[Math.floor(k / n)] = 1; } }
  let P = Float64Array.from(mesh.positions), Q = P.slice(); for (let it = 0; it < iterations * 2; it++) { const f = it % 2 ? mu : lambda; for (let v = 0; v < n; v++) { const c = O[v + 1] - O[v]; for (let k = 0; k < 3; k++) { let s = 0; for (let j = O[v]; j < O[v + 1]; j++) s += P[B[j] * 3 + k]; Q[v * 3 + k] = pin[v] || !c ? P[v * 3 + k] : P[v * 3 + k] + f * (s / c - P[v * 3 + k]); } } [P, Q] = [Q, P]; }
  o.positions = Float32Array.from(P); return smoothNormals(o);
}
