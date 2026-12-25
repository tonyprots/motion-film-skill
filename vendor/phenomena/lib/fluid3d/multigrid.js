/**
 * lib/fluid3d/multigrid.js — geometric multigrid for the variable-coefficient Poisson equation on a 3D cell-centred grid:
 *
 *      sum over the 6 faces of  w_f (p_neighbour - p_cell) = rhs        (h absorbed into rhs)
 *
 * w_f in [0,1] is the open fraction of a face (0 = solid wall). Domain faces with w > 0 are open: p = 0 on the face itself.
 * V-cycles, red-black Gauss-Seidel smoothing, volume-averaged restriction, fluid-weighted trilinear prolongation. Everything is
 * r32float read_write storage textures, which are core WebGPU. The previous solution is kept, so repeated solves warm-start.
 */
const COMMON = /* wgsl */`
fn at(c: vec3i) -> f32 { let n = vec3i(textureDimensions(p)); if (any(c < vec3i(0)) || any(c >= n)) { return 0.0; } return textureLoad(p, c).r; }
struct Stencil { lo: vec3f, hi: vec3f, diag: f32 }
fn stencil(c: vec3i, n: vec3i) -> Stencil { var s: Stencil;
  s.lo = textureLoad(wt, c, 0).xyz * select(vec3f(1.0), vec3f(2.0), c == vec3i(0));
  s.hi = vec3f(textureLoad(wt, c + vec3i(1,0,0), 0).x, textureLoad(wt, c + vec3i(0,1,0), 0).y, textureLoad(wt, c + vec3i(0,0,1), 0).z) * select(vec3f(1.0), vec3f(2.0), c + 1 == n);
  s.diag = dot(s.lo + s.hi, vec3f(1.0)); return s; }
fn neighbours(c: vec3i, s: Stencil) -> f32 { return s.lo.x * at(c - vec3i(1,0,0)) + s.hi.x * at(c + vec3i(1,0,0)) + s.lo.y * at(c - vec3i(0,1,0)) + s.hi.y * at(c + vec3i(0,1,0)) + s.lo.z * at(c - vec3i(0,0,1)) + s.hi.z * at(c + vec3i(0,0,1)); }
const EPS = 0.02;
`;
const SMOOTH = /* wgsl */`
override PARITY: u32 = 0u; override OMEGA: f32 = 1.0;
@group(0) @binding(0) var p: texture_storage_3d<r32float, read_write>; @group(0) @binding(1) var rhs: texture_storage_3d<r32float, read>; @group(0) @binding(2) var wt: texture_3d<f32>;
${COMMON}
@compute @workgroup_size(4,8,4) fn main(@builtin(global_invocation_id) g: vec3u) {
  let n = vec3i(textureDimensions(p)); let c = vec3i(i32(g.x * 2u + ((g.y + g.z + PARITY) & 1u)), vec2i(g.yz)); if (any(c >= n)) { return; }
  let s = stencil(c, n); if (s.diag < EPS) { textureStore(p, c, vec4f(0.0)); return; }
  let old = textureLoad(p, c).r; let v = (neighbours(c, s) - textureLoad(rhs, c).r) / s.diag; textureStore(p, c, vec4f(mix(old, v, OMEGA), 0.0, 0.0, 0.0)); }`;
const RESTRICT = /* wgsl */`
@group(0) @binding(0) var p: texture_storage_3d<r32float, read>; @group(0) @binding(1) var rhs: texture_storage_3d<r32float, read>; @group(0) @binding(2) var wt: texture_3d<f32>;
@group(0) @binding(3) var crhs: texture_storage_3d<r32float, write>; @group(0) @binding(4) var cp: texture_storage_3d<r32float, write>;
${COMMON}
@compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) g: vec3u) {
  if (any(g >= textureDimensions(crhs))) { return; } let n = vec3i(textureDimensions(p)); var r = 0.0;
  for (var k = 0; k < 8; k++) { let c = vec3i(g) * 2 + vec3i(k & 1, (k >> 1) & 1, k >> 2); let s = stencil(c, n); if (s.diag >= EPS) { r += textureLoad(rhs, c).r - (neighbours(c, s) - s.diag * textureLoad(p, c).r); } }
  textureStore(crhs, g, vec4f(r * 0.5, 0.0, 0.0, 0.0)); textureStore(cp, g, vec4f(0.0)); }`; // mean of 8 x (2h/h)^2 = 0.5 * sum
