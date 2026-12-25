import { liquidCommon } from './sim.js';
import { Batch } from './util.js';

/** Bind `lqU` (surface.U), `lqField` (surface.field), `lqBlocks` (surface.blocks), `lqSmp` (gpu.samplers.linear) and include this chunk to trace the surface. `b` = first of 4 consecutive binding slots. */
export const surfaceWGSL = (U, b, group = 0) => /* wgsl */`
${U.wgsl}
@group(${group}) @binding(${b}) var<uniform> lqU: ${U.name};
@group(${group}) @binding(${b + 1}) var lqField: texture_3d<f32>;
@group(${group}) @binding(${b + 2}) var lqBlocks: texture_3d<u32>;
@group(${group}) @binding(${b + 3}) var lqSmp: sampler;
fn lqTex(p: vec3f) -> vec3f { return (p - lqU.origin) / (lqU.hf * vec3f(lqU.dims)); }
fn lqIn(p: vec3f) -> bool { return all(p > lqU.lo) && all(p < lqU.hi); }
// Signed field in metres: < 0 inside liquid. A lower bound of the distance near the surface.
fn lqPhi(p: vec3f) -> f32 { return max(textureSampleLevel(lqField, lqSmp, lqTex(p), 0.0).w * lqU.hf, -liquidClip(p)); }
// Smooth normal: tricubic B-spline filtering of the stored gradient (8 fetches).
fn lqGrad(p: vec3f) -> vec4f { let s = vec3f(lqU.dims); let x = lqTex(p) * s - 0.5; let i = floor(x); let f = x - i; let f2 = f * f; let f3 = f2 * f; let w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0; let w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0; let w3 = f3 / 6.0; let g0 = w0 + w1; let g1 = 1.0 - g0; let h0 = (i - 0.5 + w1 / g0) / s; let h1 = (i + 1.5 + w3 / g1) / s; var r = vec4f(0.0);
  for (var k = 0u; k < 8u; k++) { let m = vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u) == vec3u(1u); let w = select(g0, g1, m); r += w.x * w.y * w.z * textureSampleLevel(lqField, lqSmp, select(h0, h1, m), 0.0); } return r; }
fn lqNormal(p: vec3f) -> vec3f { if (-liquidClip(p) > textureSampleLevel(lqField, lqSmp, lqTex(p), 0.0).w * lqU.hf) { let e = lqU.hf * 0.2; let k = vec2f(1.0, -1.0); return -normalize(k.xyy * liquidClip(p + k.xyy * e) + k.yyx * liquidClip(p + k.yyx * e) + k.yxy * liquidClip(p + k.yxy * e) + k.xxx * liquidClip(p + k.xxx * e)); } let g = lqGrad(p).xyz; return g / max(length(g), 1e-6); }
// Next crossing of the liquid surface along the ray, or -1. 'inside' says on which side the ray starts.
fn lqTrace(o: vec3f, d: vec3f, tmin: f32, tmax: f32, inside: bool) -> f32 {
  let inv = 1.0 / select(d, vec3f(1e-9), abs(d) < vec3f(1e-9)); let a = (lqU.lo - o) * inv; let b = (lqU.hi - o) * inv; let mn = min(a, b); let mx = max(a, b); let t0 = max(max(mn.x, max(mn.y, mn.z)), tmin); let t1 = min(min(mx.x, min(mx.y, mx.z)), tmax); let tw = tmax - lqU.hf * 0.05; if (t0 >= t1) { return select(-1.0, t0, inside && t0 < tw && t0 > tmin); }
  let sg = select(1.0, -1.0, inside); let bs = lqU.hf * 8.0; var t = t0; var tp = t0; var vp = 1.0;
  for (var i = 0; i < 320; i++) { let p = o + d * t; let v = sg * lqPhi(p);
    if (v <= 0.0) { if (t == t0) { if (t0 > tmin) { return t0; } t += lqU.hf * 0.25; if (i > 24) { return t; } tp = t; continue; } var x0 = tp; var x1 = t; for (var k = 0; k < 5; k++) { let m = 0.5 * (x0 + x1); if (sg * lqPhi(o + d * m) > 0.0) { x0 = m; } else { x1 = m; } } return 0.5 * (x0 + x1); }
    tp = t; let q = (p - lqU.origin) / bs; let c = clamp(vec3i(floor(q)), vec3i(0), vec3i(lqU.bdims) - 1); let dt = textureLoad(lqBlocks, c, 0).x; var st = clamp(v * 0.9, lqU.hf * 0.2, lqU.hf * 3.0);
    if (dt >= 1u) { let r = f32(dt) - 1.0; let lo = (vec3f(c) - r) * bs + lqU.origin; let hi = (vec3f(c) + 1.0 + r) * bs + lqU.origin; let e = max((lo - o) * inv, (hi - o) * inv); st = max(st, min(e.x, min(e.y, e.z)) - t + lqU.hf * 0.02); if (lqU.clipped != 0u) { st = min(st, max(abs(liquidClip(p)), lqU.hf * 0.2)); } }
    t += st; if (t >= t1) { return select(-1.0, t1, inside && t1 < tw); } }
  return -1.0; }
`;
const NO_CLIP = 'fn liquidClip(p: vec3f) -> f32 { return 1e6; }';

