/**
 * lib/env/clouds.js — raymarched volumetric cloud layer (cumulus to stratocumulus) plus a thin cirrus sheet, lit by an Atmosphere.
 * Density: Perlin-Worley base, height-dependent profile, high-frequency erosion (Schneider 2015/2017). Lighting: 6-tap light march,
 * multiple-scattering octaves (Wrenninge 2013), energy-conserving integration (Hillaire 2016), altitude-dependent sun colour and aerial perspective from <sky>.
 */
import { registerChunk } from '../../core/wgsl/index.js';

const periodic = /* wgsl */`
#include <hash>
fn wrapI(i: vec3i, n: i32) -> vec3i { return ((i % n) + n) % n; }
fn pgrad(i: vec3i, n: i32, s: i32, f: vec3f) -> f32 { return dot(normalize(hash33(wrapI(i, n) + s) * 2.0 - 1.0 + 1e-4), f); }
fn pnoise(p: vec3f, n: i32, s: i32) -> f32 { let i = vec3i(floor(p)); let f = fract(p); let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0); var r = 0.0;
  for (var k = 0; k < 8; k++) { let o = vec3i(k & 1, (k >> 1) & 1, (k >> 2) & 1); let w = mix(1.0 - u, u, vec3f(o)); r += w.x * w.y * w.z * pgrad(i + o, n, s, f - vec3f(o)); } return r * 1.5; }
fn pworley(p: vec3f, n: i32, s: i32) -> f32 { let i = vec3i(floor(p)); let f = fract(p); var m = 9.0; for (var z = -1; z <= 1; z++) { for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) { let o = vec3i(x, y, z); let d = vec3f(o) + hash33(wrapI(i + o, n) + s) - f; m = min(m, dot(d, d)); } } } return clamp(1.0 - sqrt(m), 0.0, 1.0); }
// Gradient noise in xy with separate periods, for stretched tiling patterns.
fn pnoise2(p: vec2f, n: vec2i, s: i32) -> f32 { let i = vec2i(floor(p)); let f = fract(p); let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0); var r = 0.0;
  for (var k = 0; k < 4; k++) { let o = vec2i(k & 1, k >> 1); let w = mix(1.0 - u, u, vec2f(o)); let c = ((i + o) % n + n) % n; let a = 6.2831853 * hash33(vec3i(c, s)).x; r += w.x * w.y * dot(vec2f(cos(a), sin(a)), f - vec2f(o)); } return r * 1.4; }
fn pfbm(p: vec3f, n0: i32, oct: i32, s: i32) -> f32 { var a = 0.5; var r = 0.0; var n = n0; for (var i = 0; i < oct; i++) { r += a * pnoise(p * f32(n), n, s + i * 17); a *= 0.5; n *= 2; } return r; }
fn wfbm(p: vec3f, n: i32, s: i32) -> f32 { return pworley(p * f32(n), n, s) * 0.625 + pworley(p * f32(n * 2), n * 2, s + 5) * 0.25 + pworley(p * f32(n * 4), n * 4, s + 9) * 0.125; }
fn remap(x: f32, a: f32, b: f32, c: f32, d: f32) -> f32 { return c + (x - a) / (b - a) * (d - c); }
`;
const bakeCode = /* wgsl */`
${periodic}
@group(0) @binding(0) var d3: texture_storage_3d<rgba8unorm, write>; @group(0) @binding(1) var d2: texture_storage_2d<rgba8unorm, write>;
@compute @workgroup_size(4,4,4) fn shape(@builtin(global_invocation_id) i: vec3u) { let p = (vec3f(i) + 0.5) / vec3f(textureDimensions(d3)); let pf = clamp(pfbm(p, 4, 6, 11) * 0.9 + 0.5, 0.0, 1.0); let w = wfbm(p, 4, 3); textureStore(d3, i, vec4f(clamp(remap(pf, 0.0, 1.0, w * 0.85, 1.0), 0.0, 1.0), wfbm(p, 6, 23), wfbm(p, 12, 31), wfbm(p, 24, 43))); }
@compute @workgroup_size(4,4,4) fn detail(@builtin(global_invocation_id) i: vec3u) { let p = (vec3f(i) + 0.5) / vec3f(textureDimensions(d3)); textureStore(d3, i, vec4f(pworley(p * 4.0, 4, 71), pworley(p * 9.0, 9, 83), pworley(p * 19.0, 19, 97), pfbm(p, 5, 3, 121) + 0.5)); }
@compute @workgroup_size(8,8) fn weather(@builtin(global_invocation_id) i: vec3u) { let p = vec3f((vec2f(i.xy) + 0.5) / vec2f(textureDimensions(d2)), 0.0); let cov = clamp(0.5 + 0.85 * pfbm(p, 5, 6, 101) + 0.60 * (pworley(p * 13.0, 13, 7) - 0.45) + 0.25 * (pworley(p * 29.0, 29, 17) - 0.45), 0.0, 1.0); let ty = clamp(0.5 + 1.3 * pfbm(p, 3, 4, 131), 0.0, 1.0);
  // cirrus: strongly stretched, domain-warped filaments
  let w = vec3f(pfbm(p, 3, 5, 151), pfbm(p, 3, 5, 171), 0.0) * 0.22; let q = p + w; var c = 0.0; var a = 0.5; var n = 4; for (var o = 0; o < 7; o++) { let v = pnoise2(vec2f(q.x * f32(n), q.y * f32(n * 4)), vec2i(n, n * 4), 191 + o * 13); c += a * (1.0 - abs(v) * 1.6); a *= 0.55; n *= 2; }
  let patch_ = clamp(0.45 + 1.6 * pfbm(p + 0.37, 2, 4, 211), 0.0, 1.0); textureStore(d2, i.xy, vec4f(cov, ty, clamp(c * 0.95, 0.0, 1.0), patch_)); }
`;

