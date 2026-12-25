import { liquidCommon, surfaceWGSL, Batch } from '../../lib/liquid/index.js';
import { V } from '../../core/math.js';
import { SPRAY_LAYOUT } from './spray.js';

/**
 * Renders fast aerated water inside a WGSL scene: multi-interface refraction, light volume (sun through water, foam and architecture),
 * sun shafts through drifting mist, and order-independent spray whose points are re-scattered every sub-frame, so millions of particles resolve into fine foam.
 * `scene` must define: floodScene(o, d, tmax, lod) -> FloodHit {t, color}, floodSky(d), floodSun(p) -> 0..1, floodAmbient(p) -> rgb. Also floodGloss(o, d, t) -> vec4f(mirror normal, weight); return vec4f(0.0) for none.
 */
export const FLOOD_LOOK = {
  sunDir: [-0.62, 0.46, -0.52], sunColor: [30, 23, 15], sky: [2.2, 2.3, 2.5], absorption: [0.42, 0.10, 0.095], scattering: [0.05, 0.085, 0.075], ior: 1.333, roughness: 0.05,
  foam: 1, foamAlbedo: [0.95, 0.965, 0.97], haze: 0.012, mist: 1, cloud: 0.05, anisotropy: 0.62,
  pointSize: 1.4, pointAlpha: 0.5, cluster: 0.12, drops: 1, detail: 0.16, detailScale: 1, foamArea: 3.1e-4, forward: 0.72, occlusion: 0.16, froth: 2.2, // occlusion: how strongly foam shades itself from the sky; froth: largest radius (pixels at 1080p) of foam that rides on water
  glow: [0, 1000, 0], // centre of the brightest part of the surroundings (default: overhead sky): spray in front of it lights up
};
export class FloodRenderer {
  constructor(gpu, { liquid, surface, spray, scene, bindings = {}, lightScale = 0.6, bounces = 6, airSteps = 14, dropCapacity = 1 << 19 }) {
    Object.assign(this, { gpu, liquid, surface, spray, bindings, dropCap: dropCapacity }); this.params = { ...FLOOD_LOOK };
    this.ld = liquid.dims.map((d) => Math.ceil(d * lightScale)); const [lx, ly, lz] = this.ld;
    this.R = gpu.uniforms('Rn', { sunDir: 'vec3f', ior: 'f32', sunColor: 'vec3f', g: 'f32', sky: 'vec3f', rough: 'f32', absorb: 'vec3f', foam: 'f32', scatter: 'vec3f', haze: 'f32', albedo: 'vec3f', mist: 'f32', ldims: 'vec3u', lvox: 'f32', cloud: 'f32', size: 'f32', alpha: 'f32', cluster: 'f32', lead: 'f32', streak: 'f32', sub: 'u32', drops: 'f32', detail: 'f32', glow: 'vec3f', dscale: 'f32', farea: 'f32', fwd: 'f32', r0: 'f32', occ: 'f32', froth: 'f32' });
    const T3 = (l) => gpu.texture({ label: 'flood:' + l, size: this.ld, dim: '3d', format: 'rgba16float' }); this.foamT = T3('foam'); this.lightT = T3('light'); this.ambT = T3('amb'); this.foamA = gpu.buffer(lx * ly * lz * 4);
    this.dropP = gpu.buffer(dropCapacity * 16); this.dropV = gpu.buffer(dropCapacity * 16); this.dropN = gpu.buffer(16); this.dropArgs = gpu.buffer(32);
    const head = /* wgsl */`#include <view>
#include <pbr>
#include <phase>
#include <noise>
#include <intersect>
${liquidCommon(liquid.U, liquid.solidWGSL)}
${surfaceWGSL(surface.U, 1)}
${surface.clipWGSL}
${this.R.wgsl}
${SPRAY_LAYOUT}
@group(0) @binding(5) var<uniform> rn: Rn;
@group(0) @binding(6) var fLight: texture_3d<f32>;   // x water path to the sun, y foam optical depth to the sun, z foam extinction, w skylight attenuation
@group(0) @binding(7) var fAmb: texture_3d<f32>;     // x wetness, yzw water velocity
@group(0) @binding(8) var<uniform> view: View;
@group(0) @binding(9) var fMist: texture_3d<f32>;
struct FloodHit { t: f32, color: vec3f }
fn volUV(p: vec3f) -> vec3f { return (p - lqU.origin) / (rn.lvox * vec3f(rn.ldims)); }
fn inVol(p: vec3f) -> bool { return all(p > lqU.lo) && all(p < lqU.hi); }
fn lightAt(p: vec3f) -> vec4f { let u = volUV(p); return textureSampleLevel(fLight, lqSmp, u, 0.0) * select(0.0, 1.0, all(u.xz > vec2f(0.0)) && all(u < vec3f(1.0))); }
fn mistAt(p: vec3f) -> f32 { let u = (p - lqU.origin) / (2.0 * L.h * vec3f(textureDimensions(fMist))); if (any(u < vec3f(0.0)) || any(u > vec3f(1.0))) { return 0.0; } let e = smoothstep(vec3f(0.0), vec3f(0.06), u) * smoothstep(vec3f(1.0), vec3f(0.92), u); return textureSampleLevel(fMist, lqSmp, u, 0.0).w * e.x * e.y * e.z; }
fn waterTrans(l: vec4f) -> vec3f { return exp(-(rn.absorb + rn.scatter * 0.5) * l.x) * (0.55 * exp(-l.y * 0.45) + 0.45 * exp(-l.y * 0.06)); }
fn wetness(p: vec3f, n: vec3f) -> f32 { let q = p + n * L.h * 0.8; if (!inVol(q)) { return 0.0; } return textureSampleLevel(fAmb, lqSmp, volUV(q), 0.0).x; }
${scene}`;
    const light = /* wgsl */`${head}
@group(0) @binding(10) var foamR: texture_3d<f32>;
@group(0) @binding(11) var dst: texture_storage_3d<rgba16float, write>;
@group(0) @binding(12) var<storage, read_write> fa: array<atomic<u32>>;
@group(0) @binding(13) var<storage, read> wP: array<vec4f>;
@group(0) @binding(14) var<storage, read> wV: array<SprayV>;
@group(0) @binding(15) var<storage, read> wN: array<u32>;
@group(0) @binding(16) var<storage, read> wetB: array<f32>;
@group(0) @binding(17) var<storage, read> pos: array<PosId>;
@group(0) @binding(18) var<storage, read> aux: array<vec4f>;
@group(0) @binding(19) var<uniform> LN: vec4u;
@group(0) @binding(20) var<storage, read_write> dP: array<vec4f>;
@group(0) @binding(21) var<storage, read_write> dV: array<SprayV>;
@group(0) @binding(22) var<storage, read_write> dn: array<atomic<u32>>;
@group(0) @binding(23) var<storage, read_write> da: array<u32>;
@group(0) @binding(24) var<storage, read> vel: array<VelC>;
@group(0) @binding(25) var<storage, read> Vg: array<vec4f>;
const FA = 256.0;
fn li(c: vec3u) -> u32 { return c.x + rn.ldims.x * (c.y + rn.ldims.y * c.z); }
@compute @workgroup_size(256) fn foamSplat(@builtin(global_invocation_id) g: vec3u) { let i = g.x; if (i >= wN[0]) { return; } let P = wP[i]; let x = P.xyz - wV[i].v * L.dt * (1.0 - rn.lead); let q = (x - lqU.origin) / rn.lvox - 0.5; let b = floor(q); let f = q - b; if (any(b < vec3f(0.0)) || any(b + 1.0 >= vec3f(rn.ldims))) { return; }
  let r = unpack2x16float(wV[i].u & 0xffffu).x / 64.0; let k = r / rn.r0; let a = smoothstep(0.0, 0.25, P.w) * (0.5 + 0.5 * k * k); for (var j = 0u; j < 8u; j++) { let o = vec3u(j & 1u, (j >> 1u) & 1u, j >> 2u); let w = select(1.0 - f, f, o == vec3u(1u)); atomicAdd(&fa[li(vec3u(b) + o)], u32(w.x * w.y * w.z * a * FA)); } }
fn fx(c: vec3i) -> f32 { return f32(atomicLoad(&fa[li(vec3u(clamp(c, vec3i(0), vec3i(rn.ldims) - 1)))])); }
// extinction (1/m) = particles per cell x foam strength / voxel size, lightly filtered so voxels never show
@compute @workgroup_size(4, 4, 4) fn foamLoad(@builtin(global_invocation_id) c: vec3u) { if (any(c >= rn.ldims)) { return; } let i = vec3i(c); var s = 2.0 * fx(i); s += fx(i + vec3i(1, 0, 0)) + fx(i - vec3i(1, 0, 0)) + fx(i + vec3i(0, 1, 0)) + fx(i - vec3i(0, 1, 0)) + fx(i + vec3i(0, 0, 1)) + fx(i - vec3i(0, 0, 1)); textureStore(dst, c, vec4f(min(s / 8.0 / FA * rn.foam * rn.farea / (rn.lvox * rn.lvox * rn.lvox), 200.0), 0.0, 0.0, 0.0)); }
fn foamAt(p: vec3f) -> f32 { return textureSampleLevel(foamR, lqSmp, volUV(p), 0.0).x; }
fn solidity(x: vec3f) -> f32 { return clamp(0.5 - textureSampleLevel(lqField, lqSmp, lqTex(x), 0.0).w * 0.7, 0.0, 1.0); }
@compute @workgroup_size(4, 4, 4) fn lightVol(@builtin(global_invocation_id) c: vec3u) { if (any(c >= rn.ldims)) { return; } let p = lqU.origin + (vec3f(c) + 0.5) * rn.lvox; var wl = 0.0; var fo = 0.0; var st = rn.lvox * 0.9; var t = st * 0.5;
  for (var i = 0; i < 44; i++) { let x = p + rn.sunDir * t; if (!lqIn(x) && i > 1) { break; } wl += st * solidity(x); fo += st * foamAt(x); t += st * 0.5; st *= 1.05; t += st * 0.5; }
  var up = 0.0; var fu = 0.0; for (var k = 0; k < 3; k++) { let d = array<vec3f, 3>(vec3f(0.0, 1.0, 0.0), vec3f(-0.75, 0.55, 0.36), vec3f(0.55, 0.55, -0.63))[k]; st = rn.lvox; t = st * 0.5; for (var i = 0; i < 10; i++) { let x = p + d * t; if (!lqIn(x) && i > 1) { break; } up += st * solidity(x); fu += st * foamAt(x); t += st * 0.5; st *= 1.35; t += st * 0.5; } }
  textureStore(dst, c, vec4f(wl, fo, foamAt(p), (fu * rn.occ + up * dot(rn.absorb + rn.scatter * 0.5, vec3f(0.3333))) / 3.0)); }
@compute @workgroup_size(4, 4, 4) fn wetLoad(@builtin(global_invocation_id) c: vec3u) { if (any(c >= rn.ldims)) { return; } let q = clamp((vec3f(c) + 0.5) * rn.lvox / L.h - 0.5, vec3f(0.0), vec3f(L.dims) - 2.01); let b = vec3u(floor(q)); let f = fract(q); var s = 0.0; for (var k = 0u; k < 8u; k++) { let o = vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u); let w = select(1.0 - f, f, o == vec3u(1u)); s += w.x * w.y * w.z * wetB[cidx(b + o)]; } var v = vec3f(0.0); for (var k = 0u; k < 8u; k++) { let o = vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u); let w = select(1.0 - f, f, o == vec3u(1u)); v += w.x * w.y * w.z * Vg[cidx(b + o)].xyz; } textureStore(dst, c, vec4f(s, v)); }
// Solver particles that left the reconstructed surface are torn water: hand them to the spray pass.
@compute @workgroup_size(256) fn dropFind(@builtin(global_invocation_id) g: vec3u) { let i = g.x; if (i >= LN.x) { return; } let x = pos[i].x - aux[i].xyz * (1.0 - lqU.lead); if (!lqIn(x)) { return; } let ph = textureSampleLevel(lqField, lqSmp, lqTex(x), 0.0).w; if (ph < 0.7) { return; } let j = atomicAdd(&dn[0], 1u); if (j >= ${dropCapacity}u) { return; } dP[j] = vec4f(x, smoothstep(0.7, 1.4, ph)); dV[j] = SprayV(vel[i].v, pcg(pos[i].id) & 0xffff0000u); }
@compute @workgroup_size(1) fn dropArgs() { da[0] = 6u; da[1] = min(atomicLoad(&dn[0]), ${dropCapacity}u) * 3u; da[2] = 0u; da[3] = 0u; }`;
    this.k = {}; for (const e of ['foamSplat', 'foamLoad', 'lightVol', 'wetLoad', 'dropFind', 'dropArgs']) this.k[e] = gpu.kernel({ code: light, entry: e, label: 'flood:' + e });
    this.main = gpu.screen({ label: 'flood:main', targets: ['rgba16float', 'r32uint'], code: /* wgsl */`${head}
struct Out { @location(0) c: vec4f, @location(1) t: u32 }
// Detail finer than the solver grid: noise carried by the flow, cross-faded between two phases so it never stretches. xyz = slope, w = value (-1..1).
fn flowDetail(p: vec3f) -> vec4f { let v = textureSampleLevel(fAmb, lqSmp, volUV(p), 0.0).yzw; let T = 0.22; let time = lqU.time; var r = vec4f(0.0); for (var k = 0; k < 2; k++) { let a = time / T + 0.5 * f32(k); let c = floor(a); let ph = a - c; let q = (p - v * (ph - 0.5) * T) * rn.dscale + vec3f(17.3, 5.1, 9.7) * (c + 0.37 * f32(k)); let w = 1.0 - abs(2.0 * ph - 1.0); let st = normalize(v + vec3f(1e-3, 0.0, 0.0)); let e = q - st * dot(q, st) * 0.55; let n1 = gnoised(e * 5.0); let n2 = gnoised(e * 13.0 + 3.0 * n1.w); let n3 = gnoised(e * 31.0 + 4.0); r += w * (n1 * vec4f(vec3f(1.0), 0.5) + n2 * vec4f(vec3f(0.9), 0.35) + n3 * vec4f(vec3f(0.6), 0.22)); } return r; }
fn medium(o: vec3f, d: vec3f, len: f32, j: f32, fm: f32, thr: ptr<function, vec3f>) -> vec3f { let n = clamp(i32(len / (rn.lvox * 1.2)) + 1, 1, 16); let ds = len / f32(n); var S = vec3f(0.0); let ph = phaseDual(dot(d, rn.sunDir), 0.7, -0.2, 0.3);
  for (var i = 0; i < n; i++) { let p = o + d * ds * (f32(i) + j); var l = lightAt(p); l.z *= fm; let ext = rn.absorb + rn.scatter + l.z; var sun = vec3f(0.0); if (l.x + l.y < 14.0) { sun = rn.sunColor * waterTrans(l) * floodSun(p); } let amb = floodAmbient(p) * exp(-l.w); let e = rn.scatter * (sun * (ph + 0.05) + amb) + l.z * rn.albedo * (sun * 0.22 + amb * 1.25); let tr = exp(-ext * ds); S += *thr * e * (1.0 - tr) / max(ext, vec3f(1e-4)); *thr *= tr; } return S; }
fn glint(p: vec3f, n: vec3f, v: vec3f) -> vec3f { let nl = dot(n, rn.sunDir); if (nl <= 0.0) { return vec3f(0.0); } let h = normalize(v + rn.sunDir); let nv = max(dot(n, v), 0.02); let l = lightAt(p + n * rn.lvox); return rn.sunColor * fresnelDielectric(dot(h, v), rn.ior) * min(dGGX(max(dot(n, h), 0.0), max(rn.rough, 0.01)), 400.0) * 0.25 / nv * min(1.0, 4.0 * nl * nv) * floodSun(p) * exp(-l.y); }
fn airDensity(p: vec3f) -> f32 { let l = lightAt(p); return rn.haze + rn.mist * mistAt(p) + rn.cloud * min(l.z, 40.0); }
// Sun shafts: single scattering in haze, drifting mist and the unresolved part of the spray.
fn air(o: vec3f, d: vec3f, len: f32, j: f32, thr: ptr<function, vec3f>) -> vec3f { let n = ${airSteps}; let ds = min(len, 16.0) / f32(n); var S = vec3f(0.0); let ph = phaseDual(dot(d, rn.sunDir), rn.g, -0.15, 0.25);
  for (var i = 0; i < n; i++) { let p = o + d * ds * (f32(i) + j); let den = airDensity(p); let l = lightAt(p); let sun = rn.sunColor * floodSun(p) * waterTrans(l); let e = sun * (ph + 0.025) + floodAmbient(p) * exp(-l.w) * mix(0.35, 1.2, clamp((den - rn.haze) * 8.0, 0.0, 1.0)); let tr = exp(-den * ds); S += *thr * e * (1.0 - tr); *thr *= tr; } return S; }
fn fixN(n: vec3f, d: vec3f) -> vec3f { let k = dot(n, d); return select(n, normalize(n - d * (k + 0.02)), k > -0.01); }
// What a secondary ray sees: architecture, sky, and water with one refraction.
fn glimpse(o: vec3f, d: vec3f, j: f32) -> vec3f { let s = floodScene(o, d, 1e4, 1); let tm = select(1e4, s.t, s.t >= 0.0); let tw = lqTrace(o, d, 0.0, tm, false); if (tw < 0.0) { return select(floodSky(d), s.color, s.t >= 0.0); }
  let p = o + d * tw; let n = fixN(lqNormal(p), d); let F = fresnelDielectric(dot(n, d), rn.ior); let rf = normalize(refract(d, n, 1.0 / rn.ior)); let q = p + rf * lqU.hf * 0.12; let sb = floodScene(q, rf, 1e4, 1); let tb = select(1e4, sb.t, sb.t >= 0.0); let tx = lqTrace(q, rf, 0.0, tb, true); let len = min(select(tb, tx, tx >= 0.0), 6.0); var th = vec3f(1.0); var c = medium(q, rf, len, j, 1.0, &th);
  c += th * select(floodAmbient(q) * 0.8, sb.color, tx < 0.0 && sb.t >= 0.0); return c * (1.0 - F) + F * floodAmbient(p) * 1.5 + glint(p, n, -d); }
fn reflectScene(o: vec3f, d: vec3f) -> vec3f { let s = floodScene(o, d, 1e4, 1); return select(floodSky(d), s.color, s.t >= 0.0); }
@fragment fn fs(in: FsIn) -> Out { let px = vec2u(in.pos.xy); let j = fract(ign(in.pos.xy, 0u) + (f32(view.sub) + 0.5) * 0.61803399); var o = view.eye; var d = normalize(worldFromDepth(view, in.uv, 1.0) - view.eye);
  var col = vec3f(0.0); var th = vec3f(1.0); var first = -1.0; var ins = lqIn(o) && lqPhi(o) < 0.0; var done = false; var fm = 1.0;
  for (var b = 0; b < ${bounces}; b++) { let s = floodScene(o, d, 1e4, select(0, 1, b > 1)); let tm = select(1e4, s.t, s.t >= 0.0); let tw = lqTrace(o, d, 0.0, tm, ins); let te = select(tm, tw, tw >= 0.0);
    if (ins) { col += medium(o, d, min(te, 20.0), j, fm, &th); } else if (b == 0) { col += air(o, d, te, j, &th); }
    if (first < 0.0) { first = te; }
    if (tw < 0.0) { if (s.t < 0.0) { col += th * floodSky(d); } else { col += th * s.color; let g = floodGloss(o, d, s.t); if (!ins && g.w > 0.012 && b < 3) { col += th * g.w * glimpse(o + d * s.t + g.xyz * 0.01, reflect(d, g.xyz), j); } } done = true; break; }
    let p = o + d * tw; var n = lqNormal(p); if (b == 0) { let f = flowDetail(p); fm = mix(0.12, 2.6, smoothstep(-0.12, 0.28, f.w)); let k = rn.detail * (f.xyz - n * dot(f.xyz, n)); n = normalize(n - k); } if (ins) { n = -n; } n = fixN(n, d); let eta = select(rn.ior, 1.0 / rn.ior, ins); let F = fresnelDielectric(dot(n, d), eta); let rl = reflect(d, n); let rf = refract(d, n, 1.0 / eta);
    if (!ins) { if (b < 3) { let q = p + rl * lqU.hf * 0.12 + n * lqU.hf * 0.05; if (F > 0.015) { if (b == 0) { col += th * F * glimpse(q, rl, j); } else { col += th * F * reflectScene(q, rl); } } col += th * glint(p, n, -d); } else { col += th * F * floodAmbient(p); } th *= 1.0 - F; d = normalize(rf); ins = true; }
    else if (F > 0.98 || dot(rf, rf) < 0.5) { d = rl; }
    else { th *= 1.0 - F; d = normalize(rf); ins = false; }
    o = p + d * lqU.hf * 0.12; if (max(th.x, max(th.y, th.z)) < 0.01) { done = true; break; } }
  if (!done) { col += th * reflectScene(o, d); } var r: Out; r.c = vec4f(min(col, vec3f(300.0)), 1.0); r.t = bitcast<u32>(max(first, 0.0)); return r; }` });
    const sprite = (drop) => /* wgsl */`${head}
@group(0) @binding(10) var<storage, read> wP: array<vec4f>;
@group(0) @binding(11) var<storage, read> wV: array<SprayV>;
@group(0) @binding(12) var tPrim: texture_2d<u32>;
struct VO { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) @interpolate(flat) c: vec3f, @location(2) @interpolate(flat) k: vec4f, @location(3) @interpolate(flat) x: vec4f }
struct FO { @location(0) acc: vec4f, @location(1) tr: vec4f }
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VO { var o: VO; o.pos = vec4f(2.0, 2.0, 2.0, 1.0); let i = ii${drop ? ' / 3u' : ''}; let P = wP[i]; let V = wV[i]; let id = V.u >> 16u;
  // Far or surface-bound spray: a new scatter position every sub-frame, so points average into foam. As a drop flies free and grows on screen (res -> 1) the scatter closes into one lens-like drop.
  let px0 = rn.r0 * rn.size / (max(dot(P.xyz - view.eye, view.fwd), 0.05) * view.tanHalfFov) * view.resolution.y * 0.5; var gap = 3.0; if (lqIn(P.xyz)) { gap = textureSampleLevel(lqField, lqSmp, lqTex(P.xyz), 0.0).w; } let res = smoothstep(0.22, 0.42, px0)${drop ? '' : ' * smoothstep(0.5, 1.1, gap)'};
  let k = i32(ii${drop ? ' % 3u' : ' * 0u'}); let h = hash33(vec3i(i32(id), i32(rn.sub) * 3 + k, 3)); let h2 = hash33(vec3i(i32(id), k, 8)); let rc = L.h * rn.cluster * (0.3 + 1.4 * h.x * h.x) * (1.0 - res); let ct = 2.0 * h.y - 1.0; let sn = sqrt(1.0 - ct * ct); let off = rc * vec3f(sn * cos(6.2832 * h.z), ct, sn * sin(6.2832 * h.z))${drop ? ' + (hash33(vec3i(i32(id), k, 5)) - 0.5) * L.h * 0.7' : ''};
  let base = rn.r0; ${drop ? 'let r0 = base * 1.2; let life = P.w; let x = P.xyz + off * 1.3;' : 'let r0 = unpack2x16float(V.u & 0xffffu).x / 64.0; let life = smoothstep(0.0, 0.3, P.w); let x = P.xyz - V.v * L.dt * (1.0 - rn.lead) + off;'}
  if (life <= 0.0) { return o; } var r = r0 * rn.size * (0.34 + 0.6 * h2.x * h2.x + 1.5 * pow(h2.x, 9.0)) * (0.6 + 0.4 * life) * mix(0.7, 1.0, res); let c = view.viewProj * vec4f(x, 1.0); if (c.w < 0.06) { return o; } let c1 = view.viewProj * vec4f(x + V.v * rn.streak * view.dt / f32(view.subCount), 1.0);
  // Foam that rides on water never closes into a drop: up close it stays fine froth instead of growing into a flat disc.
  let pc = view.resolution.y * 0.5 / (c.w * view.tanHalfFov); r = mix(min(r, rn.froth * view.resolution.y / 1080.0 / pc), r, res * res * res * res); let px = r * pc; let pr = clamp(px, 0.7, 40.0); let q = array<vec2f, 6>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0))[vi];
  let s0 = c.xy / c.w * 0.5 * view.resolution; let s1 = c1.xy / max(c1.w, 0.02) * 0.5 * view.resolution; let ms = s1 - s0; let ml = min(length(ms), 120.0); let ax = select(vec2f(1.0, 0.0), ms / max(length(ms), 1e-6), ml > 0.01); let hf = 0.5 * ml; let ofs = ax * q.x * (pr + hf) + vec2f(-ax.y, ax.x) * q.y * pr;
  o.pos = vec4f((s0 + ax * hf + ofs) * 2.0 / view.resolution * c.w, c.zw); o.uv = vec2f(q.x * (1.0 + hf / pr), q.y); let l = lightAt(x); let vd = normalize(x - view.eye); let cs = dot(vd, rn.sunDir); let sun = floodSun(x);
  let nearF = smoothstep(0.06, 0.5, c.w); let a = rn.alpha * min(1.0, px * px / (pr * pr)) / (1.0 + 1.27 * hf / pr) * life * nearF * smoothstep(12.0, 6.0, px * 1080.0 / view.resolution.y)${drop ? ' * rn.drops' : ''};
  o.c = rn.albedo * (rn.sunColor * waterTrans(l) * sun * (0.10 + 0.55 * phaseDual(cs, rn.fwd, -0.1, 0.35)) + floodAmbient(x) * exp(-l.w) * (1.6 + 3.0 * pow(max(dot(vd, normalize(rn.glow - x)), 0.0), 5.0))) * exp(-rn.haze * c.w); o.k = vec4f(a, distance(x, view.eye), hf / pr, 1.0 / (0.05 + c.w * c.w)); o.x = vec4f(x, mix(min(pr, 1.5), pr, res)); return o; }
@fragment fn fs(i: VO) -> FO { let uv = vec2f(max(abs(i.uv.x) - i.k.z, 0.0), i.uv.y); let r2 = dot(uv, uv); if (r2 > 1.0) { discard; } let tp = bitcast<f32>(textureLoad(tPrim, vec2i(i.pos.xy), 0).x); let f = 1.0 - smoothstep(0.0, L.h * 1.2, i.k.y - tp); let a = min(i.k.x * f * (1.0 - r2 * r2), 0.98); if (a <= 0.0005) { discard; } var c = i.c; var al = a;
  if (i.x.w > 1.6) { // drops large enough to resolve are little lenses, not paint: refract through a sphere, Fresnel rim, sun glint
    let k = smoothstep(1.6, 3.2, i.x.w) * smoothstep(1.2, 0.3, i.k.z); let d = normalize(i.x.xyz - view.eye); let n = normalize(view.right * i.uv.x / (1.0 + i.k.z) - view.up * uv.y * 1.0 - d * sqrt(max(1.0 - min(r2, 0.98), 0.02))); let r1 = refract(d, n, 0.75); let e = normalize(d + 2.0 * (r1 - d)); let F = fresnelDielectric(dot(n, d), 1.333); let rl = reflect(d, n);
    let sc = floodScene(i.x.xyz, e, 1e4, 1); var g = select(floodSky(e), sc.color, sc.t >= 0.0) * (1.0 - F) + F * floodAmbient(i.x.xyz); let sun = floodSun(i.x.xyz) * rn.sunColor; let l = lightAt(i.x.xyz); g += sun * exp(-l.y * 0.5) * (6.0 * pow(max(dot(e, rn.sunDir), 0.0), 60.0) + 3.0 * F * pow(max(dot(rl, rn.sunDir), 0.0), 200.0)); let bead = i.c * (0.3 + 0.75 * smoothstep(-0.9, 0.8, dot(n, vec3f(0.0, 1.0, 0.0)))) + 0.1 * g; c = mix(c, mix(max(min(g, vec3f(40.0)), 0.3 * min(i.c, vec3f(1.5)) * exp(-1.5 * max(tp - i.k.y, 0.0))), bead, 0.95 * exp(-3.0 * max(tp - i.k.y, 0.0))), k); al = mix(a, min(0.95, f * smoothstep(1.0, 0.8, r2) / (1.0 + 1.27 * i.k.z)), k * step(0.02, a)); }
  var o: FO; o.acc = vec4f(c * al, al) * i.k.w; o.tr = vec4f(1.0 - al); return o; }`;
    const mul = { color: { srcFactor: 'zero', dstFactor: 'src' }, alpha: { srcFactor: 'zero', dstFactor: 'src' } }, tg = [{ format: 'rgba16float', blend: 'add' }, { format: 'rgba16float', blend: mul }];
    this.sprW = gpu.raster({ code: sprite(false), targets: tg, label: 'flood:spray' }); this.sprD = gpu.raster({ code: sprite(true), targets: tg, label: 'flood:drops' });
    this.comp = gpu.screen({ label: 'flood:comp', targets: [{ format: 'rgba16float', blend: 'premultiplied' }], code: '@group(0) @binding(0) var acc: texture_2d<f32>; @group(0) @binding(1) var trn: texture_2d<f32>; @fragment fn fs(in: FsIn) -> @location(0) vec4f { let p = vec2i(in.pos.xy); let a = textureLoad(acc, p, 0); let T = textureLoad(trn, p, 0).x; if (a.w <= 0.0) { return vec4f(0.0); } return vec4f(a.rgb / a.w * (1.0 - T), 1.0 - T); }' });
  }
  set(p) { Object.assign(this.params, p); return this; }
  binds() { return { ...this.bindings, L: this.liquid.U, ...this.surface.bindings, rn: this.R, fLight: this.lightT, fAmb: this.ambT, fMist: this.spray.mist }; }
  /** Rebuild foam, light, wetness and torn-water lists. Call after surface.build(). */
  prepare({ sub = 0, shutter = 0.5 } = {}) {
    const { gpu, k, liquid: l, params: p, spray: w } = this, wp = w.particles;
    this.R.set({ sunDir: V.norm(p.sunDir), ior: p.ior, sunColor: p.sunColor, g: p.anisotropy, sky: p.sky, rough: p.roughness, absorb: p.absorption, foam: p.foam, scatter: p.scattering, haze: p.haze, albedo: p.foamAlbedo, mist: p.mist, ldims: this.ld, lvox: l.h * l.dims[0] / this.ld[0], cloud: p.cloud, size: p.pointSize, alpha: p.pointAlpha, cluster: p.cluster, lead: l.lead, streak: shutter, sub, drops: p.drops, detail: p.detail, glow: p.glow, dscale: p.detailScale, farea: p.foamArea, fwd: p.forward, r0: w.params.radius, occ: p.occlusion, froth: p.froth });
    const B = { ...this.binds(), view: this.R, wP: wp.P, wV: wp.V, wN: wp.count, wetB: w.wet, Vg: l.Vb[0], fa: this.foamA, pos: l.particles.pos, vel: l.particles.vel, aux: l.particles.disp, LN: { buffer: l.nU }, dP: this.dropP, dV: this.dropV, dn: this.dropN, da: this.dropArgs };
    gpu.clear(this.foamA); gpu.clear(this.dropN); const b = new Batch(gpu, 'flood:prepare');
    b.indirect(k.foamSplat, B, w.args).over(k.foamLoad, { ...B, dst: this.foamT }, this.ld).over(k.lightVol, { ...B, foamR: this.foamT, dst: this.lightT }, this.ld).over(k.wetLoad, { ...B, dst: this.ambT }, this.ld).indirect(k.dropFind, B, l.args).run(k.dropArgs, B); b.end();
  }
  render({ target, view }) {
    const { gpu, spray: w } = this; if (this.tT?.width !== target.width || this.tT?.height !== target.height) { for (const t of ['tT', 'accT', 'trnT']) this[t]?.destroy(); const size = [target.width, target.height]; this.tT = gpu.texture({ label: 'flood:t', size, format: 'r32uint', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT }); this.accT = gpu.texture({ label: 'flood:acc', size, format: 'rgba16float' }); this.trnT = gpu.texture({ label: 'flood:trn', size, format: 'rgba16float' }); }
    const B = { ...this.binds(), view }, wp = w.particles; this.main.full(B, [target, this.tT]); gpu.flush();
    gpu.pass(this.accT, { clear: [0, 0, 0, 0] }).end(); gpu.pass(this.trnT, { clear: [1, 1, 1, 1] }).end(); const p = gpu.pass([this.accT, this.trnT], { load: true });
    if (this.params.drops > 0) this.sprD.drawIndirect(p, { ...B, wP: this.dropP, wV: this.dropV, tPrim: this.tT }, this.dropArgs); this.sprW.drawIndirect(p, { ...B, wP: wp.P, wV: wp.V, tPrim: this.tT }, w.args, 16); p.end();
    this.comp.full({ acc: this.accT, trn: this.trnT }, target, { load: true });
  }
  destroy() { for (const n of ['R', 'foamT', 'lightT', 'ambT', 'foamA', 'dropP', 'dropV', 'dropN', 'dropArgs', 'tT', 'accT', 'trnT']) this[n]?.destroy(); }
}
