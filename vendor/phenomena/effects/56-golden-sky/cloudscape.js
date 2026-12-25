/**
 * cloudscape.js — art-directable towering cumulus. Clouds are *placed*, not thresholded out of noise:
 *   1. `growCumulus()` grows a tower as a hierarchy of rising thermals (spheres that bud smaller spheres, like a cauliflower);
 *   2. a compute pass turns all thermals into one signed-distance volume (exact smooth union with per-tile culling) and adds the 300-1300 m billows;
 *   3. a second pass cone-marches that volume towards the sun and the sky: optical depth to the sun, sky visibility, and the light one cloud bounces to another;
 *   4. the view march sphere-traces the empty space and only resolves the 250 m to 3 m billows near the surface.
 * Because everything is relit from volumes, clouds shade themselves, each other, the haze between them (light shafts) and the ground.
 * Units: world metres in the public functions, kilometres inside. Needs the <sky> chunk of lib/env (sun, sky and transmittance).
 */
import { registerChunk } from '../../core/wgsl/index.js';

const FIELDS = {
  lo: 'vec3f', sigma: 'f32', hi: 'vec3f', count: 'u32', sunDir: 'vec3f', base: 'f32', deck: 'f32', boil: 'vec3f', blend: 'f32', fill: 'vec3f', mistH: 'f32',
  detail: 'f32', wisps: 'f32', ambient: 'f32', silver: 'f32', bounce: 'f32', haze: 'f32', hazeH: 'f32', hazeY: 'f32', hazeG: 'f32', powder: 'f32', mist: 'f32', billow: 'f32', steps: 'f32',
};
const struct = `struct CloudscapeU { ${Object.entries(FIELDS).map(([k, t]) => `${k}: ${t}`).join(', ')} }`;

const noiseCode = /* wgsl */`
#include <hash>
@group(0) @binding(0) var dst: texture_storage_3d<rgba8unorm, write>;
fn wrapI(i: vec3i, n: i32) -> vec3i { return ((i % n) + n) % n; }
// Round bumps meeting in sharp creases: 1 - (distance to the nearest point)^2, smooth-minimised a little so creases do not alias.
fn bump(p: vec3f, n: i32, s: i32) -> f32 { let q = p * f32(n); let i = vec3i(floor(q)); let f = fract(q); var m = 0.0; for (var z = -1; z <= 1; z++) { for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) { let o = vec3i(x, y, z); let d = vec3f(o) + hash33(wrapI(i + o, n) + s) - f; m += exp(-22.0 * dot(d, d)); } } } return clamp(1.0 + log(m) / 22.0 * 1.25, 0.0, 1.0); }
fn grad(p: vec3f, n: i32, s: i32) -> f32 { let q = p * f32(n); let i = vec3i(floor(q)); let f = fract(q); let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0); var r = 0.0;
  for (var k = 0; k < 8; k++) { let o = vec3i(k & 1, (k >> 1) & 1, (k >> 2) & 1); let w = mix(1.0 - u, u, vec3f(o)); r += w.x * w.y * w.z * dot(normalize(hash33(wrapI(i + o, n) + s) * 2.0 - 1.0 + 1e-4), f - vec3f(o)); } return r * 1.5; }
@compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) g: vec3u) { let p = (vec3f(g) + 0.5) / vec3f(textureDimensions(dst)); let w = vec3f(grad(p, 4, 1), grad(p, 4, 2), grad(p, 4, 3)) * 0.06;
  textureStore(dst, g, vec4f(bump(p + w, 4, 11), bump(p + w * 0.6, 8, 23), bump(p + w * 0.4, 16, 37), clamp(0.5 + 0.6 * (grad(p, 4, 51) + 0.5 * grad(p, 8, 61) + 0.25 * grad(p, 16, 71) + 0.125 * grad(p, 32, 81)), 0.0, 1.0))); }`;