const FIELDS = { wind: 'vec2f', bottom: 'f32', top: 'f32', coverage: 'f32', density: 'f32', kind: 'f32', detail: 'f32', cirrus: 'f32', cirrusAlt: 'f32', steps: 'f32', maxDist: 'f32', scale: 'f32', ambient: 'f32', evolve: 'f32', silver: 'f32' };

/** WGSL chunk `<clouds>`; needs `<sky>`. Registered with group 2, binding 8..12. */
export const cloudsWGSL = (group = 2, binding = 8) => /* wgsl */`
#include <sky>
#include <phase>
struct CloudU { ${Object.entries(FIELDS).map(([k, t]) => `${k}: ${t}`).join(', ')} }
struct CloudHit { radiance: vec3f, transmittance: f32, dist: f32 }
@group(${group}) @binding(${binding}) var<uniform> cloudU: CloudU;
@group(${group}) @binding(${binding + 1}) var cloudSmp: sampler;
@group(${group}) @binding(${binding + 2}) var cloudShape: texture_3d<f32>;
@group(${group}) @binding(${binding + 3}) var cloudDetail: texture_3d<f32>;
@group(${group}) @binding(${binding + 4}) var cloudWeather: texture_2d<f32>;
fn cloudRemap(x: f32, a: f32, b: f32) -> f32 { return clamp((x - a) / max(b - a, 1e-4), 0.0, 1.0); }
// Smooth cloud body (0..1) before erosion, and the height fraction. Erosion only removes, so body == 0 means empty: used to skip space safely.
fn cloudBody(xz: vec2f, h: f32, lod: f32) -> vec2f {
  let f = (h - cloudU.bottom) / (cloudU.top - cloudU.bottom); if (f <= 0.0 || f >= 1.0) { return vec2f(0.0, f); }
  let q = xz + cloudU.wind; let w = textureSampleLevel(cloudWeather, cloudSmp, q / (42.0 * cloudU.scale), 0.0); let cov = clamp(w.r + (cloudU.coverage - 0.5) * 1.6, 0.0, 1.17); if (cov < 0.12) { return vec2f(0.0, f); }
  let ty = clamp(w.g * 0.6 + cloudU.kind * 0.8 - 0.2, 0.0, 1.0); let topF = mix(0.25, 1.0, ty) * mix(0.55, 1.0, min(cov, 1.0)); let prof = smoothstep(0.0, 0.07, f) * smoothstep(topF, topF * 0.35, f); if (prof <= 0.0) { return vec2f(0.0, f); }
  let p = vec3f(q.x, h * 1.15 + cloudU.evolve, q.y) / (4.1 * cloudU.scale); let s = textureSampleLevel(cloudShape, cloudSmp, p, max(lod, 0.0)); let wf = dot(s.gba, vec3f(0.625, 0.25, 0.125)); let base = cloudRemap(s.r, 0.18 + wf * 0.45, 0.95);
  return vec2f(cloudRemap(base * prof, max(1.0 - cov * 0.92, 0.0), 1.0), f);
}
// Extinction (1/km) at horizontal position xz (km) and altitude h (km). lod trades detail for speed: >= 2.5 skips erosion, below -0.5 adds close-up detail.
fn cloudDensity(xz: vec2f, h: f32, lod: f32) -> f32 { let b = cloudBody(xz, h, lod); if (b.x <= 0.0) { return 0.0; } return cloudErode(xz, h, lod, b); }
fn cloudErode(xz: vec2f, h: f32, lod: f32, b: vec2f) -> f32 {
  let f = b.y; var d = b.x; let sc = 1.0 / cloudU.scale;
  if (lod < 2.5) { let q = xz + cloudU.wind; let p = vec3f(q.x, h * 1.1 + cloudU.evolve * 1.5, q.y) * sc; let l = max(lod - 0.5, 0.0);
    // billows at three scales (250, 110, 50 m), each stretched to full contrast; bulging near the top, wispy at the base
    let e = textureSampleLevel(cloudDetail, cloudSmp, p / 1.02, l); let w = clamp((e.rgb - 0.30) * 1.9, vec3f(0.0), vec3f(1.0)); var c = dot(w, vec3f(0.50, 0.30, 0.20));
    if (lod < -0.5) { let k = smoothstep(-0.5, -2.2, lod); let m = textureSampleLevel(cloudDetail, cloudSmp, p.zxy * 4.7 + e.a * 0.12, max(lod + 2.0, 0.0)).rgb; c += (dot(clamp((m - 0.30) * 1.9, vec3f(0.0), vec3f(1.0)), vec3f(0.5, 0.3, 0.2)) - 0.45) * 0.42 * k; }
    let er = mix(c, 1.0 - c, smoothstep(0.03, 0.18, f)); d = cloudRemap(min(d * (0.55 + 0.75 * d), 1.0), clamp(er, 0.0, 1.0) * 0.80 * cloudU.detail, 1.0); }
  return (1.0 - exp(-d * mix(7.0, 14.0, f))) * cloudU.density * (0.55 + 0.9 * f);
}
fn cloudShellNear(h: f32, mu: f32, H: f32) -> f32 { let r = skyU.rg + h; let b = r * mu; let c = (h - H) * (h + H + 2.0 * skyU.rg); let q = b * b - c; if (q < 0.0) { return -1.0; } if (c <= 0.0) { let s = sqrt(q); return select(-b + s, -c / (b + s), b > 0.0); } if (b >= 0.0) { return -1.0; } return c / (-b + sqrt(q)); }
fn cloudLightOd(xz: vec2f, h: f32, mu: f32) -> f32 { let sd = skyU.sunDir; let l = max(length(sd.xz), 1e-4); let hd = sd.xz / l * sqrt(max(1.0 - mu * mu, 0.0)); var od = 0.0; var t = 0.0; var dt = 0.05; for (var i = 0; i < 6; i++) { let m = t + dt * 0.5; od += cloudDensity(xz + hd * m, h + mu * m, 0.5 + f32(i) * 0.5) * dt; t += dt; dt *= 1.7; } return od; }
// Thick clouds: two-stream diffuse transmission ~ 1 / (1 + 0.75 (1 - g) tau) keeps sunlit bases grey instead of black ("slab" below).
// March the layer. ro in metres, tMax in metres (use 1e9 for the background), jitter in [0,1).
fn cloudMarch(ro: vec3f, rd: vec3f, tMax: f32, jitter: f32) -> CloudHit {
  var o = CloudHit(vec3f(0.0), 1.0, 1e9); let h0 = skyAltitude(ro); let mu = rd.y; let tm = min(tMax * 0.001, cloudU.maxDist); let g = atmHitGround(h0, mu); let sun = skyU.sunDir; let c = dot(rd, sun);
  var t0 = 0.0; var t1 = 0.0; let a = cloudShellNear(h0, mu, cloudU.bottom); let b = cloudShellNear(h0, mu, cloudU.top);
  if (h0 < cloudU.bottom) { if (g > 0.0) { return o; } t0 = a; t1 = b; } else if (h0 > cloudU.top) { if (b < 0.0) { return o; } t0 = b; t1 = select(b + 40.0, a, a > 0.0); } else { t0 = 0.0; t1 = select(b, a, a > 0.0); }
  t1 = min(t1, tm); if (t0 >= t1 || t0 < 0.0) { return o; }
  let ambT = skyRadiance(vec3f(0.0, 1.0, 0.0)); let sh = normalize(vec3f(sun.x, 0.15, sun.z)); let ambH = 0.5 * (skyRadiance(sh) + skyRadiance(vec3f(-sh.x, sh.y, -sh.z))); let ambB = skyRadiance(vec3f(0.0, -1.0, 0.0)) + ambH * 0.25;
  var L = vec3f(0.0); var T = 1.0; var wd = 0.0; var ws = 0.0; let N = i32(cloudU.steps); let base = (t1 - t0) / f32(N); var t = t0; var miss = 9; var first = true; var pdt = 0.0;
  for (var i = 0; i < N * 3; i++) {
    var dt = max(min(base, 0.040 + t * 0.0035), 0.016 + t * 0.0014); if (miss > 3) { dt *= 2.5; } if (first) { t += dt * jitter; first = false; } if (t >= t1) { break; }
    let h = atmAlt(h0, mu, t); let xz = ro.xz * 0.001 + rd.xz * t; let lod = clamp(log2(max(t, 0.1) * 0.045), -4.0, 3.0); let bd = cloudBody(xz, h, lod);
    if (bd.x > 0.0 && miss > 3 && pdt > 0.0) { t -= pdt * 0.95; miss = 0; pdt = 0.0; continue; } // entered with a coarse step: back up and resolve the edge
    if (bd.x <= 0.0) { miss++; t += dt; pdt = dt; continue; } miss = 0; let s = cloudErode(xz, h, lod, bd);
    if (s > 0.02) { let ms = ((skyU.rg + h0) * sun.y + t * c) / (skyU.rg + h); let hz = atmHorizon(h); let sT = skyLutT_at(h, max(ms, hz)) * smoothstep(-skyU.sunAngle * 2.0, skyU.sunAngle * 2.0, ms - hz); let od = cloudLightOd(xz, h, ms);
      let f = clamp((h - cloudU.bottom) / (cloudU.top - cloudU.bottom), 0.0, 1.0); let ph = multiScatter(od, c, 0.82, -0.18, 0.32) + cloudU.silver * phaseHG(c, 0.96) * exp(-od * 1.5) * 0.12; let slab = 0.0796 * 1.9 / (1.0 + 0.115 * od) * (1.0 - 0.7 * exp(-od * 0.6)); let powder = 1.0 - 0.55 * exp(-s * 0.12) * (0.5 - 0.5 * c);
      let amb = (mix(ambB, ambT * mix(1.0, f, 0.8 * cloudU.coverage), 0.25 + 0.6 * f) * 0.6 + ambH * 0.4 * mix(1.0, 0.35, cloudU.coverage)) * cloudU.ambient * mix(0.45, 1.0, f);
      let S = skyU.sunE * sT * (ph * powder + slab) + amb * 0.42; let st = exp(-s * dt); let k = T * (1.0 - st); L += S * k; wd += k * t; ws += k; T *= st; if (T < 0.006) { T = 0.0; break; } }
    t += dt; pdt = dt;
  }
  if (ws > 0.0) { let d = wd / ws; let ae = skyAerial(rd, d * 1000.0); let fade = smoothstep(cloudU.maxDist, cloudU.maxDist * 0.6, d); L = (L * ae.transmittance + ae.inscatter * ws) * fade; T = mix(1.0, T, fade); o = CloudHit(L, T, d * 1000.0); }
  return o;
}
// Thin ice sheet: radiance and transmittance.
fn cloudCirrus(ro: vec3f, rd: vec3f) -> CloudHit {
  var o = CloudHit(vec3f(0.0), 1.0, 1e9); let h0 = skyAltitude(ro); if (cloudU.cirrus <= 0.0 || atmHitGround(h0, rd.y) > 0.0) { return o; } let t = cloudShellNear(h0, rd.y, cloudU.cirrusAlt); if (t <= 0.0) { return o; }
  let xz = ro.xz * 0.001 + rd.xz * t + cloudU.wind * 1.4; let lod = clamp(log2(max(t * 0.0012 / max(abs(rd.y), 0.04) * 14.0, 1.0)), 0.0, 5.0); let a = textureSampleLevel(cloudWeather, cloudSmp, xz / 74.0, lod); let e = textureSampleLevel(cloudWeather, cloudSmp, vec2f(xz.x * 0.94 - xz.y * 0.34, xz.x * 0.34 + xz.y * 0.94) / 23.0 + 0.3, lod);
  let k = smoothstep(0.38, 1.0, a.b * 0.72 + e.b * 0.36) * smoothstep(0.62 - 0.55 * cloudU.cirrus, 1.0, a.a * 0.75 + 0.25 * e.a); let od = k * 0.85 * cloudU.cirrus / max(abs(rd.y), 0.1); let c = dot(rd, skyU.sunDir); let ms = ((skyU.rg + h0) * skyU.sunDir.y + t * c) / (skyU.rg + cloudU.cirrusAlt);
  let hz = atmHorizon(cloudU.cirrusAlt); let sT = skyLutT_at(cloudU.cirrusAlt, max(ms, hz)) * smoothstep(-0.012, 0.012, ms - hz); let ph = phaseDual(c, 0.75, -0.1, 0.45) + 0.05; let al = 1.0 - exp(-od); let ae = skyAerial(rd, t * 1000.0);
  o.radiance = (skyU.sunE * sT * ph * 1.5 + skyRadiance(vec3f(0.0, 1.0, 0.0)) * 0.3) * al * ae.transmittance + ae.inscatter * al * 0.8; o.transmittance = 1.0 - al * 0.8; o.dist = t * 1000.0; return o;
}
// Fraction of sunlight that reaches world position p (metres) through the layer.
fn cloudShadow(p: vec3f) -> f32 { let h0 = skyAltitude(p); let sd = skyU.sunDir; if (sd.y < 0.02 || h0 > cloudU.top) { return 1.0; } let t0 = max(cloudU.bottom - h0, 0.0) / sd.y; let t1 = (cloudU.top - h0) / sd.y; var od = 0.0; for (var i = 0; i < 6; i++) { let t = mix(t0, t1, (f32(i) + 0.5) / 6.0); od += cloudDensity(p.xz * 0.001 + sd.xz * t, h0 + sd.y * t, 1.5); } return mix(0.06, 1.0, exp(-od * (t1 - t0) / 6.0 * 0.35)); }
// Complete background: sky, sun, cirrus, clouds.
fn cloudSky(ro: vec3f, rd: vec3f, jitter: f32) -> vec3f { var c = skyColor(ro, rd); let ci = cloudCirrus(ro, rd); c = c * ci.transmittance + ci.radiance; let cl = cloudMarch(ro, rd, 1e9, jitter); return c * cl.transmittance + cl.radiance; }
`;
registerChunk('clouds', cloudsWGSL());

