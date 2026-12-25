/**
 * lib/mpm/surface.js — particles to a smooth implicit surface in a 3D texture, plus WGSL to ray-march it.
 *
 * Zhu & Bridson (2005): phi(x) = |x - xbar(x)| - r with xbar the kernel-weighted mean particle position. The accumulators (weight, weighted offset, attributes)
 * are splatted with fixed-point atomics and blurred with separable binomial passes BEFORE forming phi, which is the same as a wide smooth kernel at a fraction
 * of the cost. Single droplets survive (a thresholded density would erase them) and flat regions come out flat.
 */
import { mpmCommonWGSL } from './solver.js';
const SU = { origin: 'vec3f', cell: 'f32', res: 'vec3u', n: 'u32', radius: 'f32', lead: 'f32', fp: 'f32', mask: 'u32', axis: 'u32', norm: 'f32', compact: 'f32' };
export class SurfaceVolume {
  /** @param {object} o { sim, cell = sim.dx * 0.75, bounds = sim bounds, smooth = 2 (blur passes), radius = auto (cells), materials: names or null for all, name = 'surf' (WGSL prefix) } */
  constructor(gpu, { sim, cell = sim.dx * 0.75, bounds, smooth = 2, radius, materials = null, name = 'surf' }) {
    this.gpu = gpu; this.name = name; this.smooth = smooth; const lo = (bounds?.min || sim.min).map((x) => x - 5 * cell), hi = (bounds?.max || sim.max).map((x) => x + 5 * cell); this.res = lo.map((x, i) => Math.ceil((hi[i] - x) / cell / 4) * 4); const n = (this.n = this.res[0] * this.res[1] * this.res[2]);
    const perCell = sim.ppc * (cell / sim.dx) ** 3, sigma = Math.sqrt(0.25 + smooth * 1.0); this.sigma = sigma;
    this.u = gpu.uniforms('SurfU', SU, { origin: lo, cell, res: this.res, n, radius: radius ?? 0.8 * sigma, fp: Math.floor(2 ** 31 / (24 * Math.max(perCell, 8))), mask: materials ? materials.reduce((a, m) => a | (1 << sim.materialIndex(m)), 0) >>> 0 : 0xffffffff, norm: 1 / perCell });
    this.acc = gpu.buffer(n * 16); this.att = gpu.buffer(n * 16); this.f = gpu.pingpong({ bytes: n * 16 }); this.a = gpu.pingpong({ bytes: n * 16 });
    this.phi = gpu.texture({ size: this.res, dim: '3d', format: 'rgba16float' }); this.color = gpu.texture({ size: this.res, dim: '3d', format: 'rgba16float' });
    const H = mpmCommonWGSL + this.u.wgsl + '@group(0) @binding(0) var<uniform> s: SurfU; fn at(c: vec3u) -> u32 { return (c.z * s.res.y + c.y) * s.res.x + c.x; }';
    this.splat = gpu.kernel({ label: 'surfSplat', code: H + /* wgsl */`
      @group(0) @binding(1) var<uniform> mpm: Mpm; @group(0) @binding(2) var<storage, read> pos: array<vec4f>; @group(0) @binding(3) var<storage, read> vel: array<vec4f>; @group(0) @binding(4) var<storage, read> attr: array<vec2u>; @group(0) @binding(5) var<storage, read_write> acc: array<atomic<i32>>; @group(0) @binding(6) var<storage, read_write> att: array<atomic<i32>>;
      @compute @workgroup_size(128) fn main(@builtin(global_invocation_id) id: vec3u) { let p = id.x; if (p >= mpm.count || ((s.mask >> (attr[p].y & 31u)) & 1u) == 0u) { return; }
        let X = (pos[p].xyz + vel[p].xyz * s.lead - s.origin) / s.cell - 0.5; if (any(X < vec3f(1.0)) || any(X > vec3f(s.res) - 3.0)) { return; } let b = floor(X - 0.5); let f = X - b; var w: array<vec3f, 3>; w[0] = 0.5 * (1.5 - f) * (1.5 - f); w[1] = 0.75 - (f - 1.0) * (f - 1.0); w[2] = 0.5 * (f - 0.5) * (f - 0.5);
        let a = vec4f(unpackColor(attr[p].x), vel[p].w / 4096.0);
        for (var k = 0u; k < 3u; k++) { for (var j = 0u; j < 3u; j++) { for (var i = 0u; i < 3u; i++) { let q = w[i].x * w[j].y * w[k].z * s.fp; let o = f - vec3f(f32(i), f32(j), f32(k)); let n = at(vec3u(b) + vec3u(i, j, k)) * 4u; let e = vec4i(round(vec4f(1.0, o * 0.5) * q)); let h = vec4i(round(a * q));
          for (var c = 0u; c < 4u; c++) { atomicAdd(&acc[n + c], e[c]); atomicAdd(&att[n + c], h[c]); } } } } }` });
    this.unpack = gpu.kernel({ label: 'surfUnpack', code: H + /* wgsl */`
      @group(0) @binding(1) var<storage, read> acc: array<vec4i>; @group(0) @binding(2) var<storage, read> att: array<vec4i>; @group(0) @binding(3) var<storage, read_write> f: array<vec4f>; @group(0) @binding(4) var<storage, read_write> a: array<vec4f>;
      // offsets become absolute cell coordinates so that they can be blurred
      @compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) { let n = at(id); let q = vec4f(acc[n]) / s.fp; f[n] = vec4f(q.x, q.yzw * 2.0 + q.x * vec3f(id)); a[n] = vec4f(att[n]) / s.fp; }` });
    this.blur = gpu.kernel({ label: 'surfBlur', code: H + /* wgsl */`
      @group(0) @binding(1) var<storage, read> src: array<vec4f>; @group(0) @binding(2) var<storage, read_write> dst: array<vec4f>;
      @compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) { let r = vec3i(s.res) - 1; var v = vec4f(0.0); let w = array<f32, 5>(0.0625, 0.25, 0.375, 0.25, 0.0625); for (var i = 0; i < 5; i++) { var c = vec3i(id); c[s.axis] = clamp(c[s.axis] + i - 2, 0, r[s.axis]); v += w[i] * src[at(vec3u(c))]; } dst[at(id)] = v; }` });
    this.resolve = gpu.kernel({ label: 'surfResolve', code: H + /* wgsl */`
      @group(0) @binding(1) var<storage, read> f: array<vec4f>; @group(0) @binding(2) var<storage, read> a: array<vec4f>; @group(0) @binding(3) var oPhi: texture_storage_3d<rgba16float, write>; @group(0) @binding(4) var oCol: texture_storage_3d<rgba16float, write>;
      @compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) { let q = f[at(id)]; var phi = 4.0; var c = vec4f(0.0); if (q.x > 2e-5) { let d = length(vec3f(id) - q.yzw / q.x); phi = clamp(d - s.radius, -4.0, 4.0); c = a[at(id)] / q.x; }
        textureStore(oPhi, id, vec4f(phi, q.x * s.norm, c.a * 4096.0, 0.0)); textureStore(oCol, id, vec4f(c.rgb, 1.0)); }` });
    this.wgslAt = (group, first) => surfaceWGSL(name, this.u.wgsl, group, first);
  }
  /** Rebuild from the current particles (at x + v * sim.lead). */
  update(sim) {
    const g = this.gpu, u = this.u; u.set({ lead: sim.lead }); g.clear(this.acc); g.clear(this.att); this.splat.over({ s: u, mpm: sim.uniforms, pos: sim.pos, vel: sim.vel, attr: sim.attr, acc: this.acc, att: this.att }, sim.count); this.unpack.over({ s: u, acc: this.acc, att: this.att, f: this.f.read, a: this.a.read }, this.res);
    for (let i = 0; i < this.smooth; i++) for (let ax = 0; ax < 3; ax++) { u.set({ axis: ax }); for (const b of [this.f, this.a]) { this.blur.over({ s: u, src: b.read, dst: b.write }, this.res); b.swap(); } }
    this.resolve.over({ s: u, f: this.f.read, a: this.a.read, oPhi: this.phi, oCol: this.color }, this.res);
  }
  /** Bindings for the WGSL returned by wgsl(). */
  get binds() { return { [this.name + 'U']: this.u, [this.name + 'Phi']: this.phi, [this.name + 'Col']: this.color, [this.name + 'Smp']: this.gpu.samplers.linear }; }
  /** WGSL declarations + functions; occupies four consecutive bindings of `group` starting at `binding`. */
  wgsl(group = 1, binding = 0) { return this.wgslAt(group, binding); }
  destroy() { for (const x of [this.acc, this.att, this.f, this.a, this.phi, this.color, this.u]) x.destroy(); }
}
const surfaceWGSL = (N, struct, G, B) => struct.replace('SurfU', N + 'UT') + /* wgsl */`
@group(${G}) @binding(${B}) var<uniform> ${N}U: ${N}UT; @group(${G}) @binding(${B + 1}) var ${N}Phi: texture_3d<f32>; @group(${G}) @binding(${B + 2}) var ${N}Col: texture_3d<f32>; @group(${G}) @binding(${B + 3}) var ${N}Smp: sampler;
fn ${N}UVW(p: vec3f) -> vec3f { return (p - ${N}U.origin) / (${N}U.cell * vec3f(${N}U.res)); }
fn ${N}Lo() -> vec3f { return ${N}U.origin + 1.5 * ${N}U.cell; }
fn ${N}Hi() -> vec3f { return ${N}U.origin + ${N}U.cell * (vec3f(${N}U.res) - 1.5); }
// Tricubic B-spline filtering with 8 trilinear taps (Sigg & Hadwiger 2005): C2-continuous, so normals show no voxel facets
fn ${N}Cubic(p: vec3f) -> vec4f { let r = vec3f(${N}U.res); let x = ${N}UVW(p) * r - 0.5; let i = floor(x); let f = x - i; let g = 1.0 - f; let w0 = g * g * g / 6.0; let w1 = 2.0 / 3.0 - 0.5 * f * f * (2.0 - f); let w2 = 2.0 / 3.0 - 0.5 * g * g * (2.0 - g); let w3 = f * f * f / 6.0;
  let a = w0 + w1; let b = w2 + w3; let u = (i - 0.5 + w1 / a) / r; let v = (i + 1.5 + w3 / b) / r; var s = vec4f(0.0);
  for (var k = 0; k < 8; k++) { let m = vec3<bool>((k & 1) != 0, (k & 2) != 0, (k & 4) != 0); let w = select(a, b, m); s += w.x * w.y * w.z * textureSampleLevel(${N}Phi, ${N}Smp, select(u, v, m), 0.0); } return s; }
// Approximate signed distance in metres (exact sign, magnitude saturates at 4 cells)
fn ${N}SDF(p: vec3f) -> f32 { return textureSampleLevel(${N}Phi, ${N}Smp, ${N}UVW(p), 0.0).x * ${N}U.cell; }
fn ${N}Smooth(p: vec3f) -> f32 { return ${N}Cubic(p).x * ${N}U.cell; }
// Density relative to rest (1 inside), blurred
fn ${N}Density(p: vec3f) -> f32 { return textureSampleLevel(${N}Phi, ${N}Smp, ${N}UVW(p), 0.0).y; }
fn ${N}Temp(p: vec3f) -> f32 { return ${N}Cubic(p).z; }
fn ${N}Color(p: vec3f) -> vec3f { return textureSampleLevel(${N}Col, ${N}Smp, ${N}UVW(p), 0.0).rgb; }
fn ${N}Normal(p: vec3f) -> vec3f { let h = 0.75 * ${N}U.cell; let k = vec2f(1.0, -1.0); return normalize(k.xyy * ${N}Smooth(p + k.xyy * h) + k.yyx * ${N}Smooth(p + k.yyx * h) + k.yxy * ${N}Smooth(p + k.yxy * h) + k.xxx * ${N}Smooth(p + k.xxx * h) + vec3f(1e-9)); }
// First crossing of the surface in [t0, t1], or -1. side = +1 from outside, -1 while travelling inside.
fn ${N}Trace(ro: vec3f, rd: vec3f, t0: f32, t1: f32, side: f32) -> f32 {
  let inv = 1.0 / select(rd, vec3f(1e-8), abs(rd) < vec3f(1e-8)); let a = (${N}Lo() - ro) * inv; let b = (${N}Hi() - ro) * inv; let mn = min(a, b); let mx = max(a, b); var t = max(t0, max(mn.x, max(mn.y, mn.z))); let te = min(t1, min(mx.x, min(mx.y, mx.z))); if (t >= te) { return -1.0; }
  var pt = t; let c = ${N}U.cell; for (var i = 0; i < 400; i++) { let d = side * ${N}SDF(ro + rd * t); if (d < 0.0) { if (i == 0) { return t; } var lo = pt; var hi = t; for (var k = 0; k < 7; k++) { let m = 0.5 * (lo + hi); if (side * ${N}Smooth(ro + rd * m) < 0.0) { hi = m; } else { lo = m; } } return 0.5 * (lo + hi); }
    pt = t; t += max(d * 0.8, 0.3 * c); if (t > te) { break; } } return -1.0; }
`;