const PROLONG = /* wgsl */`
@group(0) @binding(0) var p: texture_storage_3d<r32float, read_write>; @group(0) @binding(1) var cp: texture_storage_3d<r32float, read>; @group(0) @binding(2) var wt: texture_3d<f32>; @group(0) @binding(3) var cw: texture_3d<f32>;
@compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) g: vec3u) {
  if (any(g >= textureDimensions(p))) { return; } if (textureLoad(wt, g, 0).a < 0.5) { return; }
  let cn = vec3i(textureDimensions(cp)); let b = vec3i(g >> vec3u(1u)); let o = vec3i(g & vec3u(1u)) * 2 - 1; var s = 0.0; var w = 0.0;
  for (var k = 0; k < 8; k++) { let e = vec3i(k & 1, (k >> 1) & 1, k >> 2); let c = b + e * o; let q = select(vec3f(0.75), vec3f(0.25), e == vec3i(1)); let f = q.x * q.y * q.z;
    if (any(c < vec3i(0)) || any(c >= cn)) { // beyond an open face p is odd-symmetric (p = 0 on the face); beyond a wall it is mirrored
      let m = clamp(c, vec3i(0), cn - 1); let hi = c >= cn; var openW = 0.0;
      if (c.x != m.x) { openW = max(openW, textureLoad(cw, vec3i(select(0, cn.x, hi.x), m.y, m.z), 0).x); } if (c.y != m.y) { openW = max(openW, textureLoad(cw, vec3i(m.x, select(0, cn.y, hi.y), m.z), 0).y); } if (c.z != m.z) { openW = max(openW, textureLoad(cw, vec3i(m.x, m.y, select(0, cn.z, hi.z)), 0).z); }
      s += f * textureLoad(cp, m).r * (1.0 - 2.0 * openW); w += f; continue; }
    let a = textureLoad(cw, c, 0).a; s += f * a * textureLoad(cp, c).r; w += f * a; }
  if (w > 1e-4) { textureStore(p, g, vec4f(textureLoad(p, g).r + s / w, 0.0, 0.0, 0.0)); } }`;
const COARSEN = /* wgsl */`
@group(0) @binding(0) var fine: texture_3d<f32>; @group(0) @binding(1) var dst: texture_storage_3d<rgba8unorm, write>;
@compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) g: vec3u) {
  let n = textureDimensions(dst); if (any(g >= n)) { return; } let c = vec3i(g) * 2; var w = vec3f(0.0); var a = 0.0;
  for (var k = 0; k < 4; k++) { let u = k & 1; let v = k >> 1; w += vec3f(textureLoad(fine, c + vec3i(0, u, v), 0).x, textureLoad(fine, c + vec3i(u, 0, v), 0).y, textureLoad(fine, c + vec3i(u, v, 0), 0).z); }
  for (var k = 0; k < 8; k++) { a = max(a, textureLoad(fine, c + vec3i(k & 1, (k >> 1) & 1, k >> 2), 0).a); }
  textureStore(dst, g, vec4f(w * 0.25, a)); }`;
