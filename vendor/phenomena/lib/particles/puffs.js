/**
 * lib/particles/puffs.js — soft translucent particles (smoke, dust, steam, spray): GPU depth-sorted, self-shadowed through LightRig deep opacity maps.
 * Per frame: compute lights every puff once (volume-sampled shadows, octave multiple scattering), radix sort by view depth, blend back to front.
 */
import { RadixSort } from './sort.js';
import { spread, LINEAR } from './util.js';
export const PUFF_STRUCT = /* wgsl */`
struct Puff { pos: vec3f, radius: f32, albedo: vec3f, density: f32, emission: vec3f, angle: f32, seed: u32 }
`;
const SLICES = 32, SPR = 128;
export const PUFF_DEFAULTS = { g: 0.45, back: -0.15, backMix: 0.35, softness: 1, shadow: 1, detail: 1, sortBits: 20, minAlpha: 0.002 };

export class PuffRenderer {
  /** @param {object} o { capacity, rig, code: WGSL `fn puff(i: u32) -> Puff` with bindings in @group(1). density = optical depth through the centre. } */
  constructor(gpu, { capacity, rig, code, octaves = 5 }) {
    this.gpu = gpu; this.rig = rig; this.capacity = capacity; const hooks = '\n#include <hash>\n' + PUFF_STRUCT + code;
    this.U = gpu.uniforms('PuffU', { count: 'u32', first: 'u32', g: 'f32', back: 'f32', backMix: 'f32', softness: 'f32', shadow: 'f32', detail: 'f32', useDepth: 'u32', minAlpha: 'f32' });
    this.keys = gpu.buffer(capacity * 4); this.order = gpu.buffer(capacity * 4); this.lit = gpu.buffer(capacity * 32); this.sort = new RadixSort(gpu, capacity); this.noDepth = gpu.texture({ size: [1, 1], format: 'depth32float' });
    // Baked chord thickness through noise-eroded spheres: r = optical thickness, g = unshaped mean depth of the mass (-1 front .. 1 back)
    this.sprites = gpu.texture({ size: [SPR, SPR, SLICES], array: true, format: 'rgba16float', mips: true });
    gpu.kernel({ label: 'puff-bake', code: /* wgsl */`
#include <noise>
@group(0) @binding(0) var dst: texture_storage_2d_array<rgba16float, write>;
@compute @workgroup_size(8, 8, 1) fn main(@builtin(global_invocation_id) i: vec3u) { let q = (vec2f(i.xy) + 0.5) / ${SPR}.0 * 2.0 - 1.0; let r2 = dot(q, q); var a = 0.0; var zm = 0.0; if (r2 < 1.0) { for (var k = 0; k < 24; k++) { let z = (f32(k) + 0.5) / 12.0 - 1.0; let p = vec3f(q, z); let r = length(p); if (r >= 1.0) { continue; }
    let n = fbm(p * 1.55 + f32(i.z) * 13.7, ${octaves}); let d = smoothstep(0.0, 0.42, 1.0 - r + 0.95 * n - 0.16) * smoothstep(1.0, 0.72, r); a += d / 12.0; zm += d * z / 12.0; } }
  textureStore(dst, i.xy, i.z, vec4f(a, zm / max(a, 1e-3), 0.0, 1.0)); }` }).over({ dst: this.sprites.view({ mip: 0, dimension: '2d-array' }) }, SPR, SPR, SLICES); gpu.mips(this.sprites);
    this.prep = gpu.kernel({ label: 'puff-light', code: /* wgsl */`
#include <view>
#include <hash>
#include <phase>
${this.U.wgsl}${LINEAR}
@group(0) @binding(0) var<uniform> view: View; @group(0) @binding(1) var<uniform> pu: PuffU; @group(0) @binding(2) var<storage, read_write> keys: array<u32>; @group(0) @binding(3) var<storage, read_write> order: array<u32>; @group(0) @binding(4) var<storage, read_write> lit: array<vec4f>;
${rig.wgsl(0, 5)}
${hooks}
@compute @workgroup_size(64) fn main(@builtin(local_invocation_index) li: u32, @builtin(workgroup_id) w: vec3u, @builtin(num_workgroups) nw: vec3u) { let i = linGroup(w, nw) * 64u + li; if (i >= pu.count) { return; } let p = puff(i + pu.first); order[i] = i; let z = dot(p.pos - view.eye, view.fwd);
  let c = view.viewProj * vec4f(p.pos, 1.0); let m = p.radius / max(z * view.tanHalfFov, 1e-5); let off = !(p.radius > 0.0) || !(p.density > 0.0) || z < view.near || any(abs(c.xy) > c.w * (1.0 + vec2f(m / view.aspect, m) * 1.5));
  if (off) { keys[i] = 0xffffffffu; return; } keys[i] = 0xfffffffeu - u32(clamp((log2(z) + 12.0) / 28.0, 0.0, 1.0) * 4294000000.0);
  var s = pcg(i + 77u); let V = normalize(p.pos - view.eye); var A = vec3f(0.0); var B = vec3f(0.0);
  for (var l = 0u; l < rigU.count; l++) { let L = rigDirTo(l, p.pos); let E = rigColor(l, p.pos); let cs = dot(V, L); let jit = (rand3(&s) * 2.0 - 1.0) * 0.45 * p.radius;
    let ta = rigTau(l, p.pos + L * 0.62 * p.radius + jit, 0.0, rand(&s)) * pu.shadow; let tb = rigTau(l, p.pos - L * 0.62 * p.radius - jit, 0.0, rand(&s)) * pu.shadow;
    if (rigU.color[l].w > 0.5) { let f = 0.0795774715; A += E * f * (exp(-ta) + 0.3 * exp(-0.3 * ta)); B += E * f * (exp(-tb) + 0.3 * exp(-0.3 * tb)); } else { A += E * multiScatter(ta, cs, pu.g, pu.back, pu.backMix); B += E * multiScatter(tb, cs, pu.g, pu.back, pu.backMix); } }
  lit[i * 2u] = vec4f(A, 0.0); lit[i * 2u + 1u] = vec4f(B, 0.0); }` });
    this.draw = gpu.raster({ label: 'puffs', targets: [{ format: 'rgba16float', blend: 'premultiplied' }], code: /* wgsl */`
#include <view>
${this.U.wgsl}
@group(0) @binding(0) var<uniform> view: View; @group(0) @binding(1) var<uniform> pu: PuffU; @group(0) @binding(2) var<storage, read> keys: array<u32>; @group(0) @binding(3) var<storage, read> order: array<u32>; @group(0) @binding(4) var<storage, read> lit: array<vec4f>;
@group(0) @binding(5) var spr: texture_2d_array<f32>; @group(0) @binding(6) var smp: sampler; @group(0) @binding(7) var sceneDepth: texture_depth_2d;
${rig.wgsl(0, 8)}
${hooks}
struct PV { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) @interpolate(flat) a: vec4f, @location(2) @interpolate(flat) b: vec4f, @location(3) @interpolate(flat) e: vec4f, @location(4) @interpolate(flat) ld: vec3f, @location(5) @interpolate(flat) k: vec2u, @location(6) q: vec2f }
@vertex fn vs(@builtin(vertex_index) vi: u32) -> PV { let r = vi / 6u; let v = vi % 6u; var o: PV; o.pos = vec4f(0.0, 0.0, 2.0, 1.0); if (keys[r] == 0xffffffffu) { return o; } let i = order[r]; let p = puff(i + pu.first); let q = vec2f(f32(v == 1u || v == 2u || v == 4u), f32(v == 2u || v == 4u || v == 5u)) * 2.0 - 1.0;
  o.pos = view.viewProj * vec4f(p.pos + (view.right * q.x + view.up * q.y) * p.radius, 1.0); let c = cos(p.angle); let s = sin(p.angle); o.q = q; o.uv = vec2f(c * q.x - s * q.y, s * q.x + c * q.y) * 0.5 + 0.5; let L = rigDirTo(0u, p.pos); o.ld = vec3f(dot(L, view.right), dot(L, view.up), -dot(L, view.fwd));
  o.a = vec4f(lit[i * 2u].rgb * p.albedo, p.density); o.b = vec4f(lit[i * 2u + 1u].rgb * p.albedo, p.radius); o.e = vec4f(p.emission, 0.0); o.k = vec2u(p.seed % ${SLICES}u, 0u); return o; }
@fragment fn fs(in: PV) -> @location(0) vec4f { let r2 = dot(in.q, in.q); if (r2 > 1.0) { discard; } let t = textureSampleLevel(spr, smp, in.uv, in.k.x, 0.0).rg; let shape = mix((1.0 - r2) * (1.0 - r2), t.r, pu.detail); var tau = in.a.w * shape;
  if (pu.useDepth != 0u) { let zs = view.proj[3][2] / (textureLoad(sceneDepth, vec2i(in.pos.xy), 0) + view.proj[2][2]); tau *= clamp((zs - in.pos.w) / (in.b.w * pu.softness) + 0.5, 0.0, 1.0); }
  tau *= smoothstep(0.0, 1.0, (in.pos.w - view.near) / in.b.w); let al = 1.0 - exp(-tau); if (al < pu.minAlpha) { discard; }
  let h = vec3f(in.q, sqrt(max(1.0 - r2, 0.0)) * 0.6 - t.g); let k = clamp(0.5 + 0.62 * dot(h, in.ld) + 0.25 * (shape - 0.5), 0.0, 1.0); return vec4f((mix(in.b.rgb, in.a.rgb, k) + in.e.rgb) * al, al); }` });
    this.castSrc = { depthFs: 'fsDepth', code: /* wgsl */`${this.U.wgsl}
@group(0) @binding(3) var<uniform> pu: PuffU; @group(0) @binding(4) var spr: texture_2d_array<f32>; @group(0) @binding(5) var smp: sampler;
${hooks}
struct CV { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) q: vec2f, @location(2) @interpolate(flat) d: vec3f, @location(3) @interpolate(flat) k: u32 }
@vertex fn vs(@builtin(vertex_index) vi: u32) -> CV { let i = vi / 6u; let v = vi % 6u; var o: CV; o.pos = vec4f(0.0, 0.0, 2.0, 1.0); let p = puff(i + pu.first); if (!(p.radius > 0.0) || !(p.density > 0.0)) { return o; } let q = vec2f(f32(v == 1u || v == 2u || v == 4u), f32(v == 2u || v == 4u || v == 5u)) * 2.0 - 1.0;
  let tx = rigProject(rigI.l, p.pos).w; let e = max(p.radius, 0.5 * tx); o.pos = rigVertex(p.pos + (rigU.right[rigI.l].xyz * q.x + rigU.up[rigI.l].xyz * q.y) * e); o.q = q; let c = cos(p.angle); let s = sin(p.angle); o.uv = vec2f(c * q.x - s * q.y, s * q.x + c * q.y) * 0.5 + 0.5; let a = p.radius / e; o.d = vec3f(p.density * a * a, p.radius, 0.0); o.k = p.seed % ${SLICES}u; return o; }
fn shp(in: CV) -> f32 { let r2 = dot(in.q, in.q); if (r2 > 1.0) { return 0.0; } return mix((1.0 - r2) * (1.0 - r2), textureSampleLevel(spr, smp, in.uv, in.k, 0.0).r, pu.detail); }
@fragment fn fsDepth(in: CV) -> @builtin(frag_depth) f32 { if (shp(in) * in.d.x < 0.004) { discard; } return clamp(in.pos.z - in.d.y * sqrt(max(1.0 - dot(in.q, in.q), 0.0)) / (2.0 * rigU.radius), 0.0, 1.0); }
@fragment fn fsTau(in: CV) -> RigOut { return rigStackSoft(in.pos, shp(in) * in.d.x, in.d.y * 0.8); }` };
  }
  /** What to draw; call before rig.update(). opts: { count, first=0, binds, ...PUFF_DEFAULTS } */
  set({ count, first = 0, binds = this.binds, ...o }) { const p = (this.opt = { ...PUFF_DEFAULTS, ...o }); if (count > this.capacity) throw new Error('PuffRenderer: count > capacity'); this.count = count; this.binds = binds; this.U.set({ ...p, count, first, useDepth: 0 }); return this; }
  castDepth(pass, rig, B) { this.cast ||= rig.casterPipelines(this.castSrc, 'puff'); this.cast.depth.draw(pass, { ...B, ...this._c() }, this.count * 6); }
  castTau(pass, rig, B) { this.cast.tau.draw(pass, { ...B, ...this._c() }, this.count * 6); }
  _c() { return { pu: this.U, spr: this.sprites, smp: this.gpu.samplers.linear, ...this.binds }; }
  /** Blend over target. depth (optional depth32float Tex) gives soft intersections; it is not written. */
  render({ target, view, depth }) {
    const g = this.gpu; if (!depth && !this._z) { this._z = true; g.pass([], { depth: this.noDepth }).end(); } this.U.set({ useDepth: depth ? 1 : 0 });
    this.prep.run({ view, pu: this.U, keys: this.keys, order: this.order, lit: this.lit, ...this.rig.binds, ...this.binds }, ...spread(Math.ceil(this.count / 64)));
    this.sort.run(this.keys, this.order, this.count, { bits: this.opt.sortBits, shift: 32 - this.opt.sortBits });
    const p = g.pass(target, { load: true }); this.draw.draw(p, { view, pu: this.U, keys: this.keys, order: this.order, lit: this.lit, spr: this.sprites, smp: g.samplers.linear, sceneDepth: depth || this.noDepth, ...this.rig.binds, ...this.binds }, this.count * 6); p.end();
  }
  destroy() { for (const x of [this.keys, this.order, this.lit, this.sort, this.noDepth, this.sprites, this.U]) x.destroy(); }
}
