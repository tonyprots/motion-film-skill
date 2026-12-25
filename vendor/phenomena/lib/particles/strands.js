/**
 * lib/particles/strands.js — millions of curve segments as camera-facing ribbons that shade, shadow and depth-test like round fibres.
 *  - Coverage: ribbons never get thinner than ~1 px; the missing width becomes fractional coverage, resolved by stochastic
 *    sample masks on 4x MSAA (order independent, converges over sub-frames), so sub-pixel hairs keep their exact energy.
 *  - Shading: 'yarn' = near-field cylinder with anisotropic GGX + ply twist; 'hair' = Marschner R/TT/TRT (Karis 2016 fit). Blend with Fibre.yarn.
 *  - Shadows: LightRig deep opacity maps, with a multiple-scattering tail tinted by the fibre colour.
 */
export const STRAND_STRUCT = /* wgsl */`
struct Fibre { color: vec3f, rough: f32, sheen: f32, yarn: f32, scatter: f32, ply: f32, emission: vec3f }
`;
/** Default hooks: `pts` = vec4f(xyz, radius) for strand s, point i at pts[s * pointsPerStrand + i]. */
export const strandBuffer = (pointsPerStrand) => /* wgsl */`
@group(1) @binding(0) var<storage, read> pts: array<vec4f>;
fn strandPoint(s: u32, i: u32) -> vec4f { return pts[s * ${pointsPerStrand}u + i]; }
`;
export const strandMaterialDefault = /* wgsl */`
fn strandMaterial(s: u32, u: f32, p: vec3f) -> Fibre { return Fibre(vec3f(0.6, 0.45, 0.3), 0.25, 1.0, 1.0, 0.5, 0.0, vec3f(0.0)); }
`;
/** Fibre reflectance, reusable on its own: aniso() = GGX D*V, hairBsdf() = far-field R + TT + TRT + multiple scattering, cosine included. */
export const FIBRE_BSDF = /* wgsl */`
const SPI = 3.14159265359;
fn aniso(n: vec3f, t: vec3f, b: vec3f, v: vec3f, l: vec3f, at: f32, ab: f32) -> f32 { // GGX, D * V
  let h = normalize(v + l); let th = dot(t, h) / at; let bh = dot(b, h) / ab; let nh = dot(n, h); let d = th * th + bh * bh + nh * nh; let D = 1.0 / (SPI * at * ab * d * d); let nv = max(dot(n, v), 0.02); let nl = max(dot(n, l), 0.0);
  let gv = nl * length(vec3f(at * dot(t, v), ab * dot(b, v), nv)); let gl = nv * length(vec3f(at * dot(t, l), ab * dot(b, l), nl)); return D * 0.5 / max(gv + gl, 1e-5); }
fn gauss(b: f32, x: f32) -> f32 { return exp(-0.5 * x * x / (b * b)) / (2.50662827 * b); }
fn schlick(c: f32) -> f32 { let f0 = 0.0465; return f0 + (1.0 - f0) * pow(1.0 - clamp(c, 0.0, 1.0), 5.0); }
fn hairBsdf(T: vec3f, V: vec3f, L: vec3f, m: Fibre) -> vec3f { // far-field Marschner, times cos(theta_i)
  let sl = clamp(dot(T, L), -1.0, 1.0); let sv = clamp(dot(T, V), -1.0, 1.0); let cd = cos(0.5 * abs(asin(sv) - asin(sl))); let lp = L - sl * T; let vp = V - sv * T; let cphi = dot(lp, vp) / sqrt(dot(lp, lp) * dot(vp, vp) + 1e-6); let ch = sqrt(saturate(0.5 + 0.5 * cphi));
  let b = max(m.rough * m.rough, 0.004); let x = sl + sv; let np = 1.19 / cd + 0.36 * cd; var S = vec3f(0.0); let vl = dot(V, L);
  let sh = 0.035; let sa = sin(-2.0 * sh); S += m.sheen * gauss(b * 1.414 * ch + 1e-3, x - (2.0 * sa * (cos(sa) * ch * sqrt(1.0 - sv * sv) + sa * sv))) * 0.25 * ch * schlick(sqrt(saturate(0.5 + 0.5 * vl)));
  { let a = 1.0 / np; let h = ch * (1.0 + a * (0.6 - 0.8 * cphi)); let f = schlick(cd * sqrt(saturate(1.0 - h * h))); let Tp = pow(m.color, vec3f(0.5 * sqrt(max(1.0 - h * h * a * a, 0.0)) / cd)); S += gauss(b * 0.5 + 0.01, x - sh) * exp(-3.65 * cphi - 3.98) * (1.0 - f) * (1.0 - f) * Tp; }
  { let f = schlick(cd * 0.5); S += gauss(b * 2.0, x - 4.0 * sh) * exp(17.0 * cphi - 16.78) * (1.0 - f) * (1.0 - f) * f * pow(m.color, vec3f(0.8 / cd)); }
  let nf = normalize(V - T * sv); let wrap = (dot(nf, L) + 1.0) / 4.0; S *= 0.94; /* the fitted lobes integrate to 1.06 at worst for a white fibre (tests: misc) */ S += sqrt(m.color) * wrap / SPI * m.scatter * pow(m.color, vec3f(0.5)); return S; }
`;
const FIELDS = { strands: 'u32', points: 'u32', sub: 'u32', first: 'u32', minPx: 'f32', opacity: 'f32', round: 'f32', widthScale: 'f32' };

