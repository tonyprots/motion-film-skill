import { Batch } from './util.js';
/**
 * Matrix-free multigrid-preconditioned conjugate gradients for the variable-coefficient Poisson problem
 *     sum_faces w_f (x_i - x_j) + d_i x_i = b_i      (w: liquid-liquid faces, d: Dirichlet contribution of the free surface)
 * coef[i] = (w on the -x, -y, -z face, d). Rows with an all-zero stencil are ignored. Level 0 runs on active 8x4x4 tiles only.
 */
export class PoissonMG {
  constructor(gpu, dims, { sweeps = 2 } = {}) {
    this.gpu = gpu; this.dims = dims; this.sweeps = sweeps; this.levels = [];
    let d = dims; const F = { dims: 'vec3u', tiles: 'u32', cdims: 'vec3u', nxy: 'u32' };
    for (;;) {
      const n = d[0] * d[1] * (d[2] + 1) + 1, i = this.levels.length, c = d.map((x) => Math.ceil(x / 2));
      this.levels.push({ d, u: gpu.uniforms('Lv', F, { dims: d, tiles: (dims[0] / 8) * (dims[1] / 4) * (dims[2] / 4), cdims: c, nxy: d[0] * d[1] }), A: gpu.buffer(n * 16, { label: 'lq:A' + i }), X: i ? gpu.buffer(n * 4) : null, B: i ? gpu.buffer(n * 4) : null, R: gpu.buffer(n * 4) });
      if (Math.max(...d) <= 8 || Math.min(...d) <= 2) break; d = c;
    }
    const L0 = this.levels[0], n0 = (dims[0] * dims[1] * (dims[2] + 1) + 1) * 4;
    this.coef = L0.A; this.b = gpu.buffer(n0); this.x = gpu.buffer(n0); this.r = gpu.buffer(n0); this.z = gpu.buffer(n0); this.dir = gpu.buffer(n0); this.q = gpu.buffer(n0); L0.X = this.z; L0.B = this.r;
    this.nt = (dims[0] / 8) * (dims[1] / 4) * (dims[2] / 4);
    this.tiles = gpu.buffer(this.nt * 4); this.args = gpu.buffer(16); this.solveArgs = gpu.buffer(16); this.part = gpu.buffer(this.nt * 8); this.s = gpu.buffer(64, { label: 'lq:scalars' });
    this.P = gpu.uniforms('Pcg', { tol: 'f32' }, { tol: 1e-4 });
    const code = (U = L0.u) => /* wgsl */`
${U.wgsl}
${this.P.wgsl}
struct Sc { rz: f32, pq: f32, alpha: f32, beta: f32, rr: f32, bb: f32, done: f32, iters: f32 }
@group(0) @binding(0) var<uniform> G: Lv;
@group(0) @binding(1) var<storage, read> A: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> X: array<f32>;
@group(0) @binding(3) var<storage, read> B: array<f32>;
@group(0) @binding(4) var<storage, read_write> R: array<f32>;
@group(0) @binding(5) var<storage, read> F: array<f32>;
@group(0) @binding(6) var<storage, read_write> CA: array<vec4f>;
@group(0) @binding(7) var<storage, read> tiles: array<u32>;
@group(0) @binding(8) var<storage, read_write> part: array<vec2f>;
@group(0) @binding(9) var<storage, read_write> S: Sc;
@group(0) @binding(10) var<storage, read_write> D: array<f32>;
@group(0) @binding(11) var<storage, read_write> Q: array<f32>;
@group(0) @binding(12) var<uniform> P: Pcg;
@group(0) @binding(13) var<storage, read_write> sargs: array<u32>;
fn at(c: vec3u) -> u32 { return c.x + G.dims.x * c.y + G.nxy * c.z; }
fn tileOrg(t: u32) -> vec3u { let n = vec3u(G.dims.x / 8u, G.dims.y / 4u, 0u); return vec3u(t % n.x, (t / n.x) % n.y, t / (n.x * n.y)) * vec3u(8u, 4u, 4u); }
struct St { a: vec4f, wx: f32, wy: f32, wz: f32, dg: f32 }
fn stencil(i: u32) -> St { var s: St; s.a = A[i]; s.wx = A[i + 1u].x; s.wy = A[i + G.dims.x].y; s.wz = A[i + G.nxy].z; s.dg = s.a.x + s.a.y + s.a.z + s.a.w + s.wx + s.wy + s.wz; return s; }
fn relax(i: u32) { let s = stencil(i); if (s.dg < 1e-5) { return; }
  X[i] = (B[i] + s.a.x * X[i - 1u] + s.a.y * X[i - G.dims.x] + s.a.z * X[i - G.nxy] + s.wx * X[i + 1u] + s.wy * X[i + G.dims.x] + s.wz * X[i + G.nxy]) / s.dg; }
@compute @workgroup_size(4, 4, 4) fn redT(@builtin(workgroup_id) g: vec3u, @builtin(local_invocation_id) l: vec3u) { var c = l; c.x = l.x * 2u + ((l.y + l.z) & 1u); relax(at(tileOrg(tiles[g.x]) + c)); }
@compute @workgroup_size(4, 4, 4) fn blackT(@builtin(workgroup_id) g: vec3u, @builtin(local_invocation_id) l: vec3u) { var c = l; c.x = l.x * 2u + ((l.y + l.z + 1u) & 1u); relax(at(tileOrg(tiles[g.x]) + c)); }
@compute @workgroup_size(4, 4, 4) fn redG(@builtin(global_invocation_id) l: vec3u) { var c = l; c.x = l.x * 2u + ((l.y + l.z) & 1u); if (all(c < G.dims)) { relax(at(c)); } }
@compute @workgroup_size(4, 4, 4) fn blackG(@builtin(global_invocation_id) l: vec3u) { var c = l; c.x = l.x * 2u + ((l.y + l.z + 1u) & 1u); if (all(c < G.dims)) { relax(at(c)); } }
fn resid(i: u32) { let s = stencil(i); if (s.dg < 1e-5) { R[i] = 0.0; return; }
  R[i] = B[i] - s.dg * X[i] + s.a.x * X[i - 1u] + s.a.y * X[i - G.dims.x] + s.a.z * X[i - G.nxy] + s.wx * X[i + 1u] + s.wy * X[i + G.dims.x] + s.wz * X[i + G.nxy]; }
@compute @workgroup_size(8, 4, 4) fn residT(@builtin(workgroup_id) g: vec3u, @builtin(local_invocation_id) l: vec3u) { resid(at(tileOrg(tiles[g.x]) + l)); }
@compute @workgroup_size(4, 4, 4) fn residG(@builtin(global_invocation_id) c: vec3u) { if (all(c < G.dims)) { resid(at(c)); } }
// Coarse grid (G = fine level). Restriction is the transpose of trilinear prolongation, in integrated form.
fn cat(c: vec3u) -> u32 { return c.x + G.cdims.x * (c.y + G.cdims.y * c.z); }
@compute @workgroup_size(4, 4, 4) fn restrict_(@builtin(global_invocation_id) c: vec3u) { if (any(c >= G.cdims)) { return; } var s = 0.0;
  for (var z = 0u; z < 4u; z++) { for (var y = 0u; y < 4u; y++) { for (var x = 0u; x < 4u; x++) { let f = c * 2u + vec3u(x, y, z); if (any(f < vec3u(1u)) || any(f - 1u >= G.dims)) { continue; }
    let w = select(vec3f(0.25), vec3f(0.75), (vec3u(x, y, z) == vec3u(1u)) | (vec3u(x, y, z) == vec3u(2u))); s += w.x * w.y * w.z * F[at(f - 1u)]; } } } X[cat(c)] = s; }
fn prol(c: vec3u) { let i = at(c); let s = A[i]; if (s.x + s.y + s.z + s.w + A[i + 1u].x + A[i + G.dims.x].y + A[i + G.nxy].z < 1e-5) { return; }
  let b = vec3i(c / 2u); let o = vec3i(c & vec3u(1u)) * 2 - 1; var v = 0.0; var ws = 0.0;
  for (var k = 0u; k < 8u; k++) { let m = vec3i(vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u)); let q = b + o * m; if (any(q < vec3i(0)) || any(q >= vec3i(G.cdims))) { continue; } let w = select(vec3f(0.75), vec3f(0.25), m == vec3i(1)); v += w.x * w.y * w.z * F[cat(vec3u(q))]; } X[i] += v; }
@compute @workgroup_size(8, 4, 4) fn prolT(@builtin(workgroup_id) g: vec3u, @builtin(local_invocation_id) l: vec3u) { prol(tileOrg(tiles[g.x]) + l); }
@compute @workgroup_size(4, 4, 4) fn prolG(@builtin(global_invocation_id) c: vec3u) { if (all(c < G.dims)) { prol(c); } }
fn fA(c: vec3u) -> vec4f { if (any(c >= G.dims)) { return vec4f(0.0); } return A[at(c)]; }
@compute @workgroup_size(4, 4, 4) fn coarsen(@builtin(global_invocation_id) c: vec3u) { if (any(c >= G.cdims)) { return; } var o = vec4f(0.0); let f = c * 2u;
  for (var k = 0u; k < 8u; k++) { let m = vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u); let a = fA(f + m); o += vec4f(select(vec3f(0.0), a.xyz, m == vec3u(0u)), a.w); } CA[cat(c)] = 0.5 * o; }
// ---- conjugate gradients on the active tiles
var<workgroup> w2: array<vec2f, 128>;
fn sumTile(l: u32, t: u32) { workgroupBarrier(); for (var s = 64u; s > 0u; s >>= 1u) { if (l < s) { w2[l] += w2[l + s]; } workgroupBarrier(); } if (l == 0u) { part[t] = w2[0]; } }
@compute @workgroup_size(8, 4, 4) fn init(@builtin(workgroup_id) g: vec3u, @builtin(local_invocation_id) l: vec3u, @builtin(local_invocation_index) li: u32) { let t = tiles[g.x]; let i = at(tileOrg(t) + l); let v = select(0.0, B[i], stencil(i).dg >= 1e-5); R[i] = v; X[i] = 0.0; w2[li] = vec2f(v * v, 0.0); sumTile(li, t); }
@compute @workgroup_size(8, 4, 4) fn dotRZ(@builtin(workgroup_id) g: vec3u, @builtin(local_invocation_id) l: vec3u, @builtin(local_invocation_index) li: u32) { let t = tiles[g.x]; let i = at(tileOrg(t) + l); w2[li] = vec2f(B[i] * F[i], 0.0); sumTile(li, t); }
@compute @workgroup_size(8, 4, 4) fn dirUpd(@builtin(workgroup_id) g: vec3u, @builtin(local_invocation_id) l: vec3u) { let i = at(tileOrg(tiles[g.x]) + l); D[i] = F[i] + S.beta * D[i]; }
@compute @workgroup_size(8, 4, 4) fn apply(@builtin(workgroup_id) g: vec3u, @builtin(local_invocation_id) l: vec3u, @builtin(local_invocation_index) li: u32) { let t = tiles[g.x]; let i = at(tileOrg(t) + l); let s = stencil(i); var q = 0.0;
  if (s.dg >= 1e-5) { q = s.dg * D[i] - (s.a.x * D[i - 1u] + s.a.y * D[i - G.dims.x] + s.a.z * D[i - G.nxy] + s.wx * D[i + 1u] + s.wy * D[i + G.dims.x] + s.wz * D[i + G.nxy]); } Q[i] = q; w2[li] = vec2f(q * D[i], 0.0); sumTile(li, t); }
@compute @workgroup_size(8, 4, 4) fn advanceX(@builtin(workgroup_id) g: vec3u, @builtin(local_invocation_id) l: vec3u, @builtin(local_invocation_index) li: u32) { let t = tiles[g.x]; let i = at(tileOrg(t) + l); X[i] += S.alpha * D[i]; let r = R[i] - S.alpha * Q[i]; R[i] = r; w2[li] = vec2f(r * r, 0.0); sumTile(li, t); }
var<workgroup> w3: array<f32, 256>;
fn total(l: u32) { var s = 0.0; for (var t = l; t < G.tiles; t += 256u) { s += part[t].x; } w3[l] = s; workgroupBarrier(); for (var k = 128u; k > 0u; k >>= 1u) { if (l < k) { w3[l] += w3[l + k]; } workgroupBarrier(); } }
@compute @workgroup_size(256) fn sInit(@builtin(local_invocation_index) l: u32) { total(l); if (l == 0u) { S.bb = w3[0]; S.rr = w3[0]; S.done = 0.0; S.iters = 0.0; S.beta = 0.0; S.rz = 0.0; if (w3[0] < 1e-20) { S.done = 1.0; sargs[0] = 0u; } } }
@compute @workgroup_size(256) fn sBeta(@builtin(local_invocation_index) l: u32) { total(l); if (l == 0u && S.done == 0.0) { S.beta = select(0.0, w3[0] / S.rz, S.rz > 0.0); S.rz = w3[0]; } }
@compute @workgroup_size(256) fn sAlpha(@builtin(local_invocation_index) l: u32) { total(l); if (l == 0u && S.done == 0.0) { S.alpha = select(0.0, S.rz / w3[0], w3[0] > 0.0); } }
@compute @workgroup_size(256) fn sCheck(@builtin(local_invocation_index) l: u32) { total(l); if (l == 0u && S.done == 0.0) { S.rr = w3[0]; S.iters += 1.0; if (S.rr <= P.tol * P.tol * S.bb) { S.done = 1.0; sargs[0] = 0u; } } }`;
    const src = code(); this.k = {}; for (const e of ['redT', 'blackT', 'redG', 'blackG', 'residT', 'residG', 'restrict_', 'prolT', 'prolG', 'coarsen', 'init', 'dotRZ', 'dirUpd', 'apply', 'advanceX', 'sInit', 'sBeta', 'sAlpha', 'sCheck']) this.k[e] = gpu.kernel({ code: src, entry: e, label: 'lq:mg:' + e });
  }
  /** Rebuild the coarse operators after `coef` changed. */
  build(b) { for (let i = 0; i + 1 < this.levels.length; i++) { const f = this.levels[i], c = this.levels[i + 1]; b.over(this.k.coarsen, { G: f.u, A: f.A, CA: c.A }, c.d); } }
  sweep(b, i, order, n) {
    const L = this.levels[i], k = this.k; for (let s = 0; s < n; s++) for (const c of order) {
      if (i) b.over(k[c + 'G'], { G: L.u, A: L.A, X: L.X, B: L.B }, [Math.ceil(L.d[0] / 2), L.d[1], L.d[2]]); else b.indirect(k[c + 'T'], { G: L.u, A: L.A, X: L.X, B: L.B, tiles: this.tiles }, this.solveArgs);
    }
  }
  /** z = M^-1 r, one symmetric V-cycle. Records its own passes (buffer clears cannot live inside a compute pass). */
  vcycle() {
    const { gpu, levels: Ls, k } = this, last = Ls.length - 1; for (const L of Ls) gpu.clear(L.X);
    const b = new Batch(gpu, 'lq:vcycle');
    for (let i = 0; i < last; i++) { const L = Ls[i], C = Ls[i + 1]; this.sweep(b, i, ['red', 'black'], this.sweeps); const B = { G: L.u, A: L.A, X: L.X, B: L.B, R: L.R, tiles: this.tiles }; if (i) b.over(k.residG, B, L.d); else b.indirect(k.residT, B, this.solveArgs); b.over(k.restrict_, { G: L.u, F: L.R, X: C.B }, C.d); }
    this.sweep(b, last, ['red', 'black'], 8); this.sweep(b, last, ['black', 'red'], 8);
    for (let i = last - 1; i >= 0; i--) { const L = Ls[i], C = Ls[i + 1], B = { G: L.u, A: L.A, X: L.X, F: C.X, tiles: this.tiles }; if (i) b.over(k.prolG, B, L.d); else b.indirect(k.prolT, B, this.solveArgs); this.sweep(b, i, ['black', 'red'], this.sweeps); }
    b.end();
  }
  /** Solve for this.x from this.b. Iterations stop early (indirect dispatches collapse) once |r| <= tol |b|. */
  solve(iterations = 10, tol = 1e-4) {
    const { gpu, k } = this, u = this.levels[0].u, T = { tiles: this.tiles, part: this.part, S: this.s, G: u, A: this.coef, P: this.P, sargs: this.solveArgs }, sa = this.solveArgs; this.P.set({ tol });
    gpu.copy(this.args, this.solveArgs, 16); gpu.clear(this.part); gpu.clear(this.dir); gpu.clear(this.q); gpu.clear(this.levels[0].R); gpu.clear(this.x); gpu.clear(this.r);
    let b = new Batch(gpu); b.indirect(k.init, { ...T, B: this.b, R: this.r, X: this.x }, sa).run(k.sInit, T); b.end();
    for (let i = 0; i < iterations; i++) {
      this.vcycle(); b = new Batch(gpu, 'lq:pcg');
      b.indirect(k.dotRZ, { ...T, B: this.r, F: this.z }, sa).run(k.sBeta, T).indirect(k.dirUpd, { ...T, F: this.z, D: this.dir }, sa)
        .indirect(k.apply, { ...T, D: this.dir, Q: this.q }, sa).run(k.sAlpha, T).indirect(k.advanceX, { ...T, X: this.x, D: this.dir, R: this.r, Q: this.q }, sa).run(k.sCheck, T); b.end();
    }
  }
  destroy() { for (const L of this.levels) { L.u.destroy(); L.A.destroy(); L.R.destroy(); if (L.X !== this.z) { L.X.destroy(); L.B.destroy(); } } for (const n of ['b', 'x', 'r', 'z', 'dir', 'q', 'tiles', 'args', 'solveArgs', 'part', 's', 'P']) this[n].destroy(); }
}
