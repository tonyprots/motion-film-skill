/**
 * lib/particles/spheres.js — opaque sphere / ellipsoid impostors. Ray-traced per pixel, so silhouettes, normals and depth are exact at any size.
 * Visibility buffer first (id + depth), then one lighting pass per visible pixel: LightRig shadows, GGX, contact AO.
 */
export const GRAIN_STRUCT = /* wgsl */`
struct Grain { pos: vec3f, radius: f32, axes: vec3f, rot: vec4f }
struct Surface { albedo: vec3f, rough: f32, metal: f32, normal: vec3f, emission: vec3f }
`;
/** Default hook: `grains` = vec4f(xyz, radius), radius <= 0 hides. */
export const grainBuffer = /* wgsl */`
@group(1) @binding(0) var<storage, read> grains: array<vec4f>;
fn grain(i: u32) -> Grain { let g = grains[i]; return Grain(g.xyz, g.w, vec3f(1.0), vec4f(0.0, 0.0, 0.0, 1.0)); }
`;
export const grainMaterialDefault = /* wgsl */`
fn grainMaterial(i: u32, p: vec3f, n: vec3f, local: vec3f) -> Surface { return Surface(vec3f(0.55), 0.45, 0.0, n, vec3f(0.0)); }
`;
/** Environment reflection hook; default black. */
export const grainEnvDefault = /* wgsl */`
fn grainEnv(d: vec3f, rough: f32) -> vec3f { return vec3f(0.0); }
`;
const HIT = /* wgsl */`
fn qrot(q: vec4f, v: vec3f) -> vec3f { let t = 2.0 * cross(q.xyz, v); return v + q.w * t + cross(q.xyz, t); }
fn qinv(q: vec4f, v: vec3f) -> vec3f { return qrot(vec4f(-q.xyz, q.w), v); }
// Nearest hit of a ray with an ellipsoid; xyz = point on the unit sphere (local), w = t, or w < 0 for a miss. b*b-c is evaluated from the perpendicular offset, stable far away.
fn grainHit(g: Grain, o: vec3f, d: vec3f) -> vec4f { let s = 1.0 / (g.radius * g.axes); let ro = qinv(g.rot, o - g.pos) * s; let rd = qinv(g.rot, d) * s; let L = length(rd); let u = rd / L; let b = dot(ro, u); let perp = ro - u * b; let h = 1.0 - dot(perp, perp); if (h < 0.0) { return vec4f(0.0, 0.0, 0.0, -1.0); } let q = -b - sqrt(h); return vec4f(perp - u * sqrt(h), q / L); }
fn grainNormal(g: Grain, l: vec3f) -> vec3f { return normalize(qrot(g.rot, l / g.axes)); }
fn corner(v: u32) -> vec2f { return vec2f(f32(v == 1u || v == 2u || v == 4u), f32(v == 2u || v == 4u || v == 5u)) * 2.0 - 1.0; }
`;
export const SPHERE_DEFAULTS = { ao: 1, aoRadius: 0, aoSamples: 8, radiusScale: 1 };

