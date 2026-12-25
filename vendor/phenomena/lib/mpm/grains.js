/**
 * lib/mpm/grains.js — crisp, lit, opaque grains for millions of particles.
 *
 * Each visible particle spawns `perParticle` grains; each grain is a ray-cast convex polyhedron (random cutting planes inside a sphere) with its own
 * shape, size, orientation and mineral colour, drawn as ONE triangle. Shading is deferred: a jittered sun shadow map plus a set of sky shadow maps from
 * different directions every sub-frame. Averaged over the sub-frames this converges to true soft shadows and sky occlusion, down to the gaps between grains.
 */
import { M, V } from '../../core/math.js';
import { mpmCommonWGSL } from './solver.js';

const GU = { sunVP: 'mat4x4f', skyVP: 'mat4x4f[8]', skyDir: 'vec4f[8]', sunDir: 'vec4f', sunColor: 'vec4f', lightVP: 'mat4x4f', lightRight: 'vec4f', lightUp: 'vec4f', lightDir: 'vec4f', bounce: 'vec4f', radius: 'f32', spread: 'f32', per: 'u32', sizeVar: 'f32', lead: 'f32', angular: 'f32', skyCount: 'u32', translucency: 'f32', texSun: 'f32', texSky: 'f32', cullDepth: 'f32', minPx: 'f32', bias: 'f32', time: 'f32', roundness: 'f32', matMask: 'u32', fogStart: 'f32', fogEnd: 'f32' };
export const defaultGrainWGSL = /* wgsl */`
fn grainMaterial(color: vec3f, T: f32, h: vec4f, material: u32) -> GrainMat { return GrainMat(color * (0.7 + 0.6 * h.x), 0.55, 0.0); }`;
/** Desert/beach sand: mostly honey and grey quartz, some milky, rust and dark grains. Multiplies the particle colour. */
export const quartzSandWGSL = /* wgsl */`
fn grainMaterial(color: vec3f, T: f32, h: vec4f, material: u32) -> GrainMat {
  var c = mix(vec3f(0.60, 0.40, 0.22), vec3f(0.80, 0.63, 0.42), h.x); var r = 0.5;
  if (h.y > 0.80) { c = vec3f(0.84, 0.78, 0.68); r = 0.28; } if (h.y > 0.93) { c = vec3f(0.44, 0.19, 0.09); r = 0.5; } if (h.y > 0.968) { c = vec3f(0.06, 0.052, 0.048); r = 0.3; }
  return GrainMat(c * color * (0.75 + 0.5 * h.z), r, 0.0);
}`;
export const snowGrainWGSL = /* wgsl */`
fn grainMaterial(color: vec3f, T: f32, h: vec4f, material: u32) -> GrainMat { return GrainMat(color * (0.94 + 0.06 * h.x), select(0.6, 0.12, h.y > 0.9), 0.0); }`;
export const defaultSkyWGSL = /* wgsl */`
fn skyRadiance(d: vec3f) -> vec3f { return mix(vec3f(0.30, 0.34, 0.40), vec3f(0.12, 0.2, 0.36), smoothstep(-0.05, 0.7, d.y)); }`;