/** Smooth level set from particles: blurred Zhu-Bridson field with solid mirroring, stored as a filterable texture (gradient, distance). */
export class LiquidSurface {
  constructor(gpu, liquid, o = {}) {
    this.gpu = gpu; this.liquid = liquid; const s = (this.scale = o.scale ?? 2), hf = (this.hf = liquid.h / s); this.dims = liquid.dims.map((d) => Math.ceil(d * s)); const N = (this.nodes = this.dims[0] * this.dims[1] * this.dims[2]); this.bdims = this.dims.map((d) => Math.ceil(d / 8));
    this.params = { kernel: 1.05, smoothing: 1.3, calm: 0.3, detail: 0.2, isolate: [0.06, 0.17], inflate: 0, ...(o.params || {}) };
    this.clipWGSL = o.clip || NO_CLIP; this.U = gpu.uniforms('LqSurf', { dims: 'vec3u', hf: 'f32', origin: 'vec3f', lead: 'f32', lo: 'vec3f', s1: 'f32', hi: 'vec3f', s2: 'f32', bdims: 'vec3u', rbar: 'f32', detail: 'f32', time: 'f32', clipped: 'u32', norm: 'f32', iso: 'vec2f', calm: 'f32', s3: 'f32' });
    this.at = gpu.buffer(N * 16, { label: 'ls:atoms' }); this.phi = [gpu.buffer(N * 4, { label: 'ls:phi' }), gpu.buffer(N * 4, { label: 'ls:phi' })]; this.sdf = gpu.buffer(N * 4, { label: 'ls:sdf' }); const T = () => gpu.texture({ label: 'ls:field', size: this.dims, dim: '3d', format: 'rgba16float' }); this.T = [T(), T()]; this.B = [0, 1].map(() => gpu.texture({ label: 'ls:blocks', size: this.bdims, dim: '3d', format: 'r32uint', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING }));
    const code = /* wgsl */`${liquidCommon(liquid.U, liquid.solidWGSL)}
${this.U.wgsl}
@group(0) @binding(1) var<uniform> S: LqSurf;
@group(0) @binding(2) var<storage, read> pos: array<PosId>;
@group(0) @binding(3) var<storage, read> aux: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> at: array<atomic<i32>>;
@group(0) @binding(5) var<uniform> LN: vec4u;
@group(0) @binding(6) var src: texture_3d<f32>;
@group(0) @binding(7) var dst: texture_storage_3d<rgba16float, write>;
@group(0) @binding(8) var<storage, read> pi: array<f32>;
@group(0) @binding(9) var<storage, read_write> po: array<f32>;
@group(0) @binding(10) var<storage, read> raw: array<f32>;
@group(0) @binding(11) var smp: sampler;
@group(0) @binding(12) var bsrc: texture_3d<u32>;
@group(0) @binding(13) var bdst: texture_storage_3d<r32uint, write>;
@group(0) @binding(14) var<storage, read> wide: array<f32>;
const FS = 262144.0;
fn ix(c: vec3u) -> u32 { return c.x + S.dims.x * (c.y + S.dims.y * c.z); }
fn np(c: vec3u) -> vec3f { return S.origin + (vec3f(c) + 0.5) * S.hf; }
@compute @workgroup_size(256) fn scatter(@builtin(global_invocation_id) g: vec3u) { let i = g.x; if (i >= LN.x) { return; } let x = pos[i].x - aux[i].xyz * (1.0 - S.lead); let q = (x - S.origin) / S.hf - 0.5; let b = floor(q); let f = q - b; if (any(b < vec3f(0.0)) || any(b + 1.0 >= vec3f(S.dims))) { return; }
  for (var k = 0u; k < 8u; k++) { let o = vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u); let w3 = select(1.0 - f, f, o == vec3u(1u)); let w = w3.x * w3.y * w3.z; let j = ix(vec3u(b) + o) * 4u; let m = f - vec3f(o); atomicAdd(&at[j], i32(w * m.x * FS)); atomicAdd(&at[j + 1u], i32(w * m.y * FS)); atomicAdd(&at[j + 2u], i32(w * m.z * FS)); atomicAdd(&at[j + 3u], i32(w * FS)); } }
@compute @workgroup_size(4, 4, 4) fn load(@builtin(global_invocation_id) c: vec3u) { if (any(c >= S.dims)) { return; } let j = ix(c) * 4u; textureStore(dst, c, vec4f(f32(atomicLoad(&at[j])), f32(atomicLoad(&at[j + 1u])), f32(atomicLoad(&at[j + 2u])), f32(atomicLoad(&at[j + 3u]))) / FS * S.norm); }
@compute @workgroup_size(4, 4, 4) fn solids(@builtin(global_invocation_id) c: vec3u) { if (any(c >= S.dims)) { return; } po[ix(c)] = allSDF(np(c), S.time) / S.hf; }
// Ghost liquid: reflect mass and first moments across solid walls, so films keep their thickness and the surface meets walls cleanly.
@compute @workgroup_size(4, 4, 4) fn mirror(@builtin(global_invocation_id) c: vec3u) { if (any(c >= S.dims)) { return; } let d = pi[ix(c)]; if (d >= 0.0) { textureStore(dst, c, textureLoad(src, c, 0)); return; } if (d < -6.0) { textureStore(dst, c, vec4f(0.0)); return; }
  var x = np(c); var ns: array<vec3f, 3>; var k = 0; for (; k < 3; k++) { let e = allSDF(x, S.time); if (e >= -0.01 * S.hf) { break; } ns[k] = allNormal(x, S.time, 0.3 * S.hf); x -= 2.0 * e * ns[k]; } // repeated for edges and corners
  var v = textureSampleLevel(src, smp, (x - S.origin) / (S.hf * vec3f(S.dims)), 0.0); for (k = k - 1; k >= 0; k--) { v = vec4f(v.xyz - 2.0 * dot(v.xyz, ns[k]) * ns[k], v.w); } textureStore(dst, c, v); }
fn blurM(c: vec3u, a: vec3i, ax: u32) { if (any(c >= S.dims)) { return; } var s = vec4f(0.0); var ws = 0.0; for (var k = -3; k <= 3; k++) { let w = exp(-0.5 * f32(k * k) / (S.s1 * S.s1)); ws += w; let q = vec3i(c) + a * k; if (q[ax] < 0 || q[ax] >= i32(S.dims[ax])) { continue; } var v = textureLoad(src, q, 0); v[ax] += v.w * f32(k); s += w * v; } textureStore(dst, c, s / ws); }
@compute @workgroup_size(4, 4, 4) fn blurX(@builtin(global_invocation_id) c: vec3u) { blurM(c, vec3i(1, 0, 0), 0u); }
@compute @workgroup_size(4, 4, 4) fn blurY(@builtin(global_invocation_id) c: vec3u) { blurM(c, vec3i(0, 1, 0), 1u); }
@compute @workgroup_size(4, 4, 4) fn blurZ(@builtin(global_invocation_id) c: vec3u) { blurM(c, vec3i(0, 0, 1), 2u); }
@compute @workgroup_size(4, 4, 4) fn level(@builtin(global_invocation_id) c: vec3u) { if (any(c >= S.dims)) { return; } let v = textureLoad(src, c, 0); var p = 3.0; if (v.w > 1e-3) { p = min(3.0, length(v.xyz) / v.w - S.rbar + 1.6 * smoothstep(S.iso.y, S.iso.x, v.w)); } po[ix(c)] = p; }
fn blurW(c: vec3u, st: u32, ax: u32) { if (any(c >= S.dims)) { return; } let i = ix(c); var s = 0.0; var ws = 0.0; for (var k = -6; k <= 6; k++) { let q = i32(c[ax]) + k; if (q < 0 || q >= i32(S.dims[ax])) { continue; } let w = exp(-0.5 * f32(k * k) / (S.s3 * S.s3)); ws += w; s += w * pi[u32(i32(i) + k * i32(st))]; } po[i] = s / ws; }
@compute @workgroup_size(4, 4, 4) fn wideX(@builtin(global_invocation_id) c: vec3u) { blurW(c, 1u, 0u); }
@compute @workgroup_size(4, 4, 4) fn wideY(@builtin(global_invocation_id) c: vec3u) { blurW(c, S.dims.x, 1u); }
@compute @workgroup_size(4, 4, 4) fn wideZ(@builtin(global_invocation_id) c: vec3u) { blurW(c, S.dims.x * S.dims.y, 2u); }
fn blurP(c: vec3u, st: u32, ax: u32) { if (any(c >= S.dims)) { return; } let i = ix(c); var s = 0.0; var ws = 0.0; for (var k = -3; k <= 3; k++) { let q = i32(c[ax]) + k; if (q < 0 || q >= i32(S.dims[ax])) { continue; } let w = exp(-0.5 * f32(k * k) / (S.s2 * S.s2)); ws += w; s += w * pi[u32(i32(i) + k * i32(st))]; } po[i] = s / ws; }
@compute @workgroup_size(4, 4, 4) fn phiX(@builtin(global_invocation_id) c: vec3u) { blurP(c, 1u, 0u); }
@compute @workgroup_size(4, 4, 4) fn phiY(@builtin(global_invocation_id) c: vec3u) { blurP(c, S.dims.x, 1u); }
@compute @workgroup_size(4, 4, 4) fn phiZ(@builtin(global_invocation_id) c: vec3u) { blurP(c, S.dims.x * S.dims.y, 2u); }
fn fin(c: vec3u) -> f32 { let i = ix(min(c, S.dims - 1u)); var p = pi[i]; if (S.calm > 0.0) { let d = p - wide[i]; p = wide[i] + d * smoothstep(0.3 * S.calm, S.calm, abs(d)); } return smin(p, raw[i] + S.detail + 0.6 * S.calm, 0.35); } // small ripples of particle size are shrunk away, larger features stay
@compute @workgroup_size(4, 4, 4) fn finish(@builtin(global_invocation_id) c: vec3u) { if (any(c >= S.dims)) { return; } let lo = max(c, vec3u(1u)) - 1u; let hi = c + 1u; textureStore(dst, c, vec4f(0.5 * vec3f(fin(vec3u(hi.x, c.yz)) - fin(vec3u(lo.x, c.yz)), fin(vec3u(c.x, hi.y, c.z)) - fin(vec3u(c.x, lo.y, c.z)), fin(vec3u(c.xy, hi.z)) - fin(vec3u(c.xy, lo.z))), fin(c))); }
@compute @workgroup_size(4, 4, 4) fn blocks(@builtin(global_invocation_id) c: vec3u) { if (any(c >= S.bdims)) { return; } var mn = 9.0; var mx = -9.0; for (var z = 0u; z <= 8u; z++) { for (var y = 0u; y <= 8u; y++) { for (var x = 0u; x <= 8u; x++) { let v = textureLoad(src, min(c * 8u + vec3u(x, y, z), S.dims - 1u), 0).w; mn = min(mn, v); mx = max(mx, v); } } } textureStore(bdst, c, vec4u(select(15u, 0u, mn < 0.15 && mx > -0.15))); }
fn dtA(c: vec3u, a: vec3i) { if (any(c >= S.bdims)) { return; } var m = 15u; for (var k = -15; k <= 15; k++) { let q = vec3i(c) + a * k; if (any(q < vec3i(0)) || any(q >= vec3i(S.bdims))) { continue; } m = min(m, max(u32(abs(k)), textureLoad(bsrc, q, 0).x)); } textureStore(bdst, c, vec4u(m)); }
@compute @workgroup_size(4, 4, 4) fn dtX(@builtin(global_invocation_id) c: vec3u) { dtA(c, vec3i(1, 0, 0)); }
@compute @workgroup_size(4, 4, 4) fn dtY(@builtin(global_invocation_id) c: vec3u) { dtA(c, vec3i(0, 1, 0)); }
@compute @workgroup_size(4, 4, 4) fn dtZ(@builtin(global_invocation_id) c: vec3u) { dtA(c, vec3i(0, 0, 1)); }`;
    this.k = {}; for (const e of ['scatter', 'load', 'solids', 'mirror', 'blurX', 'blurY', 'blurZ', 'level', 'phiX', 'phiY', 'phiZ', 'wideX', 'wideY', 'wideZ', 'finish', 'blocks', 'dtX', 'dtY', 'dtZ']) this.k[e] = gpu.kernel({ code, entry: e, label: 'ls:' + e });
    this.ready = false; this.solidStep = -1;
  }
  /** rgba16float 3D: xyz = gradient, w = signed field, in fine-cell units. */
  get field() { return this.T[0]; }
  get blocks() { return this.B[1]; }
  /** Bindings for the `surfaceWGSL` chunk. */
  get bindings() { return { lqU: this.U, lqField: this.field, lqBlocks: this.blocks, lqSmp: this.gpu.samplers.linear }; }
  /** Rebuild the field. lead = 0..1 position between the previous and the latest simulation step (default liquid.lead). */
  build({ lead = this.liquid.lead } = {}) {
    const { gpu, k, dims: D, liquid: l, params: p, T } = this, sg = Math.sqrt(p.kernel ** 2 + 1 / 6), t = l.time - (1 - lead) * l.dt; l.setUniforms();
    this.U.set({ dims: D, hf: this.hf, origin: l.origin, lead, lo: l.min, hi: l.max, s1: p.kernel, s2: Math.max(p.smoothing, 0.05), bdims: this.bdims, rbar: 0.798 * sg + p.inflate, detail: p.detail, time: t, clipped: this.clipWGSL === NO_CLIP ? 0 : 1, norm: this.scale ** 3 / 8, iso: p.isolate, calm: p.calm, s3: 2.8 });
    const B = { L: l.U, S: this.U, pos: l.particles.pos, aux: l.particles.disp, at: this.at, LN: { buffer: l.nU }, smp: gpu.samplers.linear, raw: this.phi[1] }; gpu.clear(this.at); const b = new Batch(gpu, 'ls:build');
    if (l.dynamic || !this.ready) { b.over(k.solids, { ...B, po: this.sdf }, D); this.ready = true; }
    b.indirect(k.scatter, B, l.args).over(k.load, { ...B, dst: T[0] }, D).over(k.mirror, { ...B, src: T[0], dst: T[1], pi: this.sdf }, D);
    b.over(k.blurX, { ...B, src: T[1], dst: T[0] }, D).over(k.blurY, { ...B, src: T[0], dst: T[1] }, D).over(k.blurZ, { ...B, src: T[1], dst: T[0] }, D).over(k.level, { ...B, src: T[0], po: this.phi[1] }, D);
    const f = this.phi, tmp = (this.tmp ||= gpu.buffer(this.nodes * 4)); b.over(k.phiX, { ...B, pi: f[1], po: f[0] }, D).over(k.phiY, { ...B, pi: f[0], po: tmp }, D).over(k.phiZ, { ...B, pi: tmp, po: f[0] }, D); if (p.calm > 0) b.over(k.wideX, { ...B, pi: f[0], po: tmp }, D).over(k.wideY, { ...B, pi: tmp, po: this.at }, D).over(k.wideZ, { ...B, pi: this.at, po: tmp }, D); b.over(k.finish, { ...B, pi: f[0], wide: tmp, raw: f[1], dst: T[0] }, D);
    b.over(k.blocks, { ...B, src: T[0], bdst: this.B[0] }, this.bdims).over(k.dtX, { ...B, bsrc: this.B[0], bdst: this.B[1] }, this.bdims).over(k.dtY, { ...B, bsrc: this.B[1], bdst: this.B[0] }, this.bdims).over(k.dtZ, { ...B, bsrc: this.B[0], bdst: this.B[1] }, this.bdims); b.end();
  }
  destroy() { for (const x of [this.at, ...this.phi, this.sdf, this.tmp, ...this.T, ...this.B, this.U]) x?.destroy(); }
}
