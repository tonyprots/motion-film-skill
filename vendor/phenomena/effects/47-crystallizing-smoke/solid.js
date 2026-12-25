/**
 * solid.js — turns a frozen density field into one faceted transparent solid that can be ray traced while it is still growing.
 * CPU: blur, surface nets, quadric simplification (few, large, flat facets), a BVH, and a smooth arrival-time grid.
 * GPU: at time `now` the solid is { inside the mesh } ∩ { arrival time < now }; the moving front is found by marching the arrival time inside the mesh.
 */
import { simplify, TriBVH } from '../../lib/mesh/index.js';
import { buildBoxBVH } from './boxbvh.js';

/** Binomial blur of a flat [nx,ny,nz] grid, `n` passes. */
function blur(f, [nx, ny, nz], n) {
  let a = f, b = new Float32Array(f.length); const st = [1, nx, nx * ny], N = [nx, ny, nz];
  for (let p = 0; p < n; p++) for (let ax = 0; ax < 3; ax++) { const s = st[ax]; for (let z = 0, i = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++, i++) { const c = ax === 0 ? x : ax === 1 ? y : z; b[i] = 0.5 * a[i] + 0.25 * (c > 0 ? a[i - s] : 0) + 0.25 * (c < N[ax] - 1 ? a[i + s] : 0); } [a, b] = [b, a]; }
  return a;
}
/** Naive surface nets of { f > iso }, outward triangles. */
function surfaceNets(f, [nx, ny, nz], min, h, iso) {
  const id = new Int32Array(f.length).fill(-1), P = [], I = [], at = (x, y, z) => x + nx * (y + ny * z);
  for (let z = 0; z < nz - 1; z++) for (let y = 0; y < ny - 1; y++) for (let x = 0; x < nx - 1; x++) {
    let n = 0, m = 0; const s = [0, 0, 0], v = []; for (let c = 0; c < 8; c++) { v[c] = f[at(x + (c & 1), y + ((c >> 1) & 1), z + (c >> 2))] - iso; if (v[c] > 0) m |= 1 << c; } if (m === 0 || m === 255) continue;
    for (let c = 0; c < 8; c++) for (let a = 0; a < 3; a++) { const d = c | (1 << a); if (d === c || (v[c] > 0) === (v[d] > 0)) continue; const t = v[c] / (v[c] - v[d]); for (let k = 0; k < 3; k++) s[k] += ((c >> k) & 1) + (k === a ? t : 0); n++; }
    id[at(x, y, z)] = P.length / 3; P.push(min[0] + (x + s[0] / n) * h, min[1] + (y + s[1] / n) * h, min[2] + (z + s[2] / n) * h); }
  const st = [1, nx, nx * ny];
  for (let z = 1; z < nz - 1; z++) for (let y = 1; y < ny - 1; y++) for (let x = 1; x < nx - 1; x++) { const i = at(x, y, z), s = f[i] > iso; for (let a = 0; a < 3; a++) { if (s === f[i + st[a]] > iso) continue; const u = st[(a + 1) % 3], w = st[(a + 2) % 3], q = [id[i - u - w], id[i - w], id[i], id[i - u]]; if (!s) q.reverse(); I.push(q[0], q[1], q[2], q[0], q[2], q[3]); } }
  return { positions: Float32Array.from(P), indices: Uint32Array.from(I) };
}
/** Drops closed parts smaller than `share` of the largest one (stray droplets and internal cavities). */
function largeParts(m, share) {
  const n = m.positions.length / 3, up = Int32Array.from({ length: n }, (_, i) => i), root = (i) => { while (up[i] !== i) { up[i] = up[up[i]]; i = up[i]; } return i; }, I = m.indices, P = m.positions, vol = new Float64Array(n);
  for (let t = 0; t < I.length; t += 3) { const a = root(I[t]); up[root(I[t + 1])] = a; up[root(I[t + 2])] = root(a); }
  for (let t = 0; t < I.length; t += 3) { const [a, b, c] = [I[t] * 3, I[t + 1] * 3, I[t + 2] * 3]; vol[root(I[t])] += (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) + P[a + 1] * (P[b + 2] * P[c] - P[b] * P[c + 2]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6; }
  const minVolume = share * vol.reduce((a, b) => Math.max(a, b), 0), out = []; for (let t = 0; t < I.length; t += 3) if (vol[root(I[t])] > minVolume) out.push(I[t], I[t + 1], I[t + 2]); return { positions: P, indices: Uint32Array.from(out) };
}

/**
 * @param {Float32Array} cells 12 floats per frozen cell (see FreezingGas.cells)
 * @param {{min:number[], h:number, size:number[], cell?:number, full?:number, iso?:number, smooth?:number, triangles?:number, minPart?:number}} o
 *   cell = working resolution (m), full = density at which the smoke counts as solid, smooth = blur passes
 * @returns {{mesh, distance:(p:number[])=>number, time:Float32Array, dims:number[], min:number[], step:number, last:number}}
 */
export function buildSolid(cells, { min, h, size, cell = 0.0058, full = 0.085, iso = 0.4, smooth = 3, triangles = 7000, minPart = 0.12 }) {
  const k = Math.max(1, Math.round(cell / h)), pad = 4, dims = size.map((s) => Math.ceil(s / k) + 2 * pad), H = h * k, lo = min.map((m) => m - pad * H), N = dims[0] * dims[1] * dims[2], id = new Uint32Array(cells.buffer), n = cells.length / 12;
  let f = new Float32Array(N); const T = new Float32Array(N), W = new Float32Array(N); let last = 0;
  for (let c = 0; c < n; c++) { const i = id[c * 12], x = Math.floor((i % size[0]) / k) + pad, y = Math.floor((Math.floor(i / size[0]) % size[1]) / k) + pad, z = Math.floor(Math.floor(i / (size[0] * size[1])) / k) + pad, j = x + dims[0] * (y + dims[1] * z); f[j] += Math.min(1, cells[c * 12 + 1] / full) / k ** 3; T[j] += cells[c * 12 + 2]; W[j]++; last = Math.max(last, cells[c * 12 + 2]); }
  f = blur(f, dims, smooth); const mesh = simplify(largeParts(surfaceNets(f, dims, lo.map((m) => m + H / 2), H, iso), minPart), { triangles });
  // arrival time, extended smoothly beyond the cells that froze: normalised blur, coarse levels fill what fine ones leave open
  let t = T, w = W; const out = new Float32Array(N).fill(last), done = new Uint8Array(N); for (const p of [1, 2, 4]) { t = blur(Float32Array.from(t), dims, p); w = blur(Float32Array.from(w), dims, p); for (let i = 0; i < N; i++) if (!done[i] && w[i] > 1e-3) { out[i] = t[i] / w[i]; done[i] = 1; } }
  const bvh = new TriBVH(mesh); return { mesh, distance: (p) => bvh.signedDistance(p).distance, time: out, dims, min: lo, step: H, last };
}

export class FrozenSolid {
  constructor(gpu, s) {
    const { positions: P, normals: Nn, indices: I } = s.mesh, n = I.length / 3, box = new Float32Array(Math.max(1, n) * 6), key = new Float32Array(Math.max(1, n)); this.triangles = n;
    for (let t = 0; t < n; t++) for (let k = 0; k < 3; k++) { const a = P[I[t * 3] * 3 + k], b = P[I[t * 3 + 1] * 3 + k], c = P[I[t * 3 + 2] * 3 + k]; box[t * 6 + k] = Math.min(a, b, c) - 1e-5; box[t * 6 + 3 + k] = Math.max(a, b, c) + 1e-5; }
    const { nodes, order } = buildBoxBVH(box, Array.from({ length: n }, (_, i) => i), key), rec = new Float32Array(Math.max(1, n) * 24);
    order.forEach((t, r) => { for (let v = 0; v < 3; v++) { const i = I[t * 3 + v] * 3; rec.set(P.subarray(i, i + 3), r * 24 + v * 4); rec.set(Nn.subarray(i, i + 3), r * 24 + 12 + v * 4); } });
    this.nodes = gpu.buffer(nodes.length ? nodes : new Float32Array(8)); this.tris = gpu.buffer(rec); this.time = gpu.texture({ label: 'arrival', size: s.dims, format: 'rgba16float', dim: '3d' });
    const half = new Uint16Array(s.time.length * 4), F = new Float32Array(1), B = new Uint32Array(F.buffer); for (let i = 0; i < s.time.length; i++) { F[0] = s.time[i]; const b = B[0], e = ((b >> 23) & 255) - 112; half[i * 4] = e <= 0 ? 0 : (e << 10) | ((b >> 13) & 1023); } this.time.write(half, { bytesPerPixel: 8 });
    this.U = gpu.uniforms('Solid', { lo: 'vec3f', now: 'f32', size: 'vec3f', last: 'f32', seed: 'f32', bevel: 'f32' }); this.U.set({ lo: s.min, size: s.dims.map((d) => d * s.step), last: s.last, bevel: 0.0009 }); this.smp = gpu.samplers.linear;
  }
  update({ now }) { this.U.set({ now }); }
  get binds() { return { sol: this.U, solNodes: this.nodes, solTris: this.tris, solTime: this.time, solSmp: this.smp }; }
  destroy() { this.nodes.destroy(); this.tris.destroy(); this.time.destroy(); this.U.destroy(); }
  /** WGSL: solNext(o, d, tMax) -> SolHit: next boundary of the frozen solid. `leaving` = the origin is inside it. Needs the noise chunk. */
  wgsl(group = 0, binding = 0) { const B = (i) => `@group(${group}) @binding(${binding + i}) var`; return this.U.wgsl + /* wgsl */`
struct SolNode { lo: vec3f, first: u32, hi: vec3f, info: u32 }
struct SolTri { a: vec4f, b: vec4f, c: vec4f, na: vec4f, nb: vec4f, nc: vec4f }
struct SolHit { t: f32, id: i32, normal: vec3f, leaving: bool, front: bool }
${B(0)}<uniform> sol: Solid; ${B(1)}<storage, read> solNodes: array<SolNode>; ${B(2)}<storage, read> solTris: array<SolTri>; ${B(3)} solTime: texture_3d<f32>; ${B(4)} solSmp: sampler;
/** Arrival time of the front at p. */
fn solArrival(p: vec3f) -> f32 { return textureSampleLevel(solTime, solSmp, (p - sol.lo) / sol.size, 0.0).x + 0.03 * gnoise(p * 34.0); }
fn solBox(lo: vec3f, hi: vec3f, o: vec3f, inv: vec3f, tMax: f32) -> f32 { let a = (lo - o) * inv; let b = (hi - o) * inv; let m = min(a, b); let x = max(a, b); let t0 = max(max(m.x, m.y), max(m.z, 0.0)); let t1 = min(min(x.x, x.y), min(x.z, tMax)); return select(1e9, t0, t0 <= t1); }
struct SolRay { t: f32, id: i32, uv: vec2f }
fn solMesh(o: vec3f, d: vec3f, tMin: f32, tMax: f32) -> SolRay { var h = SolRay(tMax, -1, vec2f(0.0)); let inv = 1.0 / select(d, vec3f(1e-8), abs(d) < vec3f(1e-8)); var stack: array<u32, 32>; var sp = 0u; var node = 0u;
  for (var it = 0u; it < 400u; it++) { let nd = solNodes[node]; let cnt = nd.info & 255u;
    if (cnt > 0u) { for (var i = nd.first; i < nd.first + cnt; i++) { let T = solTris[i]; let e1 = T.b.xyz - T.a.xyz; let e2 = T.c.xyz - T.a.xyz; let q = cross(d, e2); let det = dot(e1, q); if (abs(det) < 1e-14) { continue; } let s = (o - T.a.xyz) / det; let u = dot(s, q); if (u < 0.0 || u > 1.0) { continue; } let r = cross(s, e1); let v = dot(d, r); if (v < 0.0 || u + v > 1.0) { continue; } let t = dot(e2, r); if (t > tMin && t < h.t) { h = SolRay(t, i32(i), vec2f(u, v)); } } }
    else { let a = solNodes[nd.first]; let b = solNodes[nd.first + 1u]; let ta = solBox(a.lo, a.hi, o, inv, h.t); let tb = solBox(b.lo, b.hi, o, inv, h.t); if (ta < 1e8 || tb < 1e8) { if (ta < 1e8 && tb < 1e8 && sp < 32u) { stack[sp] = select(nd.first, nd.first + 1u, ta <= tb); sp++; } node = select(nd.first + 1u, nd.first, ta <= tb); continue; } }
    if (sp == 0u) { break; } sp--; node = stack[sp]; } return h; }
// Flat facet whose edges are ground to a narrow bevel.
fn solNormal(h: SolRay) -> vec3f { let T = solTris[h.id]; let c = cross(T.b.xyz - T.a.xyz, T.c.xyz - T.a.xyz); let A = length(c); let n = c / A; let w = vec3f(1.0 - h.uv.x - h.uv.y, h.uv.x, h.uv.y); let e = w * A / vec3f(distance(T.b.xyz, T.c.xyz), distance(T.a.xyz, T.c.xyz), distance(T.a.xyz, T.b.xyz));
  let s = normalize(T.na.xyz * w.x + T.nb.xyz * w.y + T.nc.xyz * w.z + 1e-6); let k = 1.0 - smoothstep(0.0, sol.bevel, min(e.x, min(e.y, e.z))); return normalize(mix(n, s, 0.7 * k * step(0.2, dot(n, s)))); }
fn solFront(o: vec3f, d: vec3f, t0: f32, t1: f32) -> f32 { let n = i32(clamp(ceil((t1 - t0) / 0.012), 1.0, 28.0)); var pt = t0; var pf = sol.now - solArrival(o + d * t0); for (var i = 1; i <= n; i++) { let t = mix(t0, t1, f32(i) / f32(n)); let f = sol.now - solArrival(o + d * t); if ((f > 0.0) != (pf > 0.0)) { return mix(pt, t, pf / (pf - f)); } pt = t; pf = f; } return -1.0; }
fn solFrontNormal(p: vec3f) -> vec3f { let e = 0.012; let g = vec3f(solArrival(p + vec3f(e, 0.0, 0.0)) - solArrival(p - vec3f(e, 0.0, 0.0)), solArrival(p + vec3f(0.0, e, 0.0)) - solArrival(p - vec3f(0.0, e, 0.0)), solArrival(p + vec3f(0.0, 0.0, e)) - solArrival(p - vec3f(0.0, 0.0, e))); let c = worley(p * 60.0).z; return normalize(normalize(g + 1e-6) + 0.9 * (fract(c * vec3f(1.0, 57.3, 331.7)) - 0.5)); }
fn solNext(o: vec3f, d: vec3f, tMax: f32) -> SolHit { var r = SolHit(tMax, -1, vec3f(0.0), false, false); if (sol.now <= 0.0) { return r; } let all = sol.now > sol.last + 0.05; var t0 = 0.0;
  for (var k = 0; k < 8; k++) { let h = solMesh(o, d, t0, tMax); if (h.id < 0) { return r; } let T = solTris[h.id]; let inside = dot(cross(T.b.xyz - T.a.xyz, T.c.xyz - T.a.xyz), d) > 0.0; var n = solNormal(h); if ((dot(n, d) > 0.0) != inside) { n = normalize(cross(T.b.xyz - T.a.xyz, T.c.xyz - T.a.xyz)); }
    if (inside && !all) { let c = solFront(o, d, t0, h.t); if (c >= 0.0) { let was = sol.now > solArrival(o + d * t0); var m = solFrontNormal(o + d * c); if ((dot(m, d) > 0.0) != was) { m = -m; } return SolHit(c, h.id, m, was, true); } }
    if (all || sol.now > solArrival(o + d * h.t)) { return SolHit(h.t, h.id, n, inside, false); } t0 = h.t + 1e-5; }
  return r; }
`; }
}