const head = (U) => /* wgsl */`${mpmCommonWGSL}
#include <view>
#include <pbr>
#include <sdf>
#include <noise>
#include <color>
${U.wgsl}
struct GrainMat { albedo: vec3f, rough: f32, emission: f32 }
struct PropMat { albedo: vec3f, rough: f32, emission: f32 }
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<uniform> g: GrainU;
`;
const GEOM = (shade, light) => /* wgsl */`
@group(0) @binding(2) var<storage, read> pos: array<vec4f>; @group(0) @binding(3) var<storage, read> vel: array<vec4f>; @group(0) @binding(4) var<storage, read> attr: array<vec2u>; @group(0) @binding(5) var<storage, read> list: array<u32>;
${shade}
struct GOut { @builtin(position) pos: vec4f, @location(0) @interpolate(linear) q: vec2f, @location(1) @interpolate(flat) c: vec4f, @location(2) @interpolate(flat) seed: u32, @location(3) @interpolate(flat) px: f32${light ? '' : ', @location(4) @interpolate(flat) mat: vec4f, @location(5) @interpolate(flat) em: f32'} }
const TRI = array<vec2f, 3>(vec2f(-1.7320508, -1.0), vec2f(1.7320508, -1.0), vec2f(0.0, 2.0));
@vertex fn vs(@builtin(vertex_index) vi: u32) -> GOut {
  let gi = vi / 3u; let p = list[gi / g.per]; let k = gi % g.per; let at = attr[p]; let s = pcg((at.y >> 8u) * 31u + k * 7919u + 17u); let h = hash33(vec3i(bitcast<i32>(s), 3, 5)); let h2 = hash33(vec3i(bitcast<i32>(s), 11, 7));
  var c = pos[p].xyz + vel[p].xyz * g.lead; if (g.per > 1u) { c += sphereDir(h.xy) * pow(h.z, 0.45) * g.spread; } var o: GOut;
  let r = g.radius * (1.0 + g.sizeVar * (h2.x * h2.x * 2.0 - 0.8)); o.seed = s; o.q = TRI[vi % 3u];
  ${light ? `o.c = vec4f(c, r); o.px = 0.0; o.pos = g.lightVP * vec4f(c + (g.lightRight.xyz * o.q.x + g.lightUp.xyz * o.q.y) * r, 1.0);` : `
  let w = dot(c - view.eye, view.fwd); o.px = r / max(w, 1e-4) / view.tanHalfFov * 0.5 * view.resolution.y; let rr = r * max(1.0, g.minPx / o.px); o.c = vec4f(c, rr);
  // screen-aligned triangle pushed to the near side of the sphere, enlarged so the perspective silhouette stays covered
  let D = c - view.eye; let L = length(D); let d = D / L; let rt = normalize(cross(d, view.up)); let up = cross(rt, d); let R = rr * L / sqrt(max(L * L - rr * rr, 1e-8));
  o.pos = view.viewProj * vec4f(c + (rt * o.q.x + up * o.q.y) * R, 1.0); if (w < view.near + r) { o.pos = vec4f(2.0, 2.0, 2.0, 1.0); }
  let m = grainMaterial(unpackColor(at.x), vel[p].w, vec4f(hash33(vec3i(bitcast<i32>(s), 23, 1)), h2.y), at.y & 255u); o.mat = vec4f(m.albedo, m.rough); o.em = m.emission;`}
  if (((g.matMask >> (at.y & 31u)) & 1u) == 0u) { o.pos = vec4f(2.0, 2.0, 2.0, 1.0); }
  return o;
}
struct Hit { t: f32, n: vec3f }
// Convex polyhedron = unit sphere cut by random planes. ro/rd relative to the grain, in units of its radius.
fn castGrain(ro: vec3f, rd: vec3f, seed: u32) -> Hit {
  let b = dot(ro, rd); let q = ro - b * rd; let dd = 1.0 - dot(q, q); if (dd <= 0.0) { return Hit(-1.0, vec3f(0.0)); } let sq = sqrt(dd);
  var t0 = -b - sq; var t1 = -b + sq; var n = ro + rd * t0; let h = hash33(vec3i(bitcast<i32>(seed), 41, 2)); let ax = sphereDir(h.xy); let an = h.z * TAU; let ca = cos(an); let sa = sin(an);
  for (var i = 0; i < 11; i++) { let v = fib(f32(i), 11.0); let m = v * ca + cross(ax, v) * sa + ax * dot(ax, v) * (1.0 - ca); let hd = hash11(seed + u32(i) * 101u); let dst = mix(0.55 + 0.4 * hd, 1.0, g.roundness);
    let dn = dot(rd, m); let t = (dst - dot(ro, m)) / dn; if (dn < 0.0) { if (t > t0) { t0 = t; n = m; } } else { t1 = min(t1, t); } }
  if (t0 > t1) { return Hit(-1.0, vec3f(0.0)); } return Hit(t0, n);
}`;