export class SphereRenderer {
  /**
   * @param {object} o
   * @param {string} [o.code]  WGSL hooks (bindings in @group(1)): grain(i)->Grain, grainMaterial(i,p,n,local)->Surface, grainEnv(d,rough)->vec3f. Missing hooks get defaults.
   * @param {LightRig} o.rig
   */
  constructor(gpu, { width, height, code = '', rig }) {
    this.gpu = gpu; this.width = width; this.height = height; this.rig = rig; const has = (f) => new RegExp(`fn\\s+${f}\\s*\\(`).test(code);
    const hooks = '\n#include <hash>\n' + GRAIN_STRUCT + (has('grain') ? '' : grainBuffer) + code + (has('grainMaterial') ? '' : grainMaterialDefault) + (has('grainEnv') ? '' : grainEnvDefault);
    this.U = gpu.uniforms('SphereU', { count: 'u32', first: 'u32', ao: 'f32', aoRadius: 'f32', aoSamples: 'u32', scale: 'f32' });
    const get = /* wgsl */`fn grainAt(i: u32) -> Grain { var g = grain(i + gu.first); g.radius *= gu.scale; return g; }\n`;
    this.ids = gpu.texture({ size: [width, height], format: 'r32uint' });
    this.vis = gpu.raster({ label: 'sphere-visibility', targets: ['r32uint'], depth: true, code: /* wgsl */`
#include <view>
${this.U.wgsl}
@group(0) @binding(0) var<uniform> view: View; @group(0) @binding(1) var<uniform> gu: SphereU;
${hooks}${HIT}${get}
struct SV { @builtin(position) pos: vec4f, @location(0) p: vec3f, @location(1) @interpolate(flat) id: u32 }
@vertex fn vs(@builtin(vertex_index) vi: u32) -> SV { let id = vi / 6u; let g = grainAt(id); var o: SV; o.id = id; o.pos = vec4f(0.0, 0.0, 2.0, 1.0); let R = g.radius * max(g.axes.x, max(g.axes.y, g.axes.z)); if (!(R > 0.0)) { return o; }
  let c = g.pos - view.eye; let D = length(c); if (D <= R * 1.01) { return o; } let f = c / D; let x = normalize(cross(f, select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(f.y) > 0.95))); let y = cross(x, f);
  let e = R * D / sqrt(D * D - R * R); let q = corner(vi % 6u); o.p = g.pos + (x * q.x + y * q.y) * e; o.pos = view.viewProj * vec4f(o.p, 1.0); return o; }
struct SO { @location(0) id: u32, @builtin(frag_depth) z: f32 }
@fragment fn fs(in: SV) -> SO { let g = grainAt(in.id); let d = normalize(in.p - view.eye); let h = grainHit(g, view.eye, d); if (h.w <= 0.0) { discard; } let w = h.w * dot(d, view.fwd); return SO(in.id + 1u, clamp(view.proj[3][2] / w - view.proj[2][2], 0.0, 1.0)); }` });
    this.shade = gpu.raster({ label: 'sphere-shade', targets: ['rgba16float'], code: /* wgsl */`
#include <view>
#include <pbr>
${this.U.wgsl}
@group(0) @binding(0) var<uniform> view: View; @group(0) @binding(1) var<uniform> gu: SphereU; @group(0) @binding(2) var idTex: texture_2d<u32>; @group(0) @binding(3) var zTex: texture_depth_2d;
${rig.wgsl(0, 4)}
${hooks}${HIT}${get}
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(f32((i << 1u) & 2u) * 2.0 - 1.0, 1.0 - f32(i & 2u) * 2.0, 0.0, 1.0); }
fn wOf(z: f32) -> f32 { return view.proj[3][2] / (z + view.proj[2][2]); }
@fragment fn fs(@builtin(position) px: vec4f) -> @location(0) vec4f {
  let id = textureLoad(idTex, vec2i(px.xy), 0).r; if (id == 0u) { discard; } let g = grainAt(id - 1u);
  let ray = cameraRay(view, px.xy / view.resolution, vec2f(0.5)); let h = grainHit(g, view.eye, ray.d); let p = view.eye + ray.d * abs(h.w); let n0 = grainNormal(g, h.xyz); let m = grainMaterial(id - 1u + gu.first, p, n0, h.xyz); let n = m.normal; let v = -ray.d;
  var s = seedPixel(vec2u(px.xy), view.seed * 2u + 1u); var ao = 1.0;
  if (gu.ao > 0.0 && gu.aoSamples > 0u) { let R = select(g.radius * 3.0, gu.aoRadius, gu.aoRadius > 0.0); var occ = 0.0; for (var i = 0u; i < gu.aoSamples; i++) { let d = cosineDir(n0, fract(vec2f(0.7548776662, 0.5698402910) * f32(i) + rand2(&s))); let q = p + n0 * g.radius * 0.02 + d * R * max(rand(&s), 0.05); let c = view.viewProj * vec4f(q, 1.0); if (c.w <= 0.0) { continue; }
      let uv = c.xy / c.w * vec2f(0.5, -0.5) + 0.5; if (any(uv < vec2f(0.0)) || any(uv >= vec2f(1.0))) { continue; } let zw = wOf(textureLoad(zTex, vec2i(uv * view.resolution), 0)); let dz = c.w - zw; if (dz > R * 0.02) { occ += smoothstep(3.0 * R, R, dz); } } ao = pow(max(1.0 - occ / f32(gu.aoSamples), 0.0), gu.ao); }
  var c = m.emission; let nv = max(dot(n, v), 1e-3);
  for (var l = 0u; l < rigU.count; l++) { let L = rigDirTo(l, p); let nl = dot(n, L); if (nl <= 0.0) { continue; } let T = rigTransmittance(l, p + n0 * (g.radius * 0.03 + min(1.6 * rigProject(l, p).w, g.radius * 0.6)), g.radius * 0.02, rand(&s)); // normal offset in shadow-map texels: no acne on grains only a few texels wide
    if (rigU.color[l].w > 0.5) { c += rigColor(l, p) * T * m.albedo * (1.0 - m.metal) / PI * nl; } else { c += rigColor(l, p) * T * brdf(n, v, L, m.albedo, m.metal, m.rough); } }
  let f0 = mix(vec3f(0.04), m.albedo, m.metal); let so = clamp(pow(nv + ao, exp2(-16.0 * m.rough - 1.0)) - 1.0 + ao, 0.0, 1.0); c += grainEnv(reflect(-v, n), m.rough) * envBRDF(f0, m.rough, nv) * so;
  return vec4f(c, 1.0); }` });
    this.castSrc = { depthFs: 'fsDepth', code: /* wgsl */`${this.U.wgsl}
@group(0) @binding(3) var<uniform> gu: SphereU;
${hooks}${HIT}${get}
struct CV { @builtin(position) pos: vec4f, @location(0) p: vec3f, @location(1) @interpolate(flat) id: u32, @location(2) @interpolate(flat) cov: f32 }
@vertex fn vs(@builtin(vertex_index) vi: u32) -> CV { let id = vi / 6u; let g = grainAt(id); var o: CV; o.id = id; o.pos = vec4f(0.0, 0.0, 2.0, 1.0); let R = g.radius * max(g.axes.x, max(g.axes.y, g.axes.z)); if (!(R > 0.0)) { return o; } let L = rigDirTo(rigI.l, g.pos); let x = normalize(cross(L, select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(L.y) > 0.95))); let y = cross(x, L);
  let tx = rigProject(rigI.l, g.pos).w; let e = max(R * 1.02, 0.5 * tx); o.cov = min(R * R * 3.14159 / (tx * tx), 1.0); let q = corner(vi % 6u); o.p = g.pos + (x * q.x + y * q.y) * e; o.pos = rigVertex(o.p); return o; }
// Light-space surface depth; grains smaller than a texel become fractional blockers instead of vanishing.
fn surf(in: CV) -> vec2f { let g = grainAt(in.id); if (in.cov < 1.0) { return vec2f(in.pos.z, in.cov); } let L = rigDirTo(rigI.l, g.pos); let h = grainHit(g, in.p + L * g.radius * 4.0, -L); if (h.w < 0.0) { return vec2f(-1.0); } return vec2f(in.pos.z + (h.w - g.radius * 4.0) / (2.0 * rigU.radius), 1.0); }
@fragment fn fsDepth(in: CV) -> @builtin(frag_depth) f32 { let s = surf(in); if (s.y < 0.0) { discard; } return clamp(s.x, 0.0, 1.0); }
@fragment fn fsTau(in: CV) -> RigOut { let s = surf(in); if (s.y < 0.0) { discard; } return rigStack(vec4f(in.pos.xy, s.x, 1.0), -log(1.0 - min(s.y, 0.9995))); }` };
  }
  /** What to draw; call before rig.update(). opts: { count, first=0, binds, radiusScale=1, ao=1, aoRadius=0 (0: 3 grain radii), aoSamples=8 } */
  set({ count, first = 0, binds = this.binds, ...o }) { const p = { ...SPHERE_DEFAULTS, ...o }; this.count = count; this.binds = binds; this.U.set({ count, first, ao: p.ao, aoRadius: p.aoRadius, aoSamples: p.aoSamples, scale: p.radiusScale }); return this; }
  castDepth(pass, rig, B) { this.cast ||= rig.casterPipelines(this.castSrc, 'sphere'); this.cast.depth.draw(pass, { ...B, gu: this.U, ...this.binds }, this.count * 6); }
  castTau(pass, rig, B) { this.cast.tau.draw(pass, { ...B, gu: this.U, ...this.binds }, this.count * 6); }
  /** Draw into target (opaque, replaces covered pixels) and depth (depth32float Tex, tested and updated; `depthLoad: false` clears it first). */
  render({ target, view, depth, depthLoad = true }) {
    const B = { view, gu: this.U, ...this.binds }; const p = this.gpu.pass(this.ids, { depth, depthLoad }); this.vis.draw(p, B, this.count * 6); p.end();
    this.shade.full({ ...B, idTex: this.ids, zTex: depth, ...this.rig.binds }, target, { load: true });
  }
  destroy() { this.ids.destroy(); this.U.destroy(); }
}
