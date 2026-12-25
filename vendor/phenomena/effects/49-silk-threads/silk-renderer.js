/**
 * silk-renderer.js — draws fine filaments (vec4f(xyz, radius) per point) as lit, self-shadowed ribbons with a real lens.
 * Based on lib/particles/strands.js (coverage by stochastic MSAA masks, deep opacity shadows). Added here:
 *  - every filament sees its own point of the lens in every sub-frame, so 16 sub-frames blur like thousands of lens samples instead of 16 ghost images;
 *  - out of focus, a ribbon widens to the gap between its lens samples and loses the same amount of coverage;
 *  - a silk reflectance: tinted anisotropic lustre on a resolved cylinder, blended with far-field transmission (Marschner TT) for backlight.
 * The host must not shear the projection itself (no `lens: 'global'`).
 */
import { STRAND_STRUCT, FIBRE_BSDF } from '../../lib/particles/index.js';

const CURVE = (points) => /* wgsl */`
@group(1) @binding(0) var<storage, read> pts: array<vec4f>;
struct Curve { p: vec4f, t: vec3f, u: f32 }
fn curveAt(s: u32, k: u32) -> Curve { // Catmull-Rom
  let n = ${points}u; let i = min(k / su.sub, n - 2u); let f = (f32(k) - f32(i * su.sub)) / f32(su.sub); let b = s * n; let p1 = pts[b + i]; let p2 = pts[b + i + 1u];
  let p0 = pts[b + max(i, 1u) - 1u]; let p3 = pts[b + min(i + 2u, n - 1u)]; let m1 = 0.5 * (p2 - p0); let m2 = 0.5 * (p3 - p1); let f2 = f * f; let f3 = f2 * f; var c: Curve;
  c.p = (2.0 * f3 - 3.0 * f2 + 1.0) * p1 + (f3 - 2.0 * f2 + f) * m1 + (3.0 * f2 - 2.0 * f3) * p2 + (f3 - f2) * m2; c.p.w = max(c.p.w, 0.0);
  c.t = normalize(((6.0 * f2 - 6.0 * f) * (p1 - p2) + (3.0 * f2 - 4.0 * f + 1.0) * m1 + (3.0 * f2 - 2.0 * f) * m2).xyz + vec3f(1e-9, 0.0, 0.0)); c.u = (f32(i) + f) / f32(n - 1u); return c; }
fn sideOf(t: vec3f, v: vec3f, alt: vec3f) -> vec3f { let c = cross(t, v); let l = length(c); return select(alt, c / max(l, 1e-9), l > 1e-4); }
`;
export class SilkRenderer {
  /** @param {object} o { width, height, points, rig: LightRig, subdivide, material: WGSL `fn silkMaterial(s: u32, u: f32) -> Fibre`, params: uniforms bound as `silk` for the hook (optional) } */
  constructor(gpu, { width, height, points, rig, subdivide = 2, material, params }) {
    this.gpu = gpu; this.rig = rig; this.params = params; this.U = gpu.uniforms('StrandU', { sub: 'u32' }, { sub: subdivide }); this.UC = gpu.uniforms('StrandU', { sub: 'u32' }, { sub: 1 }); this.verts = ((points - 1) * subdivide + 1) * 2; this.shadowVerts = points * 2;
    this.draw = gpu.raster({ label: 'silk', samples: 4, topology: 'triangle-strip', depth: true, targets: ['rgba16float'], code: /* wgsl */`
#include <view>
#include <hash>
${this.U.wgsl}${params ? params.wgsl + '\n@group(1) @binding(1) var<uniform> silk: ' + params.name + ';' : ''}
@group(0) @binding(0) var<uniform> view: View; @group(0) @binding(1) var<uniform> su: StrandU;
${rig.wgsl(0, 2)}${STRAND_STRUCT}${CURVE(points)}${material}
struct SV { @builtin(position) pos: vec4f, @location(0) p: vec3f, @location(1) t: vec3f, @location(2) c: vec4f, @location(3) @interpolate(flat) id: u32, @location(4) side: vec3f, @location(5) w: vec2f }
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) s: u32) -> SV {
  let c = curveAt(s, vi >> 1u); let e = select(-1.0, 1.0, (vi & 1u) == 1u); let w = max(dot(c.p.xyz - view.eye, view.fwd), 1e-4); let V = normalize(view.eye - c.p.xyz); let px = 2.0 * w * view.tanHalfFov / view.resolution.y;
  let a = fract(hash11(s + 7000003u) + f32(view.sub) * 0.7548776662); let b = fract(hash11(s + 8000009u) + f32(view.sub) * 0.5698402910); let blur = view.aperture * (1.0 - w / view.focus); let lens = sqrt(a) * vec2f(cos(b * 6.2831853), sin(b * 6.2831853)) * blur;
  let hw = max(max(c.p.w, 0.5 * px), 2.6 * abs(blur) / f32(max(view.subCount, 6u))); let side = sideOf(c.t, V, view.right);
  var o: SV; o.p = c.p.xyz; o.t = c.t; o.side = side; o.pos = view.viewProj * vec4f(c.p.xyz + side * e * hw + view.right * lens.x + view.up * lens.y, 1.0); o.c = vec4f(e, c.p.w, c.p.w / hw, c.u); o.id = s; o.w = vec2f(w, c.p.w / px); return o; }
${FIBRE_BSDF}struct SO { @location(0) c: vec4f, @builtin(frag_depth) z: f32, @builtin(sample_mask) mask: u32 }
@fragment fn fs(in: SV, @builtin(sample_mask) cov: u32) -> SO {
  var sd = pcg(in.id * 9781u + pcg(u32(in.pos.x) + pcg(u32(in.pos.y) + pcg(view.seed)))); let k = u32(floor(in.c.z * 4.0 + rand(&sd))); if (k == 0u) { discard; }
  var mask = 15u; if (k < 4u) { let r = u32(rand(&sd) * 4.0) & 3u; let b = (1u << k) - 1u; mask = ((b << r) | (b >> (4u - r))) & 15u; } if ((mask & cov) == 0u) { discard; }
  let m = silkMaterial(in.id, in.c.w); let V = normalize(view.eye - in.p); let T = normalize(in.t); let B = normalize(in.side - T * dot(in.side, T)); var F = cross(B, T); if (dot(F, V) < 0.0) { F = -F; }
  let v = clamp(in.c.x, -0.98, 0.98); let q = sqrt(1.0 - v * v); let N = F * q + B * v; let R = in.c.y; let ps = in.p + N * R; let Bn = cross(N, T); let at = max(m.rough * m.rough, 0.01); let ab = max(0.55 * m.rough + 0.25, at); var c = m.emission;
  let tint = m.color / max(max(m.color.r, max(m.color.g, m.color.b)), 1e-3);
  for (var l = 0u; l < rigU.count; l++) {
    let L = rigDirTo(l, ps); let E = rigColor(l, ps); let tau = rigTau(l, ps, R, rand(&sd)); let vis = exp(-tau); let deep = exp(-0.22 * tau) * m.scatter; let nl = dot(N, L);
    let wrap = saturate((nl + 0.25) / 1.25) / 1.25; let spec = aniso(N, T, Bn, V, L, at, ab) * saturate(nl) * schlick(dot(normalize(V + L), V)) * m.sheen;
    let f = m.yarn * (m.color / SPI * wrap + mix(vec3f(1.0), tint, 0.88) * spec) + (1.0 - m.yarn) * hairBsdf(T, V, L, m);
    c += E * (f * vis + m.color * m.color / SPI * 0.32 * max(deep - vis * m.scatter, 0.0)); // second term: light that arrived through neighbouring fibres
  }
  var o: SO; o.z = clamp(view.proj[3][2] / (in.w.x - R * q) - view.proj[2][2], 0.0, 1.0); o.c = vec4f(c, 1.0); o.mask = mask & cov; return o; }` });
    this.castSrc = { topology: 'triangle-strip', code: /* wgsl */`${this.U.wgsl}
@group(0) @binding(3) var<uniform> su: StrandU;
${CURVE(points)}
struct CV { @builtin(position) pos: vec4f, @location(0) a: f32 }
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) s: u32) -> CV { let c = curveAt(s, vi >> 1u); let e = select(-1.0, 1.0, (vi & 1u) == 1u); let L = rigDirTo(rigI.l, c.p.xyz); let hw = max(c.p.w, 0.5 * rigProject(rigI.l, c.p.xyz).w);
  var o: CV; o.pos = rigVertex(c.p.xyz + sideOf(c.t, L, rigU.right[rigI.l].xyz) * e * hw); o.a = clamp(c.p.w / hw, 0.0, 0.998); return o; }
@fragment fn fsTau(in: CV) -> RigOut { return rigStack(in.pos, -log(1.0 - in.a)); }` };
    this.color = gpu.texture({ size: [width, height], format: 'rgba16float', samples: 4 }); this.z4 = gpu.texture({ size: [width, height], format: 'depth32float', samples: 4 });
    this.comp = gpu.screen({ label: 'silk-resolve', targets: [{ format: 'rgba16float', blend: 'premultiplied' }], code: `@group(0) @binding(0) var c: texture_multisampled_2d<f32>; @fragment fn fs(in: FsIn) -> @location(0) vec4f { var s = vec4f(0.0); for (var i = 0; i < 4; i++) { s += textureLoad(c, vec2i(in.pos.xy), i); } return s * 0.25; }` });
  }
  /** Which buffer to draw. Call before rig.update({ casters: [this] }). */
  set({ pts, strands }) { this.pts = pts; this.strands = strands; return this; }
  castDepth(pass, rig, B) { this.cast ||= rig.casterPipelines(this.castSrc, 'silk'); this.cast.depth.draw(pass, { ...B, su: this.UC, pts: this.pts }, this.shadowVerts, this.strands); }
  castTau(pass, rig, B) { this.cast.tau.draw(pass, { ...B, su: this.UC, pts: this.pts }, this.shadowVerts, this.strands); }
  /** Composite the filaments over `target`. */
  render({ target, view }) {
    const p = this.gpu.enc.beginRenderPass({ colorAttachments: [{ view: this.color.view(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }], depthStencilAttachment: { view: this.z4.view(), depthLoadOp: 'clear', depthClearValue: 1, depthStoreOp: 'discard' } });
    this.draw.draw(p, { view, su: this.U, pts: this.pts, silk: this.params, ...this.rig.binds }, this.verts, this.strands); p.end(); this.comp.full({ c: this.color }, target, { load: true });
  }
  destroy() { for (const x of [this.color, this.z4, this.U, this.UC]) x.destroy(); }
}