export class GrainRenderer {
  /**
   * @param {object} o { width, height, sunSize, skySize, skyPerPass, grainWGSL, skyWGSL, props }
   *  props: { wgsl: 'fn propSDF(p: vec3f) -> f32  fn propMaterial(p: vec3f, n: vec3f) -> PropMat', uniforms? (bound as `prop`), maxDist, steps }  ray-marched solid scenery sharing depth and shadows
   */
  constructor(gpu, { width, height, sunSize = 4096, skySize = 2048, skyPerPass = 3, grainWGSL = defaultGrainWGSL, skyWGSL = defaultSkyWGSL, props = null, capacity }) {
    this.gpu = gpu; this.sky = Math.min(8, skyPerPass); this.sunSize = sunSize; this.skySize = skySize; const U = (this.u = gpu.uniforms('GrainU', GU)); this.props = props;
    const T = (format, size = [width, height]) => gpu.texture({ size, format }); this.albedo = T('rgba8unorm'); this.normal = T('rgba16float'); this.depth = T('depth32float');
    this.sunMap = T('depth32float', [sunSize, sunSize]); this.skyMap = gpu.texture({ size: [skySize, skySize, this.sky], array: true, format: 'depth32float' });
    this.capacity = capacity; this.list = gpu.buffer(capacity * 4); this.args = gpu.buffer(new Uint32Array([0, 1, 0, 0]));
    const H = head(U);
    // Interior particles are never visible: keep those with a gap somewhere within `cullDepth` cells
    this.cull = gpu.kernel({ label: 'grainCull', code: mpmCommonWGSL + U.wgsl + /* wgsl */`
      @group(0) @binding(0) var<uniform> mpm: Mpm; @group(0) @binding(1) var<storage, read> pos: array<vec4f>; @group(0) @binding(2) var<storage, read> gridV: array<vec4f>; @group(0) @binding(3) var<storage, read_write> list: array<u32>; @group(0) @binding(4) var<storage, read_write> args: array<atomic<u32>>; @group(0) @binding(5) var<uniform> g: GrainU;
      @compute @workgroup_size(128) fn main(@builtin(global_invocation_id) id: vec3u) { let p = id.x; if (p >= mpm.count) { return; } let c = vec3i(round((pos[p].xyz - mpm.origin) / mpm.dx)); var keep = g.cullDepth <= 0.0; let R = i32(ceil(g.cullDepth)); let floorC = i32(round((mpm.lo.y - mpm.origin.y) / mpm.dx)) + 1;
        if (!keep) { for (var k = 0; k < 14; k++) { var o = vec3i(0); if (k < 6) { o[k / 2] = R * ((k & 1) * 2 - 1); } else { let r = max(1, i32(round(f32(R) * 0.6))); o = vec3i((k & 1) * 2 - 1, ((k - 6) & 2) - 1, (((k - 6) >> 1u) & 2) - 1) * r; }
          var q = c + o; if (q.y < floorC) { continue; } q = clamp(q, vec3i(0), vec3i(mpm.res) - 1); if (gridV[mpmNode(vec3u(q), mpm.res)].w < 0.35 * mpm.ppc) { keep = true; break; } } }
        if (keep) { list[atomicAdd(&args[0], 1u)] = p; } }` });
    this.finish = gpu.kernel({ label: 'grainArgs', code: U.wgsl + `@group(0) @binding(0) var<storage, read_write> args: array<u32>; @group(0) @binding(1) var<uniform> g: GrainU; @compute @workgroup_size(1) fn main() { args[0] = args[0] * 3u * g.per; args[1] = 1u; }` });
    this.gbuf = gpu.raster({ label: 'grainGBuffer', targets: ['rgba8unorm', 'rgba16float'], depth: { format: 'depth32float' }, code: H + GEOM(grainWGSL, false) + /* wgsl */`
      struct FOut { @location(0) a: vec4f, @location(1) n: vec4f, @builtin(frag_depth) d: f32 }
      @fragment fn fs(i: GOut) -> FOut { let uv = i.pos.xy / view.resolution; let ndc = (uv * 2.0 - 1.0) * vec2f(1.0, -1.0) + view.jitter;
        let rp = view.invViewProj * vec4f((uv * 2.0 - 1.0) * vec2f(1.0, -1.0), 1.0, 1.0); let rd = normalize(rp.xyz / rp.w - view.eye); let ro = (view.eye - i.c.xyz) / i.c.w;
        var n: vec3f; var t: f32; if (i.px < 1.1) { let b = dot(ro, rd); let q = ro - b * rd; let dd = 1.0 - dot(q, q); if (dd <= 0.0) { discard; } t = -b - sqrt(dd); n = normalize(ro + rd * t + (hash33(vec3i(bitcast<i32>(i.seed), 5, 9)) - 0.5) * 1.1); } else { let h = castGrain(ro, rd, i.seed); if (h.t < 0.0) { discard; } t = h.t; n = h.n; }
        if (i.px > 5.0) { let sp = (ro + rd * t) * 5.0 + f32(i.seed & 1023u); n = normalize(n + 0.16 * gnoised(sp).xyz + 0.1 * gnoised(sp * 3.1).xyz); }
        let w = view.eye + rd * t * i.c.w; let clip = view.viewProj * vec4f(w, 1.0); var o: FOut; o.a = vec4f(sqrt(clamp(i.mat.rgb, vec3f(0.0), vec3f(1.0))), i.mat.a); o.n = vec4f(normalize(n), i.em); o.d = clip.z / clip.w; return o; }` });
    this.shadow = gpu.raster({ label: 'grainShadow', targets: [], depth: { format: 'depth32float' }, code: H + GEOM('', true) + /* wgsl */`
      @fragment fn fs(i: GOut) -> @builtin(frag_depth) f32 { let d2 = dot(i.q, i.q); if (d2 > 0.92) { discard; } return clamp(i.pos.z - sqrt(1.0 - d2) * i.c.w * g.lightDir.w * 0.8, 0.0, 1.0); }` });
    if (props) {
      const pd = (props.uniforms ? props.uniforms.wgsl + `@group(1) @binding(0) var<uniform> prop: ${props.uniforms.name};` : '') + props.wgsl + /* wgsl */`
        fn propNormal(p: vec3f, h: f32) -> vec3f { let k = vec2f(1.0, -1.0); return normalize(k.xyy * propSDF(p + k.xyy * h) + k.yyx * propSDF(p + k.yyx * h) + k.yxy * propSDF(p + k.yxy * h) + k.xxx * propSDF(p + k.xxx * h)); }
        ${/fn\s+propShadowSDF\s*\(/.test(props.wgsl) ? '' : 'fn propShadowSDF(p: vec3f) -> f32 { return propSDF(p); }'}
        fn marchShadow(ro: vec3f, rd: vec3f, tm: f32) -> f32 { var t = 0.0; for (var i = 0; i < 72; i++) { let d = propShadowSDF(ro + rd * t); if (d < 0.0004) { return t; } t += d; if (t > tm) { break; } } return -1.0; }
        fn march(ro: vec3f, rd: vec3f, tm: f32, eps: f32) -> f32 { var t = 0.0; for (var i = 0; i < ${props.steps || 160}; i++) { let d = propSDF(ro + rd * t); if (d < eps * (1.0 + t)) { return t; } t += d; if (t > tm) { return -1.0; } } return select(-1.0, t, propSDF(ro + rd * t) < 0.02 * t); }`;
      this.pg = gpu.screen({ label: 'propGBuffer', targets: ['rgba8unorm', 'rgba16float'], depth: { format: 'depth32float' }, code: H + pd + /* wgsl */`
        struct FOut { @location(0) a: vec4f, @location(1) n: vec4f, @builtin(frag_depth) d: f32 }
        @fragment fn fs(in: FsIn) -> FOut { let rp = view.invViewProj * vec4f((in.uv * 2.0 - 1.0) * vec2f(1.0, -1.0), 1.0, 1.0); let rd = normalize(rp.xyz / rp.w - view.eye); let t = march(view.eye, rd, ${(props.maxDist || 60).toFixed(1)}, 0.00012); if (t < 0.0) { discard; }
          let p = view.eye + rd * t; let n = propNormal(p, max(0.0002, t * 0.0002)); let m = propMaterial(p, n); let clip = view.viewProj * vec4f(p, 1.0); var o: FOut; o.a = vec4f(sqrt(clamp(m.albedo, vec3f(0.0), vec3f(1.0))), m.rough); o.n = vec4f(n, m.emission); o.d = clip.z / clip.w; return o; }` });
      this.ps = gpu.screen({ label: 'propShadow', targets: [], depth: { format: 'depth32float' }, code: H + pd + /* wgsl */`
        @fragment fn fs(in: FsIn) -> @builtin(frag_depth) f32 { let q = (in.uv * 2.0 - 1.0) * vec2f(1.0, -1.0) * g.lightRight.w; let ro = g.lightUp.w * -g.lightDir.xyz + vec3f(g.bounce.w, g.sunDir.w, g.sunColor.w) + g.lightRight.xyz * q.x + g.lightUp.xyz * q.y; let t = marchShadow(ro, g.lightDir.xyz, 2.0 * g.lightUp.w); if (t < 0.0) { discard; } return clamp(t / (2.0 * g.lightUp.w), 0.0, 1.0); }` });
    }
    this.lit = gpu.screen({ label: 'grainResolve', code: H + /* wgsl */`
      @group(0) @binding(2) var tA: texture_2d<f32>; @group(0) @binding(3) var tN: texture_2d<f32>; @group(0) @binding(4) var tD: texture_depth_2d; @group(0) @binding(5) var sunMap: texture_depth_2d; @group(0) @binding(6) var skyMap: texture_depth_2d_array; @group(0) @binding(7) var cmp: sampler_comparison;
      ${skyWGSL}
      fn proj(vp: mat4x4f, p: vec3f) -> vec3f { let c = vp * vec4f(p, 1.0); return vec3f(c.xy * vec2f(0.5, -0.5) + 0.5, c.z); }
      @fragment fn fs(in: FsIn) -> @location(0) vec4f { let px = vec2i(in.pos.xy); let z = textureLoad(tD, px, 0); let far = view.invViewProj * vec4f((in.uv * 2.0 - 1.0) * vec2f(1.0, -1.0), 1.0, 1.0); let rd = normalize(far.xyz / far.w - view.eye);
        if (z >= 1.0) { return vec4f(skyRadiance(rd), 1.0); }
        let a4 = textureLoad(tA, px, 0); let nn = textureLoad(tN, px, 0); let n = nn.xyz; let alb = a4.rgb * a4.rgb; let rough = a4.a; let p = worldFromDepth(view, in.uv, z); let v = -rd; let nv = max(dot(n, v), 0.02);
        if (nn.w > 0.0) { return vec4f(alb * nn.w, 1.0); }
        let q = p + n * g.bias; var c = vec3f(0.0);
        // sun: 5-tap comparison + grain translucency (light wrapping through quartz)
        let l = g.sunDir.xyz; let s = proj(g.sunVP, q); var vis = 0.0; if (all(s.xy > vec2f(0.0)) && all(s.xy < vec2f(1.0))) { let e = 0.75 / g.texSun; for (var i = 0; i < 4; i++) { let o = vec2f(f32(i & 1) - 0.5, f32(i >> 1u) - 0.5) * 2.0 * e; vis += 0.25 * textureSampleCompareLevel(sunMap, cmp, s.xy + o, s.z); } } else { vis = 1.0; }
        c += brdf(n, v, l, alb, 0.0, rough) * g.sunColor.rgb * vis; c += alb * alb / PI * g.sunColor.rgb * vis * g.translucency * clamp(0.5 - 0.5 * dot(n, l), 0.0, 1.0);
        // sky: one shadow map per direction, uniform over the upper hemisphere
        var open = 0.0; for (var i = 0u; i < g.skyCount; i++) { let d = g.skyDir[i].xyz; let k = proj(g.skyVP[i], q); var o = 1.0; if (all(k.xy > vec2f(0.0)) && all(k.xy < vec2f(1.0))) { o = textureSampleCompareLevel(skyMap, cmp, k.xy, i, k.z); }
          let L = skyRadiance(d) * o * g.skyDir[i].w; c += (alb / PI * max(dot(n, d), 0.0) + alb * alb / PI * 0.35 * g.translucency) * L; open += o / f32(g.skyCount); }
        c += alb * g.bounce.rgb * (0.6 - 0.4 * n.y);
        // sky reflection: split-sum lobe lookup, dimmed by the measured openness
        let r = reflect(rd, n); let rl = normalize(mix(r, n, rough * rough)); c += skyRadiance(rl) * g.skyDir[0].w * f32(g.skyCount) / TAU * envBRDF(vec3f(0.04), rough, nv) * open * smoothstep(-0.25, 0.1, r.y);
        let dist = distance(p, view.eye); if (g.fogEnd > 0.0) { c = mix(c, skyRadiance(normalize(vec3f(rd.x, max(rd.y, 0.0), rd.z))), smoothstep(g.fogStart, g.fogEnd, dist)); } return vec4f(c, 1.0); }` });
    this.depthOf = null;
  }
  _light(dir, center, R) { const f = V.mul(dir, -1), a = Math.abs(f[1]) > 0.95 ? [1, 0, 0] : [0, 1, 0], r = V.norm(V.cross(f, a)), u = V.cross(r, f), eye = V.mad(center, dir, 2 * R); return { vp: M.mul(M.ortho(-R, R, -R, R, 0, 4 * R), M.basis(eye, r, u, f)), r, u, f }; }
  /**
   * Render sim to `target` (linear HDR). Returns nothing; `this.depth` holds scene depth for later passes.
   * o: { view, sim, sub, subCount, center, extent, sunDir, sunColor, sunAngle, skyIntensity, bounce, grainSize, perParticle, spread, sizeVariation, translucency, cullDepth, roundness, minPixels, materials, bias, fog: [start, end] }
   */
  render(target, { view, sim, sub = 0, subCount = 1, center, extent, sunDir = [0.5, 0.7, 0.3], sunColor = [6, 5.4, 4.6], sunAngle = 0.6, skyIntensity = 1, bounce = [0.03, 0.025, 0.02], grainSize, perParticle = 1, spread, sizeVariation = 0.5, translucency = 0.6, cullDepth = 3, roundness = 0.15, minPixels = 0.55, materials, bias, fog = null }) {
    const g = this.gpu, S = this.sky, r = (grainSize ?? sim.spacing * 0.62 / Math.cbrt(perParticle)) * 1, sd = V.norm(sunDir); const lights = [];
    { const k = (sub + 0.5) / subCount, a = sub * 2.39996323, q = Math.tan(sunAngle * Math.PI / 180) * Math.sqrt(k) * (subCount > 1 ? 1 : 0), t = Math.abs(sd[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0], x = V.norm(V.cross(sd, t)), y = V.cross(x, sd); lights.push(V.norm(V.add(sd, V.add(V.mul(x, q * Math.cos(a)), V.mul(y, q * Math.sin(a)))))); }
    // stratified over the whole sub-frame set; stride keeps each sub-frame well spread too
    const N = S * subCount; for (let i = 0; i < S; i++) { const j = i * subCount + ((sub * 7 + i * 3) % subCount), z = 0.04 + 0.96 * (j + 0.5) / N, a = (j * 0.61803398875 + 0.13) * 2 * Math.PI, q = Math.sqrt(1 - z * z); lights.push([q * Math.cos(a), z, q * Math.sin(a)]); }
    const L = lights.map((d) => this._light(d, center, extent)), pad = (a, w = 0) => [...a, w];
    const base = { sunVP: L[0].vp, skyVP: L.slice(1).concat(Array(8 - S).fill(L[0])).flatMap((l) => Array.from(l.vp)), skyDir: Array.from({ length: 8 }, (_, i) => pad(lights[1 + Math.min(i, S - 1)], skyIntensity * 2 * Math.PI / S)), sunDir: pad(lights[0], center[1]), sunColor: pad(sunColor, center[2]), bounce: pad(bounce, center[0]), radius: r, spread: spread ?? sim.spacing * 1.05, per: perParticle, sizeVar: sizeVariation, lead: sim.lead, skyCount: S, translucency, texSun: this.sunSize, texSky: this.skySize, cullDepth, fogStart: fog?.[0] ?? 0, fogEnd: fog?.[1] ?? 0, minPx: minPixels, bias: bias ?? r * 0.7, roundness, matMask: materials ? materials.reduce((a, m) => a | (1 << sim.materialIndex(m)), 0) >>> 0 : 0xffffffff };
    this.u.set(base); g.clear(this.args); this.cull.over({ mpm: sim.uniforms, pos: sim.pos, gridV: sim.grid, list: this.list, args: this.args, g: this.u }, sim.count); this.finish.run({ args: this.args, g: this.u });
    const geo = { view, g: this.u, pos: sim.pos, vel: sim.vel, attr: sim.attr, list: this.list };
    L.forEach((l, i) => { this.u.set({ lightVP: l.vp, lightRight: pad(l.r, extent), lightUp: pad(l.u, 2 * extent), lightDir: pad(l.f, 1 / (4 * extent)) }); const p = g.pass([], { depth: i ? this.skyMap.view({ layer: i - 1 }) : this.sunMap }); this.shadow.drawIndirect(p, geo, this.args); if (this.ps) this.ps.draw(p, { view, g: this.u, prop: this.props.uniforms }, 3); p.end(); });
    const p = g.pass([this.albedo, this.normal], { clear: [0, 0, 0, 0], depth: this.depth }); if (this.pg) this.pg.draw(p, { view, g: this.u, prop: this.props.uniforms }, 3); this.gbuf.drawIndirect(p, geo, this.args); p.end();
    this.lit.full({ view, g: this.u, tA: this.albedo, tN: this.normal, tD: this.depth, sunMap: this.sunMap, skyMap: this.skyMap, cmp: g.samplers.shadow }, target);
  }
  destroy() { for (const t of [this.albedo, this.normal, this.depth, this.sunMap, this.skyMap, this.list, this.args]) t.destroy(); this.u.destroy(); }
}