export class StrandRenderer {
  /**
   * @param {object} o
   * @param {number} o.points      control points per strand
   * @param {string} [o.code]      WGSL hooks (bindings in @group(1)): strandPoint(s,i)->vec4f and strandMaterial(s,u,p)->Fibre. A missing hook gets its default (strandBuffer(points), strandMaterialDefault)
   * @param {LightRig} o.rig       lighting
   * @param {number} [o.subdivide=1] Catmull-Rom subdivisions per segment (set 2-6 for close-ups)
   * @param {number} [o.shadowSubdivide=subdivide] same, for the opacity maps; 1 is usually enough and halves their cost
   */
  constructor(gpu, { width, height, points, code = '', rig, subdivide = 1, shadowSubdivide = subdivide }) {
    this.gpu = gpu; this.width = width; this.height = height; this.points = points; this.subdivide = subdivide; this.rig = rig; const hooks = '\n#include <hash>\n' + STRAND_STRUCT + (/fn\s+strandPoint\s*\(/.test(code) ? '' : strandBuffer(points)) + code + (/fn\s+strandMaterial\s*\(/.test(code) ? '' : strandMaterialDefault);
    this.U = gpu.uniforms('StrandU', FIELDS, { points, sub: subdivide, minPx: 1, opacity: 1, round: 1, widthScale: 1 });
    this.verts = ((points - 1) * subdivide + 1) * 2; this.shadowVerts = ((points - 1) * shadowSubdivide + 1) * 2;
    this.UC = gpu.uniforms('StrandU', FIELDS, { points, sub: shadowSubdivide, minPx: 1, opacity: 1, round: 1, widthScale: 1 });
    const curve = /* wgsl */`
struct Curve { p: vec4f, t: vec3f, u: f32 }
fn curveAt(s: u32, k: u32) -> Curve {
  let n = su.points; let i = min(k / su.sub, n - 2u); let f = (f32(k) - f32(i * su.sub)) / f32(su.sub); let p1 = strandPoint(s, i); let p2 = strandPoint(s, i + 1u);
  let p0 = strandPoint(s, max(i, 1u) - 1u); let p3 = strandPoint(s, min(i + 2u, n - 1u)); var m1 = 0.5 * (p2 - p0); var m2 = 0.5 * (p3 - p1); if (i == 0u) { m1 = 1.5 * (p2 - p1) - 0.5 * m2; } if (i == n - 2u) { m2 = 1.5 * (p2 - p1) - 0.5 * m1; }
  let f2 = f * f; let f3 = f2 * f; var c: Curve; c.p = (2.0 * f3 - 3.0 * f2 + 1.0) * p1 + (f3 - 2.0 * f2 + f) * m1 + (3.0 * f2 - 2.0 * f3) * p2 + (f3 - f2) * m2;
  c.t = ((6.0 * f2 - 6.0 * f) * (p1 - p2) + (3.0 * f2 - 4.0 * f + 1.0) * m1 + (3.0 * f2 - 2.0 * f) * m2).xyz; let L = length(c.t); c.t = select(vec3f(0.0, 1.0, 0.0), c.t / max(L, 1e-12), L > 1e-12); c.p.w = max(c.p.w, 0.0) * su.widthScale; c.u = (f32(i) + f) / f32(n - 1u); return c; }
fn sideOf(t: vec3f, v: vec3f, alt: vec3f) -> vec3f { let c = cross(t, v); let l = length(c); return select(alt, c / max(l, 1e-9), l > 1e-4); }
`;
    this.draw = gpu.raster({ label: 'strands', samples: 4, topology: 'triangle-strip', depth: true, targets: ['rgba16float'], code: /* wgsl */`
#include <view>
#include <hash>
${this.U.wgsl}
@group(0) @binding(0) var<uniform> view: View; @group(0) @binding(1) var<uniform> su: StrandU;
${rig.wgsl(0, 2)}
${hooks}${curve}
struct SV { @builtin(position) pos: vec4f, @location(0) p: vec3f, @location(1) t: vec3f, @location(2) c: vec4f, @location(3) @interpolate(flat) id: u32, @location(4) side: vec3f, @location(5) len: f32 }
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) inst: u32) -> SV {
  let s = inst + su.first; let c = curveAt(s, vi >> 1u); let e = select(-1.0, 1.0, (vi & 1u) == 1u); let w = max(dot(c.p.xyz - view.eye, view.fwd), 1e-4); let V = normalize(view.eye - c.p.xyz);
  let px = 2.0 * w * view.tanHalfFov / view.resolution.y; let hw = max(c.p.w, 0.5 * su.minPx * px); let side = sideOf(c.t, V, view.right);
  var o: SV; o.p = c.p.xyz; o.t = c.t; o.side = side; o.pos = view.viewProj * vec4f(c.p.xyz + side * e * hw, 1.0); o.c = vec4f(e, c.p.w, c.p.w / hw, c.u); o.id = s; o.len = c.p.w / px; if (c.p.w <= 0.0) { o.c.z = 0.0; } return o; }
${FIBRE_BSDF}struct SO { @location(0) c: vec4f, @builtin(frag_depth) z: f32, @builtin(sample_mask) mask: u32 }
@fragment fn fs(in: SV, @builtin(sample_mask) cov: u32) -> SO {
  var sd = pcg(in.id * 9781u + pcg(u32(in.pos.x) + pcg(u32(in.pos.y) + pcg(view.seed)))); let alpha = in.c.z * su.opacity; let k = u32(floor(alpha * 4.0 + rand(&sd))); if (k == 0u) { discard; }
  var mask = 15u; if (k < 4u) { let r = u32(rand(&sd) * 4.0) & 3u; let b = (1u << k) - 1u; mask = ((b << r) | (b >> (4u - r))) & 15u; } if ((mask & cov) == 0u) { discard; }
  let m = strandMaterial(in.id, in.c.w, in.p); let V = normalize(view.eye - in.p); let T0 = normalize(in.t); let B = normalize(in.side - T0 * dot(in.side, T0)); var F = cross(B, T0); if (dot(F, V) < 0.0) { F = -F; }
  let v = clamp(in.c.x, -0.995, 0.995); let q = sqrt(1.0 - v * v); var N = F * q + B * v; var T = T0; var groove = 1.0; let R = in.c.y; let ps = in.p + N * R;
  if (m.ply > 0.0) { // three plies wound round the yarn: tilts the tangent, bulges the normal, darkens the grooves; fades out when unresolved
    let fade = smoothstep(1.5, 5.0, in.len); let ph = asin(v) * 3.0 + in.c.w * m.ply; let sN = cos(ph); let across = cross(T0, N); let tw = 0.32; T = normalize(T0 * cos(tw) - across * sin(tw)); let bb = cross(N, T); let g = sin(ph);
    groove = mix(1.0, 0.45 + 0.55 * smoothstep(-1.0, -0.2, sN), fade); N = normalize(N - bb * g * 0.55 * fade); T = normalize(T - N * dot(T, N)); }
  let Bn = cross(N, T); let at = max(m.rough * m.rough, 0.01); let ab = max(0.55 * m.rough + 0.25, at); var c = m.emission;
  for (var l = 0u; l < rigU.count; l++) {
    let L = rigDirTo(l, ps); let E = rigColor(l, ps); let tau = rigTau(l, ps, R * 1.0, rand(&sd)); let vis = exp(-tau); let deep = exp(-0.22 * tau) * m.scatter; var f = vec3f(0.0); let nl = dot(N, L);
    if (m.yarn > 0.0) { let wrap = saturate((nl + 0.25) / 1.25) / 1.25; let spec = aniso(N, T, Bn, V, L, at, ab) * saturate(nl) * schlick(dot(normalize(V + L), V)) * m.sheen; let sT = saturate(-dot(V, L)); let thru = m.scatter * 0.35 * pow(sT, 6.0) * saturate(0.6 - nl);
      f += m.yarn * groove * ((m.color / SPI) * (wrap + thru) + mix(vec3f(1.0), m.color / max(max(m.color.r, max(m.color.g, m.color.b)), 1e-3), 0.45) * spec); }
    if (m.yarn < 1.0) { f += (1.0 - m.yarn) * hairBsdf(T0, V, L, m); }
    c += E * (f * vis + m.color * m.color / SPI * 0.32 * max(deep - vis * m.scatter, 0.0) * groove); // light that arrived by scattering through neighbouring fibres
  }
  var o: SO; let w = dot(in.p - view.eye, view.fwd) - R * q * su.round; o.z = clamp(view.proj[3][2] / w - view.proj[2][2], 0.0, 1.0); o.c = vec4f(c, 1.0); o.mask = mask & cov; return o; }` });
    this.castSrc = { topology: 'triangle-strip', code: /* wgsl */`${this.U.wgsl}
@group(0) @binding(3) var<uniform> su: StrandU;
${hooks}${curve}
struct CV { @builtin(position) pos: vec4f, @location(0) a: f32 }
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) inst: u32) -> CV { let c = curveAt(inst + su.first, vi >> 1u); let e = select(-1.0, 1.0, (vi & 1u) == 1u); let L = rigDirTo(rigI.l, c.p.xyz); let tx = rigProject(rigI.l, c.p.xyz).w; let hw = max(c.p.w, 0.5 * tx);
  var o: CV; o.pos = rigVertex(c.p.xyz + sideOf(c.t, L, rigU.right[rigI.l].xyz) * e * hw); o.a = clamp(c.p.w / hw * su.opacity, 0.0, 0.998); return o; }
@fragment fn fsTau(in: CV) -> RigOut { return rigStack(in.pos, -log(1.0 - in.a)); }` };
    this.color = gpu.texture({ size: [width, height], format: 'rgba16float', samples: 4 }); this.z4 = gpu.texture({ size: [width, height], format: 'depth32float', samples: 4 });
    this.comp = gpu.screen({ label: 'strand-resolve', targets: [{ format: 'rgba16float', blend: 'premultiplied' }], code: `@group(0) @binding(0) var c: texture_multisampled_2d<f32>; @fragment fn fs(in: FsIn) -> @location(0) vec4f { var s = vec4f(0.0); for (var i = 0; i < 4; i++) { s += textureLoad(c, vec2i(in.pos.xy), i); } return s * 0.25; }` });
    this.zout = gpu.raster({ label: 'strand-depth-out', targets: [], depth: { compare: 'less' }, code: FSV + `@group(0) @binding(0) var d: texture_depth_multisampled_2d; @fragment fn fs(@builtin(position) p: vec4f) -> @builtin(frag_depth) f32 { let q = vec2i(p.xy); return min(min(textureLoad(d, q, 0), textureLoad(d, q, 1)), min(textureLoad(d, q, 2), textureLoad(d, q, 3))); }` });
  }
  /** Set what to draw. Call before rig.update(). opts: { strands, first=0, binds, widthScale=1, opacity=1, minPx=1, round=1 } */
  set({ strands, first = 0, binds = this.binds, widthScale = 1, opacity = 1, minPx = 1, round = 1 }) { this.strands = strands; this.binds = binds; const v = { strands, first, widthScale, opacity, minPx, round }; this.U.set(v); this.UC.set(v); return this; }
  castDepth(pass, rig, B) { this.cast ||= rig.casterPipelines(this.castSrc, 'strand'); this.cast.depth.draw(pass, { ...B, su: this.UC, ...this.binds }, this.shadowVerts, this.strands); }
  castTau(pass, rig, B) { this.cast.tau.draw(pass, { ...B, su: this.UC, ...this.binds }, this.shadowVerts, this.strands); }
  /** Composite the strands over `target`. depth (optional depth32float Tex): tested against and updated; pass `depthLoad: false` to ignore its old content. */
  render({ target, view, depth, depthLoad = true }) {
    const g = this.gpu, test = depth && depthLoad;
    const p = g.enc.beginRenderPass({ colorAttachments: [{ view: this.color.view(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }], depthStencilAttachment: { view: this.z4.view(), depthLoadOp: 'clear', depthClearValue: 1, depthStoreOp: 'store' } });
    if (test) { this.fill ||= g.raster({ label: 'strand-depth-in', samples: 4, targets: ['rgba16float'], depth: { compare: 'always' }, code: FSV + `@group(0) @binding(0) var d: texture_depth_2d; struct O { @location(0) c: vec4f, @builtin(frag_depth) z: f32 } @fragment fn fs(@builtin(position) p: vec4f) -> O { return O(vec4f(0.0), textureLoad(d, vec2i(p.xy), 0)); }` }); this.fill.draw(p, { d: depth }, 3); }
    this.draw.draw(p, { view, su: this.U, ...this.rig.binds, ...this.binds }, this.verts, this.strands); p.end();
    this.comp.full({ c: this.color }, target, { load: true });
    if (depth) { const q = g.pass([], { depth, depthLoad: test }); this.zout.draw(q, { d: this.z4 }, 3); q.end(); }
  }
  destroy() { this.color.destroy(); this.z4.destroy(); this.U.destroy(); this.UC.destroy(); }
}
const FSV = /* wgsl */`@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(f32((i << 1u) & 2u) * 2.0 - 1.0, 1.0 - f32(i & 2u) * 2.0, 0.0, 1.0); }
`;