const MAX_THERMALS = 16384;
const bakeCode = /* wgsl */`
${struct}
@group(0) @binding(0) var<uniform> cs: CloudscapeU;
@group(0) @binding(1) var<storage, read> blobs: array<vec4f>;
@group(0) @binding(2) var noiseT: texture_3d<f32>;
@group(0) @binding(3) var smp: sampler;
@group(0) @binding(4) var dst: texture_storage_3d<rgba16float, write>;
var<workgroup> nearest: atomic<i32>;
// One bit per thermal that can matter in this tile. A mask keeps the summation order fixed, so the volume is bit-identical on every run.
var<workgroup> mask: array<atomic<u32>, ${MAX_THERMALS / 32}>;
fn smax(a: f32, b: f32, k: f32) -> f32 { let h = max(k - abs(a - b), 0.0) / k; return max(a, b) + h * h * k * 0.25; }
@compute @workgroup_size(8,8,4) fn main(@builtin(global_invocation_id) g: vec3u, @builtin(workgroup_id) w: vec3u, @builtin(local_invocation_index) li: u32) {
  let dim = vec3f(textureDimensions(dst)); let vox = (cs.hi - cs.lo) / dim; let ext = vox * vec3f(8.0, 8.0, 4.0); let c = cs.lo + (vec3f(w) + 0.5) * ext; let hd = 0.5 * length(ext); let k = cs.blend;
  if (li == 0u) { atomicStore(&nearest, 100000); } workgroupBarrier();
  for (var i = li; i < cs.count; i += 256u) { let b = blobs[i]; atomicMin(&nearest, i32((distance(c, b.xyz) - b.w) * 1000.0)); } workgroupBarrier();
  let m = f32(atomicLoad(&nearest)) * 0.001; let lim = m + 2.0 * hd + 5.0 * k;
  for (var i = li; i < cs.count; i += 256u) { let b = blobs[i]; if (distance(c, b.xyz) - b.w < lim) { atomicOr(&mask[i >> 5u], 1u << (i & 31u)); } } workgroupBarrier();
  let p = cs.lo + (vec3f(g) + 0.5) * vox; var s = 0.0; 
  let q = (p - cs.boil) / 5.3; let a = textureSampleLevel(noiseT, smp, q, 0.0); let e = textureSampleLevel(noiseT, smp, (p - cs.boil * 0.6) / 11.7 + 0.37, 0.0);
  let pw = p + (vec3f(a.a, e.a, e.g) - vec3f(0.5, 0.5, 0.6)) * vec3f(0.5, 0.3, 0.5) * cs.billow;
  for (var j = 0u; j < (cs.count + 31u) / 32u; j++) { var bits = atomicLoad(&mask[j]); while (bits != 0u) { let b = blobs[j * 32u + firstTrailingBit(bits)]; bits &= bits - 1u; s += exp(-clamp((distance(pw, b.xyz) - b.w - m) / k, -40.0, 60.0)); } }
  var d = m - k * log(max(s, 1e-26));
  d = smax(d, cs.base - 0.10 * (e.a - 0.5) - p.y, 0.22);
  if (cs.deck > 0.0) { let v = textureSampleLevel(noiseT, smp, vec3f(p.x, p.y * 0.35, p.z) / 9.1 + 0.11, 0.0); let y = (p.y - cs.deck - 0.75 * (v.r - 0.62) - 0.34 * (v.g - 0.62) - 0.5 * (e.a - 0.5)) * 0.75; let h = max(0.35 - abs(d - y), 0.0) / 0.35; d = min(d, y) - h * h * 0.35 * 0.25; }
  let lump = (a.r - 0.62) * 0.30 + (a.g - 0.62) * 0.20 + (a.b - 0.62) * 0.09; d -= lump * cs.billow * smoothstep(1.6, 0.6, abs(d));
  textureStore(dst, g, vec4f(clamp(d, -4.0, 6.0), 0.0, 0.0, 1.0));
}`;