export const CLOUD_DEFAULTS = { bottom: 1400, top: 3600, coverage: 0.45, density: 60, type: 0.6, detail: 1, cirrus: 0.5, cirrusAltitude: 8500, steps: 96, maxDistance: 90000, scale: 1, ambient: 1, silver: 1, windSpeed: [8, 3], evolveSpeed: 0.6 };
/** Volumetric cloud layer. Construct once (bakes ~15 MB of tiling noise), `set()` any time, spread `binds` next to the atmosphere's. */
export class CloudLayer {
  constructor(gpu, params = {}) {
    this.gpu = gpu; this.params = { ...CLOUD_DEFAULTS }; const f = 'rgba8unorm'; const t3 = (n, l) => gpu.texture({ size: [n, n, n], format: f, mips: Math.log2(n) - 1, label: l });
    this.shape = t3(128, 'cloud-shape'); this.detail = t3(64, 'cloud-detail'); this.weather = gpu.texture({ size: [1024, 1024], format: f, mips: 8, label: 'cloud-weather' }); this.u = gpu.uniforms('CloudU', FIELDS);
    const k = (entry) => gpu.kernel({ code: bakeCode, entry, label: 'cloud-' + entry }), m = (t) => t.view({ mip: 0 }); k('shape').over({ d3: m(this.shape) }, 128, 128, 128); gpu.flush(); k('detail').over({ d3: m(this.detail) }, 64, 64, 64); k('weather').over({ d2: m(this.weather) }, 1024, 1024); for (const t of [this.shape, this.detail, this.weather]) gpu.mips(t);
    this.binds = { cloudU: this.u, cloudSmp: gpu.samplers.repeat, cloudShape: this.shape, cloudDetail: this.detail, cloudWeather: this.weather }; this.set(params);
  }
  /** `time` in seconds advances wind and evolution. */
  set(params = {}, time = this.time || 0) {
    const p = Object.assign(this.params, params); this.time = time;
    this.u.set({ wind: [-p.windSpeed[0] * time / 1000 + (p.offset?.[0] || 0), -p.windSpeed[1] * time / 1000 + (p.offset?.[1] || 0)], bottom: p.bottom / 1000, top: p.top / 1000, coverage: p.coverage, density: p.density, kind: p.type, detail: p.detail, cirrus: p.cirrus, cirrusAlt: p.cirrusAltitude / 1000, steps: p.steps, maxDist: p.maxDistance / 1000, scale: p.scale, ambient: p.ambient, evolve: p.evolveSpeed * time / 1000, silver: p.silver }); return this;
  }
  destroy() { for (const t of [this.shape, this.detail, this.weather, this.u]) t.destroy(); }
}