const MEAN = /* wgsl */`
@group(0) @binding(0) var rhs: texture_storage_3d<r32float, read_write>; @group(0) @binding(1) var wt: texture_3d<f32>; @group(0) @binding(2) var<storage, read_write> sums: array<vec2f>;
var<workgroup> cell: array<vec2f, 256>; var<workgroup> part: array<vec2f, 64>;
@compute @workgroup_size(8,8,4) fn blocks(@builtin(workgroup_id) w: vec3u, @builtin(num_workgroups) nw: vec3u, @builtin(global_invocation_id) g: vec3u, @builtin(local_invocation_index) li: u32) {
  var v = vec2f(0.0); if (all(g < textureDimensions(rhs)) && textureLoad(wt, g, 0).a > 0.5) { v = vec2f(textureLoad(rhs, g).r, 1.0); } cell[li] = v; workgroupBarrier();
  for (var s = 128u; s > 0u; s >>= 1u) { if (li < s) { cell[li] += cell[li + s]; } workgroupBarrier(); } if (li == 0u) { sums[1u + w.x + nw.x * (w.y + nw.y * w.z)] = cell[0]; } }
@compute @workgroup_size(64) fn total(@builtin(local_invocation_index) li: u32) {
  let d = (textureDimensions(rhs) + vec3u(7u, 7u, 3u)) / vec3u(8u, 8u, 4u); let n = d.x * d.y * d.z; var v = vec2f(0.0); for (var i = li; i < n; i += 64u) { v += sums[1u + i]; } part[li] = v; workgroupBarrier();
  if (li == 0u) { var t = vec2f(0.0); for (var i = 0u; i < 64u; i++) { t += part[i]; } sums[0] = t; } }
@compute @workgroup_size(4,4,4) fn subtract(@builtin(global_invocation_id) g: vec3u) { if (any(g >= textureDimensions(rhs)) || textureLoad(wt, g, 0).a < 0.5) { return; } let m = sums[0]; textureStore(rhs, g, vec4f(textureLoad(rhs, g).r - m.x / max(m.y, 1.0), 0.0, 0.0, 0.0)); }`;
const RESID = /* wgsl */`
@group(0) @binding(0) var p: texture_storage_3d<r32float, read>; @group(0) @binding(1) var rhs: texture_storage_3d<r32float, read>; @group(0) @binding(2) var wt: texture_3d<f32>; @group(0) @binding(3) var<storage, read_write> stat: array<vec4f>;
${COMMON}
var<workgroup> cell: array<vec4f, 256>;
@compute @workgroup_size(8,8,4) fn main(@builtin(workgroup_id) w: vec3u, @builtin(num_workgroups) nw: vec3u, @builtin(global_invocation_id) g: vec3u, @builtin(local_invocation_index) li: u32) {
  let n = vec3i(textureDimensions(p)); let c = vec3i(g); var v = vec4f(0.0);
  if (all(c < n)) { let s = stencil(c, n); if (s.diag >= EPS) { let b = textureLoad(rhs, c).r; let r = b - (neighbours(c, s) - s.diag * textureLoad(p, c).r); v = vec4f(r * r, b * b, 1.0, abs(r)); } }
  cell[li] = v; workgroupBarrier(); for (var s = 128u; s > 0u; s >>= 1u) { if (li < s) { let a = cell[li]; let b = cell[li + s]; cell[li] = vec4f(a.xyz + b.xyz, max(a.w, b.w)); } workgroupBarrier(); }
  if (li == 0u) { stat[w.x + nw.x * (w.y + nw.y * w.z)] = cell[0]; } }`;