const lightCode = /* wgsl */`
${struct}
@group(0) @binding(0) var<uniform> cs: CloudscapeU;
@group(0) @binding(1) var field: texture_3d<f32>;
@group(0) @binding(2) var smp: sampler;
@group(0) @binding(3) var dstD: texture_storage_3d<rgba8unorm, write>;
@group(0) @binding(4) var dens: texture_3d<f32>;
@group(0) @binding(5) var dstL: texture_storage_3d<rgba16float, write>;
@group(0) @binding(6) var light: texture_3d<f32>;
@compute @workgroup_size(4,4,4) fn density(@builtin(global_invocation_id) g: vec3u) { let u = (vec3f(g) + 0.5) / vec3f(textureDimensions(dstD)); textureStore(dstD, g, vec4f(smoothstep(0.03, -0.10, textureSampleLevel(field, smp, u, 0.0).r), 0.0, 0.0, 1.0)); }
fn od(p: vec3f, d: vec3f, dt0: f32, gr: f32, n: i32) -> f32 { let ext = cs.hi - cs.lo; let vox = ext.x / f32(textureDimensions(dens).x); var t = 0.0; var dt = dt0; var s = 0.0; for (var i = 0; i < n; i++) { let u = (p + d * (t + 0.5 * dt) - cs.lo) / ext; if (any(u < vec3f(0.0)) || any(u > vec3f(1.0))) { break; } s += textureSampleLevel(dens, smp, u, max(log2(dt / vox) - 0.6, 0.0)).r * dt; t += dt; dt *= gr; } return s * cs.sigma; }
@compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) g: vec3u) { let u = (vec3f(g) + 0.5) / vec3f(textureDimensions(dstL)); let p = cs.lo + u * (cs.hi - cs.lo); let sun = od(p, cs.sunDir, 0.09, 1.10, 40);
  var v = 0.34 * exp(-0.09 * od(p, vec3f(0.0, 1.0, 0.0), 0.15, 1.6, 7)); for (var i = 0; i < 4; i++) { let a = 0.6 + f32(i) * 1.5707963; v += 0.165 * exp(-0.09 * od(p, vec3f(0.8 * cos(a), 0.6, 0.8 * sin(a)), 0.15, 1.6, 7)); }
  textureStore(dstL, g, vec4f(sun, v, 0.0, 1.0)); }
@compute @workgroup_size(4,4,4) fn bounce(@builtin(global_invocation_id) g: vec3u) { let u = (vec3f(g) + 0.5) / vec3f(textureDimensions(dstD)); let l = textureSampleLevel(light, smp, u, 0.0); let d = textureSampleLevel(dens, smp, u, 0.0).r; textureStore(dstD, g, vec4f(d * exp(-0.12 * l.r), d, 0.0, 1.0)); }`;

/** WGSL chunk `<cloudscape>`: bindings in `group`. The user shader must define `fn csOccluder(p: vec3f) -> f32` (sun visibility past anything that is not a cloud, p in metres). */
export const cloudscapeWGSL = (group = 3) => /* wgsl */`
#include <sky>
#include <phase>
${struct}
struct CloudscapeHit { radiance: vec3f, transmittance: f32, dist: f32 }
struct HazeHit { inscatter: vec3f, transmittance: f32, lit: f32 }
@group(${group}) @binding(0) var<uniform> cs: CloudscapeU;
@group(${group}) @binding(1) var csField: texture_3d<f32>;
@group(${group}) @binding(2) var csLight: texture_3d<f32>;
@group(${group}) @binding(3) var csGlow: texture_3d<f32>;
@group(${group}) @binding(4) var csNoise: texture_3d<f32>;
@group(${group}) @binding(5) var csSmp: sampler;
@group(${group}) @binding(6) var csRep: sampler;
fn csUv(p: vec3f) -> vec3f { return (p - cs.lo) / (cs.hi - cs.lo); }
fn csBox(o: vec3f, d: vec3f) -> vec2f { let i = 1.0 / d; let a = (cs.lo - o) * i; let b = (cs.hi - o) * i; let n = min(a, b); let f = max(a, b); return vec2f(max(max(n.x, n.y), max(n.z, 0.0)), min(f.x, min(f.y, f.z))); }
// Billows below the volume resolution. Input: volume distance d and pixel footprint fp (km). Returns the refined distance and a wispiness factor.
fn csRefine(p: vec3f, d: f32, fp: f32) -> vec2f {
  let q = p - cs.boil; let l = log2(max(fp, 1e-5) * 128.0); let a = textureSampleLevel(csNoise, csRep, q / 1.13, max(l - 0.176, 0.0)); let m = textureSampleLevel(csNoise, csRep, q.zxy / 3.9 + 0.2, 0.0).a; let wisp = smoothstep(0.44, 0.74, m) * cs.wisps; let k = cs.detail * mix(1.15, 0.7, wisp);
  var x = d - ((a.r - 0.62) * 0.16 + (a.g - 0.62) * 0.11 + (a.b - 0.62) * 0.06) * k + (a.a - 0.45) * 0.22 * wisp;
  if (x < 0.08 && fp < 0.03) { let b = textureSampleLevel(csNoise, csRep, q.yzx / 0.173 + a.a * 0.35, max(l + 2.53, 0.0)); x -= ((b.r - 0.62) * 0.040 + (b.g - 0.62) * 0.028 + (b.b - 0.62) * 0.016) * k * smoothstep(0.03, 0.012, fp) - (b.a - 0.5) * 0.05 * wisp;
    if (x < 0.03 && fp < 0.004) { let c = textureSampleLevel(csNoise, csRep, q.zxy / 0.031 + b.a * 0.3, max(l + 5.0, 0.0)); x -= ((c.r - 0.62) * 0.010 + (c.g - 0.62) * 0.007) * k * smoothstep(0.004, 0.0015, fp); } }
  return vec2f(x, wisp);
}
fn csRho(x: vec2f) -> f32 { let w = mix(0.034, 0.22, x.y); return smoothstep(0.0, w, -x.x) * mix(1.0, 0.45, x.y); }
// Sunlight and skylight scattered towards the viewer by a droplet at p (km). od: optical depth to the sun.
fn csShade(p: vec3f, od: f32, l: vec4f, c: f32, sunT: vec3f, ambT: vec3f, ambH: vec3f, rho: f32) -> vec3f {
  // multiple scattering as a stack of ever more diffuse, ever less absorbed orders (Wrenninge 2013), plus the diffuse glow of thick cloud
  let ph = multiScatter(od, c, 0.80, -0.22, 0.30) + cs.silver * phaseHG(c, 0.93) * exp(-od * 1.1) * 0.30; let slab = 0.075 / (1.0 + 0.10 * od) * (1.0 - 0.7 * exp(-od * 0.6));
  let powder = 1.0 - cs.powder * exp(-max(od, rho * 1.5) * 1.6) * (0.5 - 0.5 * c); let g = textureSampleLevel(csGlow, csSmp, csUv(p), 3.2).r;
  return skyU.sunE * sunT * (ph * powder + slab + cs.bounce * 0.10 * g) + (ambT * 0.68 + ambH * 0.32 + cs.fill) * l.g * sqrt(l.g) * 1.25 * cs.ambient;
}
fn csSunT(p: vec3f, o: vec3f) -> vec3f { let h = max(p.y + skyU.baseH, 0.0005); let mu = skyU.sunDir.y + dot(p.xz - o.xz, skyU.sunDir.xz) / skyU.rg; let hz = atmHorizon(h); return skyLutT_at(h, max(mu, hz)) * smoothstep(-skyU.sunAngle * 2.5, skyU.sunAngle * 2.5, mu - hz); }
// ro in metres, tMax in metres, jitter in [0,1), px = pixel angle, q = 0..1 quality (below 1 for reflections).
fn csMarch(ro: vec3f, rd: vec3f, tMax: f32, jitter: f32, px: f32, q: f32) -> CloudscapeHit {
  var r = CloudscapeHit(vec3f(0.0), 1.0, 1e9); let o = ro * 0.001; let b = csBox(o, rd); let t1 = min(b.y, tMax * 0.001); if (b.x >= t1) { return r; } let c = dot(rd, skyU.sunDir); let sun = skyU.sunDir;
  let ambT = skyRadiance(vec3f(0.0, 1.0, 0.0)); let sh = normalize(vec3f(sun.x, 0.12, sun.z)); let ambH = 0.5 * (skyRadiance(sh) + skyRadiance(vec3f(-sh.x, sh.y, -sh.z)));
  var t = b.x + 0.02 * jitter; var L = vec3f(0.0); var T = 1.0; var wd = 0.0; var ws = 0.0; let N = i32(cs.steps * q); let reach = 0.23 * cs.detail + 0.04; var first = true;
  for (var i = 0; i < N; i++) {
    if (t >= t1) { break; } let p = o + rd * t; let d = textureSampleLevel(csField, csSmp, csUv(p), 0.0).r; let fp = t * px; let st = max(0.011, fp * 1.1) / q;
    if (d > reach) { t += max((d - reach * 0.75) * 0.82, st); first = true; continue; }
    let x = csRefine(p, d, fp); if (x.x >= 0.0) { t += max(x.x * 0.7, st); first = true; continue; }
    if (first) { first = false; t += st * (jitter - 0.5); }
    let rho = csRho(x); let s = rho * cs.sigma; let dt = st * (1.0 + 2.5 * (1.0 - T));
    if (s > 0.01) {
      let l = textureSampleLevel(csLight, csSmp, csUv(p + sun * 0.16), 0.0);
      // resolved self-shadowing of the small billows, on top of the volume's coarse optical depth
      var od = l.r; var a = 0.02 + 0.012 * jitter; var pa = 0.0; for (var k = 0; k < 4; k++) { let e = p + sun * a; let de = textureSampleLevel(csField, csSmp, csUv(e), 0.0).r; if (de < reach) { od += csRho(csRefine(e, de, max(fp, a * 0.12))) * cs.sigma * (a - pa); } pa = a; a *= 1.85; }
      let S = csShade(p, od, l, c, csSunT(p, o), ambT, ambH, s * 0.03); let e = exp(-s * dt); let w = T * (1.0 - e); L += S * w; wd += w * t; ws += w; T *= e; if (T < 0.008) { T = 0.0; break; }
    }
    t += dt;
  }
  if (ws > 0.0) { r = CloudscapeHit(L, T, wd / ws * 1000.0); } return r;
}
// Thin aerosol between the clouds. Its sunlight is cut by cloud and terrain shadows, which is what makes light shafts visible.
fn csHaze(ro: vec3f, rd: vec3f, tMax: f32, jitter: f32, n: i32) -> HazeHit {
  let o = ro * 0.001; var h = HazeHit(vec3f(0.0), 1.0, 0.0); let tm = min(tMax * 0.001, 46.0); let c = dot(rd, skyU.sunDir); let ph = phaseHG(c, cs.hazeG) * 0.7 + 0.024; let amb = (skyRadiance(vec3f(0.0, 1.0, 0.0)) + cs.fill) * 0.7; var w = 0.0; var t0 = 0.0;
  for (var i = 0; i < n; i++) { let f = (f32(i) + 1.0) / f32(n); let te = tm * f * sqrt(f); let dt = te - t0; let t = t0 + dt * jitter; t0 = te; let p = o + rd * t; let ra = cs.haze * exp(-max(p.y - cs.hazeY, 0.0) / cs.hazeH); let rm = cs.mist * exp(-max(p.y, 0.0) / cs.mistH); let rho = ra + rm; let uv = csUv(p); var v = 1.0;
    if (all(uv > vec3f(0.0)) && all(uv < vec3f(1.0))) { v = exp(-0.55 * textureSampleLevel(csLight, csSmp, uv, 0.0).r); } v *= csOccluder(p * 1000.0); h.lit += v * dt; w += dt;
    let e = exp(-rho * dt); h.inscatter += h.transmittance * (1.0 - e) * (skyU.sunE * csSunT(p, o) * v * ph + amb * mix(0.16, 0.42, rm / max(rho, 1e-6))); h.transmittance *= e; }
  h.lit /= max(w, 1e-5); return h;
}
fn csSunShadow(p: vec3f) -> f32 { let u = csUv(p * 0.001); if (any(u < vec3f(0.0)) || any(u > vec3f(1.0))) { return 1.0; } return exp(-0.4 * textureSampleLevel(csLight, csSmp, u, 0.0).r); }
`;
registerChunk('cloudscape', cloudscapeWGSL());