export class Multigrid {
  /** @param size [nx,ny,nz]; each must be divisible by 2^(levels-1). levels defaults to as many as keep the shortest side >= 4. */
  constructor(gpu, { size, levels, omega = 1.12, label = 'mg' }) {
    this.gpu = gpu; this.size = size; let L = 1; while (L < 8 && size.every((s) => (s >> (L - 1)) % 2 === 0 && s >> L >= 4)) L++; L = Math.min(L, levels || 9);
    this.levels = Array.from({ length: L }, (_, l) => { const n = size.map((s) => s >> l), t = (format, sz, k) => gpu.texture({ label: `${label}.${k}${l}`, size: sz, format, dim: '3d' }); return { n, p: t('r32float', n, 'p'), rhs: t('r32float', n, 'rhs'), w: t('rgba8unorm', n.map((s) => s + 1), 'w') }; });
    const sm = (PARITY, OMEGA) => gpu.kernel({ label: `${label}.smooth`, code: SMOOTH, constants: { PARITY, OMEGA } });
    this.red = sm(0, omega); this.black = sm(1, omega); this.redC = sm(0, 1.6); this.blackC = sm(1, 1.6);
    this.kR = gpu.kernel({ label: `${label}.restrict`, code: RESTRICT }); this.kP = gpu.kernel({ label: `${label}.prolong`, code: PROLONG }); this.kW = gpu.kernel({ label: `${label}.coarsen`, code: COARSEN });
  }
  /** Fine-level textures: fill `weights` (size+1; xyz = open fraction of the face at -x,-y,-z of the cell, a = 1 if the cell has any open face) and `rhs`; read `p`. */
  get weights() { return this.levels[0].w; } get rhs() { return this.levels[0].rhs; } get p() { return this.levels[0].p; }
  /** Call after `weights` changes. */
  coarsen() { for (let l = 1; l < this.levels.length; l++) this.kW.over({ fine: this.levels[l - 1].w, dst: this.levels[l].w }, this.levels[l].w.size); return this; }
  /** Forget the warm start. */
  clear() { const k = (this.kZ ||= this.gpu.kernel({ label: 'mg.zero', code: `@group(0) @binding(0) var p: texture_storage_3d<r32float, write>; @compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) g: vec3u) { if (all(g < textureDimensions(p))) { textureStore(p, g, vec4f(0.0)); } }` })); for (const l of this.levels) k.over({ p: l.p }, l.n); return this; }
  smooth(l, n, reverse, a = this.red, b = this.black) { const L = this.levels[l], B = { p: L.p, rhs: L.rhs, wt: L.w }, d = [Math.ceil(L.n[0] / 2), L.n[1], L.n[2]]; if (reverse) [a, b] = [b, a]; for (let i = 0; i < n; i++) { a.over(B, d); b.over(B, d); } }
  /** Subtract the mean of rhs over fluid cells. Required when no face of the domain is open (pure Neumann problem). */
  removeMean() {
    const g = this.gpu, L = this.levels[0], nb = [Math.ceil(L.n[0] / 8), Math.ceil(L.n[1] / 8), Math.ceil(L.n[2] / 4)]; this.mk ||= ['blocks', 'total', 'subtract'].map((entry) => g.kernel({ label: 'mg.' + entry, code: MEAN, entry })); this.sums ||= g.buffer(8 * (1 + nb[0] * nb[1] * nb[2]));
    const B = { rhs: L.rhs, wt: L.w, sums: this.sums }; this.mk[0].run(B, ...nb); this.mk[1].run(B, 1); this.mk[2].over(B, L.n); return this;
  }
  /** Run V-cycles on the current rhs, starting from the current p. */
  solve({ cycles = 2, pre = 2, post = 2, coarse = 16 } = {}) {
    const S = this.levels, last = S.length - 1;
    for (let c = 0; c < cycles; c++) {
      for (let l = 0; l < last; l++) { this.smooth(l, pre, false); this.kR.over({ p: S[l].p, rhs: S[l].rhs, wt: S[l].w, crhs: S[l + 1].rhs, cp: S[l + 1].p }, S[l + 1].n); }
      this.smooth(last, coarse, false, this.redC, this.blackC);
      for (let l = last - 1; l >= 0; l--) { this.kP.over({ p: S[l].p, cp: S[l + 1].p, wt: S[l].w, cw: S[l + 1].w }, S[l].n); this.smooth(l, post, true); }
    }
    return this;
  }
  /** Debug: { rms, max, rhsRms, relative } residual of the current solution, in rhs units. */
  async residual() {
    const L = this.levels[0], nb = [Math.ceil(L.n[0] / 8), Math.ceil(L.n[1] / 8), Math.ceil(L.n[2] / 4)], n = nb[0] * nb[1] * nb[2]; this.kS ||= this.gpu.kernel({ label: 'mg.residual', code: RESID }); this.stat ||= this.gpu.buffer(16 * n);
    this.kS.run({ p: L.p, rhs: L.rhs, wt: L.w, stat: this.stat }, ...nb); const a = await this.gpu.read(this.stat); let r = 0, b = 0, c = 0, m = 0; for (let i = 0; i < a.length; i += 4) { r += a[i]; b += a[i + 1]; c += a[i + 2]; m = Math.max(m, a[i + 3]); }
    return { rms: Math.sqrt(r / c), max: m, rhsRms: Math.sqrt(b / c), relative: Math.sqrt(r / Math.max(b, 1e-30)) };
  }
  destroy() { for (const l of this.levels) { l.p.destroy(); l.rhs.destroy(); l.w.destroy(); } this.sums?.destroy(); this.stat?.destroy(); }
}