export const CLOUDSCAPE_DEFAULTS = {
  lo: [-26000, 0, -50000], hi: [26000, 11000, 2000], size: [416, 88, 416], // box in metres, voxels
  sigma: 42 /* extinction 1/km */, base: 1500 /* flat condensation level, m */, deck: 0 /* height of a closed cloud deck, m, 0 = none */, blend: 55 /* m, how softly thermals merge */,
  billow: 1, detail: 1, wisps: 0.7, ambient: 0.85, silver: 1, bounce: 1, powder: 0.5, haze: 0.012 /* 1/km */, hazeHeight: 1600, hazeBase: 0, hazeG: 0.72, mist: 0 /* ground mist, 1/km */, mistHeight: 160, fill: [0, 0, 0] /* extra sky radiance: moonlight, or a cooler shade */, steps: 260,
};
/** One lit cloud volume. `set(params)`, `setThermals(list)`, `bake()` after shape changes, `relight(sunDir)` after shape or sun changes; spread `binds` next to an Atmosphere's. */
export class Cloudscape {
  constructor(gpu, params = {}) {
    this.gpu = gpu; const p = (this.params = { ...CLOUDSCAPE_DEFAULTS, ...params }), t3 = (size, format, mips, label) => gpu.texture({ size, format, mips, label }), half = p.size.map((x) => x >> 1);
    this.u = gpu.uniforms('CloudscapeU', FIELDS); this.noise = t3([128, 128, 128], 'rgba8unorm', 6, 'cs-noise'); this.field = t3(p.size, 'rgba16float', 1, 'cs-field'); this.dens = t3(half, 'rgba8unorm', 5, 'cs-density'); this.glow = t3(half, 'rgba8unorm', 5, 'cs-glow'); this.light = t3(half, 'rgba16float', 1, 'cs-light');
    this.kBake = gpu.kernel({ code: bakeCode, label: 'cs-bake' }); this.kD = gpu.kernel({ code: lightCode, entry: 'density', label: 'cs-density' }); this.kL = gpu.kernel({ code: lightCode, label: 'cs-light' }); this.kB = gpu.kernel({ code: lightCode, entry: 'bounce', label: 'cs-bounce' });
    gpu.kernel({ code: noiseCode, label: 'cs-noise' }).over({ dst: this.noise.view({ mip: 0 }) }, 128, 128, 128); gpu.mips(this.noise);
    const s = gpu.samplers; this.binds = { cs: this.u, csField: this.field, csLight: this.light, csGlow: this.glow, csNoise: this.noise, csSmp: s.linear, csRep: s.repeat }; this.half = half; this.set();
  }
  /** `boil` [x,y,z] metres: offset of the billow pattern; scrolling it upwards makes the clouds convect. */
  set(params = {}) {
    const p = Object.assign(this.params, params), km = (a) => a.map((x) => x / 1000);
    this.u.set({ lo: km(p.lo), hi: km(p.hi), sigma: p.sigma, base: p.base / 1000, deck: p.deck / 1000, blend: p.blend / 1000, billow: p.billow, detail: p.detail, wisps: p.wisps, ambient: p.ambient, silver: p.silver, bounce: p.bounce, powder: p.powder, mist: p.mist, mistH: p.mistHeight / 1000, fill: p.fill, haze: p.haze, hazeH: p.hazeHeight / 1000, hazeY: p.hazeBase / 1000, hazeG: p.hazeG, steps: p.steps, boil: km(p.boil || [0, 0, 0]) }); return this;
  }
  /** Flat array of x, y, z, radius in metres. */
  setThermals(a) {
    if (a.length / 4 > MAX_THERMALS) throw new Error(`Cloudscape: ${a.length / 4} thermals, at most ${MAX_THERMALS}`);
    const f = new Float32Array(a.length); for (let i = 0; i < a.length; i++) f[i] = a[i] / 1000; if (!this.blobs || this.blobs.size < f.byteLength) { this.blobs?.destroy(); this.blobs = this.gpu.buffer(f.byteLength); }
    this.gpu.flush(); this.gpu.write(this.blobs, f); this.u.set({ count: a.length / 4 }); return this;
  }
  bake() { this.kBake.over({ cs: this.u, blobs: this.blobs, noiseT: this.noise, smp: this.gpu.samplers.repeat, dst: this.field }, this.params.size); return this; }
  relight(sunDir) {
    const smp = this.gpu.samplers.linear, h = this.half, m0 = (t) => t.view({ mip: 0 }); this.u.set({ sunDir });
    this.kD.over({ field: this.field, smp, dstD: m0(this.dens) }, h); this.gpu.mips(this.dens); this.kL.over({ cs: this.u, dens: this.dens, smp, dstL: this.light }, h); this.kB.over({ dens: this.dens, light: this.light, smp, dstD: m0(this.glow) }, h); this.gpu.mips(this.glow); return this;
  }
  destroy() { for (const t of [this.u, this.noise, this.field, this.dens, this.glow, this.light, this.blobs]) t?.destroy(); }
}

/**
 * Grow one cumulus congestus: a crowd of turrets, tallest in the middle, each a stack of thermals that bud smaller ones on their outside. Thermals buried
 * inside others are dropped. rnd: () => [0,1). Returns [{x,y,z,r,cx,cz,base,top,phase}] (metres) so the caller can animate the growth before `thermals()`.
 */
export function growCumulus(rnd, { x, z, base = 1500, top = 6000, radius = 1500, lean = [0, 0], turrets = 7, buds = 7, minRadius = 170 }) {
  const out = [], H = top - base, push = (px, py, pz, r) => out.push({ x: px, y: py, z: pz, r, cx: x, cz: z, base, top, phase: rnd() * 6.283 });
  const bud = (px, py, pz, r, depth) => { push(px, py, pz, r); if (depth) for (let i = 0; i < buds; i++) { const a = rnd() * 6.283, el = -0.2 + 1.15 * rnd(), c = Math.sqrt(Math.max(0, 1 - el * el)), k = r * (0.32 + 0.24 * rnd()), d = r * (0.80 + 0.12 * rnd()); if (k >= minRadius) bud(px + Math.cos(a) * c * d, py + el * d, pz + Math.sin(a) * c * d, k, depth - 1); } };
  for (let j = 0; j < turrets; j++) {
    const d = j ? 0.35 + 0.65 * Math.sqrt(j / turrets) : 0, a = j * 2.4 + rnd() * 0.8, h = H * (j ? Math.max(0.16, (1 - 0.78 * d ** 1.3) * (0.7 + 0.45 * rnd())) : 1), r0 = Math.min(radius * (0.46 - 0.10 * d) * (0.85 + 0.3 * rnd()), h * 0.55), n = Math.max(1, Math.ceil((h - r0 * 1.2) / (r0 * 0.62)) + 1);
    for (let i = 0; i < n; i++) { const s = n > 1 ? i / (n - 1) : 0, y = r0 * 0.3 + (h - r0 * 1.25) * s, w = y / H, r = r0 * (1.12 - 0.32 * s) * (0.88 + 0.24 * rnd()), k = r0 * 0.32; bud(x + Math.cos(a) * d * radius + lean[0] * w * w + (rnd() - 0.5) * k, base + y, z + Math.sin(a) * d * radius + lean[1] * w * w + (rnd() - 0.5) * k, r, 2); }
  }
  return out.filter((b) => !out.some((c) => c.r > b.r && Math.hypot(b.x - c.x, b.y - c.y, b.z - c.z) + b.r * 0.55 < c.r));
}
/** Flatten to the array `setThermals` takes. `age` 0..1 raises and swells the towers. */
export function thermals(list, { age = 1, wind = [0, 0], grow = 0.3 } = {}) {
  const a = new Float32Array(list.length * 4); let i = 0;
  for (const b of list) { const h = 1 - grow * (1 - age), s = (b.y - b.base) / (b.top - b.base), sw = 0.10 * Math.sin(b.phase + age * 2.2), r = b.r * (1 - 0.45 * grow * (1 - age)) * (1 + 0.5 * sw * grow), k = 1 + 0.12 * grow * age; a[i++] = b.cx + (b.x - b.cx) * k + wind[0] * age * (0.7 + 0.5 * s) + sw * grow * b.r; a[i++] = b.base + (b.y - b.base) * h; a[i++] = b.cz + (b.z - b.cz) * k + wind[1] * age * (0.7 + 0.5 * s); a[i++] = r; }
  return a;
}
