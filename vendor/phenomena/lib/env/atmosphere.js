/**
 * lib/env/atmosphere.js — physically based sky (Hillaire 2020). Four small LUTs, recomputed in well under a millisecond:
 *   transmittance (256x64), multiple scattering (32x32), sky view (256x256), aerial perspective (48x64x32, direction x distance).
 * Unlike the original, the aerial volume is indexed by *direction* and distance instead of screen froxels, so it also works for reflections,
 * secondary rays and env bakes. World units are metres, +Y up; internally kilometres.
 */
import { registerChunk } from '../../core/wgsl/index.js';

const FIELDS = {
  sunDir: 'vec3f', sunAngle: 'f32', sunE: 'vec3f', rg: 'f32', rayS: 'vec3f', rt: 'f32', ozone: 'vec3f', rayH: 'f32', ground: 'vec3f', eyeH: 'f32',
  mieS: 'f32', mieA: 'f32', mieG: 'f32', mieH: 'f32', maxDist: 'f32', baseH: 'f32', skyGain: 'f32', pad0: 'f32',
};
const TR = [256, 64], MS = [32, 32], SV = [256, 256], AP = [48, 64, 32];

/** Shared by the LUT kernels and by user shaders. Everything here is scalar (altitude, cosine), which keeps metre precision on a 6360 km sphere. */
const common = /* wgsl */`
struct AtmoU {
${Object.entries(FIELDS).map(([k, t]) => `  ${k}: ${t},`).join('\n')}
}
const ATM_PI = 3.14159265359;
// Altitude (km) after t km along a ray starting at altitude h with zenith cosine mu. Written to avoid subtracting two huge radii.
fn atmAlt(h: f32, mu: f32, t: f32) -> f32 { let rg = skyU.rg; let x = h * (2.0 * rg + h) + t * (2.0 * (rg + h) * mu + t); return x / (sqrt(max(rg * rg + x, 0.0)) + rg); }
// Distance to the ground sphere, or -1.
fn atmHitGround(h: f32, mu: f32) -> f32 { let b = (skyU.rg + h) * mu; let c = h * (2.0 * skyU.rg + h); let q = b * b - c; if (q < 0.0 || b >= 0.0) { return -1.0; } return c / (-b + sqrt(q)); }
fn atmHitTop(h: f32, mu: f32) -> f32 { let r = skyU.rg + h; let b = r * mu; let c = (r - skyU.rt) * (r + skyU.rt); return max(-b + sqrt(max(b * b - c, 0.0)), 0.0); }
// Cosine of the geometric horizon seen from altitude h (always <= 0).
fn atmHorizon(h: f32) -> f32 { return -sqrt(max(h * (2.0 * skyU.rg + h), 0.0)) / (skyU.rg + h); }
fn atmTransUv(h: f32, mu: f32) -> vec2f { let H = sqrt((skyU.rt - skyU.rg) * (skyU.rt + skyU.rg)); let rho = sqrt(max(h * (2.0 * skyU.rg + h), 0.0)); let d = atmHitTop(h, mu); let dMin = skyU.rt - skyU.rg - h; let dMax = rho + H; return vec2f((d - dMin) / (dMax - dMin), rho / H); }
fn atmPhaseR(c: f32) -> f32 { return 0.0596831 * (1.0 + c * c); }
// Cornette-Shanks
fn atmPhaseM(c: f32) -> f32 { let g = skyU.mieG; let g2 = g * g; return 0.119366 * (1.0 - g2) * (1.0 + c * c) / ((2.0 + g2) * pow(max(1.0 + g2 - 2.0 * g * c, 1e-5), 1.5)); }
// Sky-view parametrisation: square-root spacing around the horizon and around the sun azimuth.
fn atmViewUv(h: f32, d: vec3f) -> vec2f {
  let zh = acos(clamp(atmHorizon(h), -1.0, 1.0)); let z = acos(clamp(d.y, -1.0, 1.0)); var v: f32;
  if (z < zh) { v = 0.5 - 0.5 * sqrt(max(1.0 - z / zh, 0.0)); } else { v = 0.5 + 0.5 * sqrt(clamp((z - zh) / max(ATM_PI - zh, 1e-4), 0.0, 1.0)); }
  let a = d.xz / max(length(d.xz), 1e-6); let ls = length(skyU.sunDir.xz); let s = select(vec2f(1.0, 0.0), skyU.sunDir.xz / max(ls, 1e-6), ls > 1e-5);
  return vec2f(sqrt(clamp(0.5 - 0.5 * dot(a, s), 0.0, 1.0)), v);
}
`;

const lutCode = /* wgsl */`
${common}
@group(0) @binding(0) var<uniform> skyU: AtmoU;
@group(0) @binding(1) var lutT: texture_2d<f32>;
@group(0) @binding(2) var lutM: texture_2d<f32>;
@group(0) @binding(3) var smp: sampler;
@group(0) @binding(4) var dst: texture_storage_2d<rgba16float, write>;
@group(0) @binding(5) var dstL: texture_storage_3d<rgba16float, write>;
@group(0) @binding(6) var dstT: texture_storage_3d<rgba16float, write>;
struct Med { sR: vec3f, sM: f32, ext: vec3f }
fn medium(h: f32) -> Med { let r = exp(-h / skyU.rayH); let m = exp(-h / skyU.mieH); let o = max(0.0, 1.0 - abs(h - 25.0) / 15.0); let sR = skyU.rayS * r; let sM = skyU.mieS * m; return Med(sR, sM, sR + (skyU.mieS + skyU.mieA) * m + skyU.ozone * o); }
fn sunT(h: f32, mu: f32) -> vec3f { let hz = atmHorizon(h); let vis = smoothstep(-skyU.sunAngle, skyU.sunAngle, mu - hz); return textureSampleLevel(lutT, smp, atmTransUv(h, max(mu, hz)), 0.0).rgb * vis; }
fn multi(h: f32, mu: f32) -> vec3f { let u = vec2f(mu * 0.5 + 0.5, h / (skyU.rt - skyU.rg)); return textureSampleLevel(lutM, smp, (clamp(u, vec2f(0.0), vec2f(1.0)) * 31.0 + 0.5) / 32.0, 0.0).rgb; }
@compute @workgroup_size(8,8) fn transmittance(@builtin(global_invocation_id) i: vec3u) {
  let uv = vec2f(i.xy) / vec2f(${TR[0] - 1}.0, ${TR[1] - 1}.0); let H = sqrt((skyU.rt - skyU.rg) * (skyU.rt + skyU.rg)); let rho = H * uv.y; let h = rho * rho / (sqrt(rho * rho + skyU.rg * skyU.rg) + skyU.rg);
  let dMin = skyU.rt - skyU.rg - h; let d = mix(dMin, rho + H, uv.x); let mu = clamp(select((H * H - rho * rho - d * d) / (2.0 * (skyU.rg + h) * d), 1.0, d < 1e-4), -1.0, 1.0);
  var od = vec3f(0.0); let N = 64; for (var k = 0; k < N; k++) { od += medium(max(atmAlt(h, mu, d * (f32(k) + 0.5) / f32(N)), 0.0)).ext; } textureStore(dst, i.xy, vec4f(exp(-od * d / f32(N)), 1.0));
}
@compute @workgroup_size(8,8) fn multiscatter(@builtin(global_invocation_id) i: vec3u) {
  let uv = vec2f(i.xy) / 31.0; let muS = uv.x * 2.0 - 1.0; let h = max(uv.y * (skyU.rt - skyU.rg), 0.002); let sun = vec3f(sqrt(max(1.0 - muS * muS, 0.0)), muS, 0.0); var L = vec3f(0.0); var F = vec3f(0.0);
  for (var k = 0; k < 128; k++) {
    let z = 1.0 - (2.0 * f32(k) + 1.0) / 128.0; let r = sqrt(1.0 - z * z); let a = f32(k) * 2.39996323; let d = vec3f(r * cos(a), z, r * sin(a));
    let g = atmHitGround(h, d.y); let tm = select(atmHitTop(h, d.y), g, g > 0.0); let cvs = dot(d, sun); var T = vec3f(1.0); let N = 24; let dt = tm / f32(N);
    for (var j = 0; j < N; j++) { let t = (f32(j) + 0.5) * dt; let hh = max(atmAlt(h, d.y, t), 0.0); let m = medium(hh); let s = m.sR + m.sM; let st = exp(-m.ext * dt); let ms = clamp(((skyU.rg + h) * muS + t * cvs) / (skyU.rg + hh), -1.0, 1.0);
      let w = T * (1.0 - st) / max(m.ext, vec3f(1e-7)); L += w * s * sunT(hh, ms) * 0.0795775; F += w * s; T *= st; }
    if (g > 0.0) { let ms = clamp(((skyU.rg + h) * muS + tm * cvs) / skyU.rg, -1.0, 1.0); L += T * sunT(0.0, ms) * max(ms, 0.0) * skyU.ground / ATM_PI; }
  }
  textureStore(dst, i.xy, vec4f(L / 128.0 / (1.0 - F / 128.0), 1.0));
}
struct Acc { L: vec3f, T: vec3f }
fn stepRay(a: Acc, h: f32, d: vec3f, t: f32, dt: f32) -> Acc {
  let hh = max(atmAlt(h, d.y, t), 0.0); let m = medium(hh); let c = dot(d, skyU.sunDir); let ms = clamp(((skyU.rg + h) * skyU.sunDir.y + t * c) / (skyU.rg + hh), -1.0, 1.0);
  let S = sunT(hh, ms) * (m.sR * atmPhaseR(c) + m.sM * atmPhaseM(c)) + multi(hh, ms) * (m.sR + m.sM); let st = exp(-m.ext * dt);
  return Acc(a.L + a.T * S * (1.0 - st) / max(m.ext, vec3f(1e-7)), a.T * st);
}
@compute @workgroup_size(8,8) fn skyview(@builtin(global_invocation_id) i: vec3u) {
  let uv = vec2f(i.xy) / vec2f(${SV[0] - 1}.0, ${SV[1] - 1}.0); let h = skyU.eyeH; let zh = acos(atmHorizon(h)); var z: f32;
  if (i.y < ${SV[1] / 2}u) { let q = 1.0 - f32(i.y) / ${SV[1] / 2 - 1}.0; z = zh * (1.0 - q * q); } else { let q = (f32(i.y) - ${SV[1] / 2}.0) / ${SV[1] / 2 - 1}.0; z = zh + (ATM_PI - zh) * q * q; }
  let ca = 1.0 - 2.0 * uv.x * uv.x; let ls = length(skyU.sunDir.xz); let s = select(vec2f(1.0, 0.0), skyU.sunDir.xz / max(ls, 1e-6), ls > 1e-5); let a = s * ca + vec2f(-s.y, s.x) * sqrt(max(1.0 - ca * ca, 0.0)); let d = vec3f(a.x * sin(z), cos(z), a.y * sin(z));
  var tm = atmHitTop(h, d.y); let below = i.y >= ${SV[1] / 2}u; var g = -1.0; if (below) { g = atmHitGround(h, min(d.y, atmHorizon(h) - 1e-6)); if (g > 0.0) { tm = g; } }
  var acc = Acc(vec3f(0.0), vec3f(1.0)); let N = 64; var t0 = 0.0; for (var k = 0; k < N; k++) { let f = (f32(k) + 1.0) / f32(N); let t1 = tm * f * f; acc = stepRay(acc, h, d, 0.5 * (t0 + t1), t1 - t0); t0 = t1; }
  if (g > 0.0) { let ms = clamp(((skyU.rg + h) * skyU.sunDir.y + tm * dot(d, skyU.sunDir)) / skyU.rg, -1.0, 1.0); acc.L += acc.T * skyU.ground / ATM_PI * (sunT(0.0, ms) * max(ms, 0.0) + multi(0.0, ms) * ATM_PI); }
  textureStore(dst, i.xy, vec4f(acc.L, 1.0));
}
@compute @workgroup_size(8,8) fn aerial(@builtin(global_invocation_id) i: vec3u) {
  let uv = vec2f(i.xy) / vec2f(${AP[0] - 1}.0, ${AP[1] - 1}.0); let h = skyU.eyeH; let zh = acos(atmHorizon(h)); var z: f32; if (uv.y < 0.5) { let q = 1.0 - 2.0 * uv.y; z = zh * (1.0 - q * q); } else { let q = 2.0 * uv.y - 1.0; z = zh + (ATM_PI - zh) * q * q; }
  let ca = 1.0 - 2.0 * uv.x * uv.x; let ls = length(skyU.sunDir.xz); let s = select(vec2f(1.0, 0.0), skyU.sunDir.xz / max(ls, 1e-6), ls > 1e-5); let a = s * ca + vec2f(-s.y, s.x) * sqrt(max(1.0 - ca * ca, 0.0)); let d = vec3f(a.x * sin(z), cos(z), a.y * sin(z));
  var acc = Acc(vec3f(0.0), vec3f(1.0)); var t0 = 0.0;
  for (var k = 0u; k < ${AP[2]}u; k++) { let w = (f32(k) + 0.5) / ${AP[2]}.0; let t1 = skyU.maxDist * w * w; let dt = (t1 - t0) / 4.0; for (var j = 0; j < 4; j++) { acc = stepRay(acc, h, d, t0 + (f32(j) + 0.5) * dt, dt); } t0 = t1; textureStore(dstL, vec3u(i.xy, k), vec4f(acc.L, 1.0)); textureStore(dstT, vec3u(i.xy, k), vec4f(acc.T, 1.0)); }
}
`;

/** WGSL for user shaders; bindings live in `group`, starting at `binding`. Registered as `#include <sky>` with group 2, binding 0..6. */
export const skyWGSL = (group = 2, binding = 0) => /* wgsl */`
#include <hash>
${common}
@group(${group}) @binding(${binding}) var<uniform> skyU: AtmoU;
@group(${group}) @binding(${binding + 1}) var skySmp: sampler;
@group(${group}) @binding(${binding + 2}) var skyLutT: texture_2d<f32>;
@group(${group}) @binding(${binding + 3}) var skyLutV: texture_2d<f32>;
@group(${group}) @binding(${binding + 4}) var skyAerL: texture_3d<f32>;
@group(${group}) @binding(${binding + 5}) var skyAerT: texture_3d<f32>;
fn skyAltitude(p: vec3f) -> f32 { return max(p.y * 0.001 + skyU.baseH, 0.0005); }
// Radiance of the sky (and of the lit ground below the horizon) in direction d, without the sun disk.
fn skyRadiance(d: vec3f) -> vec3f {
  let uv = atmViewUv(skyU.eyeH, d); let V = ${SV[1]}.0; let hv = V * 0.5; var y: f32; if (uv.y < 0.5) { y = uv.y * 2.0 * (hv - 1.0) + 0.5; } else { y = (uv.y - 0.5) * 2.0 * (hv - 1.0) + hv + 0.5; }
  return textureSampleLevel(skyLutV, skySmp, vec2f((uv.x * ${SV[0] - 1}.0 + 0.5) / ${SV[0]}.0, y / V), 0.0).rgb * skyU.sunE * skyU.skyGain;
}
fn skyLutT_at(h: f32, mu: f32) -> vec3f { return textureSampleLevel(skyLutT, skySmp, (atmTransUv(h, mu) * vec2f(${TR[0] - 1}.0, ${TR[1] - 1}.0) + 0.5) / vec2f(${TR[0]}.0, ${TR[1]}.0), 0.0).rgb; }
// Atmospheric transmittance from world position p to space along d (0 when the planet blocks it; penumbra = sun size).
fn skyTransmittance(p: vec3f, d: vec3f) -> vec3f { let h = skyAltitude(p); let hz = atmHorizon(h); return skyLutT_at(h, max(d.y, hz)) * smoothstep(-skyU.sunAngle, skyU.sunAngle, d.y - hz); }
// Irradiance of the direct sun on a surface facing it at world position p. Multiply by n.l and albedo/PI.
fn skySunLight(p: vec3f) -> vec3f { return skyU.sunE * skyTransmittance(p, skyU.sunDir); }
fn skySunDir() -> vec3f { return skyU.sunDir; }
// Radiance of the sun disk with limb darkening. Up to 1.5e5 * sun irradiance/10: clamp before writing to rgba16float.
fn skySunDisk(p: vec3f, d: vec3f) -> vec3f { let s = length(cross(d, skyU.sunDir)); let a = skyU.sunAngle; if (dot(d, skyU.sunDir) <= 0.0 || s > a * 1.04) { return vec3f(0.0); } let x = min(s / a, 1.0); let m = sqrt(max(1.0 - x * x, 0.0)); let limb = pow(vec3f(max(m, 1e-3)), vec3f(0.397, 0.503, 0.652)); let norm = vec3f(1.1985, 1.2515, 1.326);
  let h = skyAltitude(p); let T = skyLutT_at(h, max(d.y, atmHorizon(h))) * step(atmHorizon(h), d.y); return skyU.sunE * T * limb * norm * smoothstep(1.04, 0.96, s / a) / (ATM_PI * a * a); }
struct SkyAerial { inscatter: vec3f, transmittance: vec3f }
// Aerial perspective between the camera altitude and a point \`dist\` metres away along d: c = c * a.transmittance + a.inscatter
fn skyAerial(d: vec3f, dist: f32) -> SkyAerial {
  let uv = atmViewUv(skyU.eyeH, d); let w = sqrt(clamp(dist * 0.001 / skyU.maxDist, 0.0, 1.0)); let q = vec3f((uv * vec2f(${AP[0] - 1}.0, ${AP[1] - 1}.0) + 0.5) / vec2f(${AP[0]}.0, ${AP[1]}.0), w); let k = min(w * ${AP[2]}.0 / 0.5, 1.0); let f = k * k;
  return SkyAerial(textureSampleLevel(skyAerL, skySmp, q, 0.0).rgb * f * skyU.sunE * skyU.skyGain, mix(vec3f(1.0), textureSampleLevel(skyAerT, skySmp, q, 0.0).rgb, f));
}
// Night sky: stars with a power-law brightness distribution, dimmed and reddened by the air. pixelAngle = 2 tanHalfFov / resolution.y (radians per pixel).
// Flux-conserving: each star is a Gaussian of about one pixel, so brightness on screen follows the focal length as in a photograph and nothing flickers.
fn skyStars(d: vec3f, pixelAngle: f32) -> vec3f {
  let a = abs(d); var q: vec2f; var m: f32; var fc = 0; if (a.x >= max(a.y, a.z)) { q = d.yz; m = d.x; } else if (a.y >= a.z) { q = d.xz; m = d.y; fc = 1; } else { q = d.xy; m = d.z; fc = 2; } if (m < 0.0) { fc += 3; } q = q / abs(m);
  let sg = clamp(pixelAngle * 0.55, 1e-5, 0.003); var L = vec3f(0.0);
  for (var k = 0; k < 3; k++) { let n = array<f32, 3>(18.0, 47.0, 118.0)[k]; let g = (q * 0.5 + 0.5) * n; let i = vec2i(floor(g)); let h = hash33(vec3i(i, fc * 7 + k * 53 + 11)); let h2 = hash33(vec3i(i, fc * 7 + k * 53 + 511)); let c = ((vec2f(i) + 0.15 + 0.7 * h.xy) / n) * 2.0 - 1.0;
    var sd: vec3f; let sm = sign(m); if (fc % 3 == 0) { sd = vec3f(sm, c); } else if (fc % 3 == 1) { sd = vec3f(c.x, sm, c.y); } else { sd = vec3f(c, sm); } let r = length(cross(d, normalize(sd))); if (r > sg * 4.0 || h2.y > 0.72) { continue; }
    let flux = array<f32, 3>(2.4e-7, 6.0e-8, 1.6e-8)[k] * min(pow(max(h.z, 1e-3), -0.667), 14.0); let col = mix(vec3f(1.0, 0.72, 0.48), vec3f(0.72, 0.84, 1.15), smoothstep(0.05, 0.75, h2.x)); L += col * (flux / (6.2831853 * sg * sg) * exp(-0.5 * r * r / (sg * sg))); }
  return L * skyTransmittance(vec3f(0.0, skyU.eyeH * 1000.0 - skyU.baseH * 1000.0, 0.0), d);
}
// Sky + sun disk: a complete background.
fn skyColor(p: vec3f, d: vec3f) -> vec3f { return skyRadiance(d) + min(skySunDisk(p, d), vec3f(3e4)); }
`;
registerChunk('sky', skyWGSL());

const rad = Math.PI / 180;
// Rayleigh scattering and ozone absorption (1/km) at about 635, 540, 455 nm, close to the dominant wavelengths of the linear sRGB primaries.
// The usual 680/550/440 nm triple samples ozone off its 600 nm peak in red, which turns twilight purple instead of blue.
const RAY = [7.6e-3, 14.6e-3, 28.9e-3], OZO = [1.95e-3, 1.75e-3, 0.13e-3];
export const ATMOSPHERE_DEFAULTS = {
  sunElevation: 30, sunAzimuth: 0,        // degrees; azimuth 0 = +Z, 90 = +X (same convention as orbit())
  sunIrradiance: [10, 10, 10],            // at the top of the atmosphere. A sunlit white wall at noon is then about 2.7
  sunAngle: 0.268,                        // angular radius in degrees
  altitude: 0,                            // ground altitude of world y = 0, metres above sea level
  eyeHeight: 2,                           // camera height, metres above y = 0. Drives the sky view and aerial LUTs
  turbidity: 1,                           // aerosol multiplier: 0.3 alpine, 1 clear, 4 hazy, 10 smog
  rayleigh: 1, ozone: 1, mieG: 0.8, mieAbsorption: 0.11, mieHeight: 1.2,
  groundAlbedo: [0.12, 0.11, 0.1], aerialDistance: 120000, skyGain: 1,
};

/** Exposure in stops that keeps a landscape under this sky at mid grey (sunIrradiance 10). Camera-like: twilight still reads darker than noon. */
export function skyExposure(sunElevation) { const k = [[-8, 7.4], [-5.5, 6], [-3, 3.1], [0, 1.45], [3, 0.55], [8, -0.35], [20, -1.15], [45, -1.6]]; let i = 0; while (i < k.length - 2 && sunElevation > k[i + 1][0]) i++; const t = Math.min(1, Math.max(0, (sunElevation - k[i][0]) / (k[i + 1][0] - k[i][0]))); return k[i][1] + (k[i + 1][1] - k[i][1]) * t; }

/** Sky model. `set()` parameters, `update()` records the LUT passes, spread `binds` into any draw whose shader includes <sky>. */
export class Atmosphere {
  constructor(gpu, params = {}) {
    this.gpu = gpu; this.params = { ...ATMOSPHERE_DEFAULTS }; const f16 = (size, label) => gpu.texture({ size, format: 'rgba16float', label });
    this.u = gpu.uniforms('AtmoU', FIELDS); this.lutT = f16(TR, 'sky-T'); this.lutM = f16(MS, 'sky-MS'); this.lutV = f16(SV, 'sky-view'); this.aerL = f16(AP, 'sky-aerial-L'); this.aerT = f16(AP, 'sky-aerial-T');
    this.k = Object.fromEntries(['transmittance', 'multiscatter', 'skyview', 'aerial'].map((entry) => [entry, gpu.kernel({ code: lutCode, entry, label: 'sky-' + entry })]));
    this.binds = { skyU: this.u, skySmp: gpu.samplers.linear, skyLutT: this.lutT, skyLutV: this.lutV, skyAerL: this.aerL, skyAerT: this.aerT }; this.set(params);
  }
  set(params) {
    const p = Object.assign(this.params, params), e = p.sunElevation * rad, a = p.sunAzimuth * rad; if (typeof p.sunIrradiance === 'number') p.sunIrradiance = [p.sunIrradiance, p.sunIrradiance, p.sunIrradiance];
    this.sunDir = [Math.cos(e) * Math.sin(a), Math.sin(e), Math.cos(e) * Math.cos(a)];
    this.u.set({ sunDir: this.sunDir, sunAngle: p.sunAngle * rad, sunE: p.sunIrradiance, rg: 6360, rt: 6460, rayS: RAY.map((x) => x * p.rayleigh), rayH: 8, ozone: OZO.map((x) => x * p.ozone), ground: p.groundAlbedo,
      eyeH: Math.max((p.altitude + p.eyeHeight) / 1000, 0.0005), baseH: p.altitude / 1000, mieS: 3.996e-3 * p.turbidity, mieA: 3.996e-3 * p.turbidity * p.mieAbsorption, mieG: p.mieG, mieH: p.mieHeight, maxDist: p.aerialDistance / 1000, skyGain: p.skyGain });
    return this;
  }
  /** Optionally set parameters, then record all LUT passes. Call before the draws of the frame that use them. */
  update(params) {
    if (params) this.set(params); const b = { skyU: this.u, lutT: this.lutT, lutM: this.lutM, smp: this.gpu.samplers.linear };
    this.k.transmittance.over({ ...b, dst: this.lutT }, TR); this.k.multiscatter.over({ ...b, dst: this.lutM }, MS); this.k.skyview.over({ ...b, dst: this.lutV }, SV); this.k.aerial.over({ ...b, dstL: this.aerL, dstT: this.aerT }, AP[0], AP[1]); return this;
  }
  /** CPU evaluation of the direct sun: { dir, irradiance:[r,g,b] } at `height` metres above y = 0. */
  sunLight(height = 0) { return Atmosphere.sunLightOf(this.params, height); }
  /** Same without a GPU: any subset of the parameters. */
  static sunLightOf(params, height = 0) {
    const p = { ...ATMOSPHERE_DEFAULTS, ...params }, E = [].concat(p.sunIrradiance), el = p.sunElevation * rad, az = p.sunAzimuth * rad, dir = [Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)];
    const rg = 6360, h = Math.max((p.altitude + height) / 1000, 0.0005), mu = dir[1], r = rg + h, hz = -Math.sqrt(h * (2 * rg + h)) / r, s = p.sunAngle * rad, x = Math.min(1, Math.max(0, (mu - hz + s) / (2 * s))), vis = x * x * (3 - 2 * x), m = Math.max(mu, hz);
    const d = -r * m + Math.sqrt(Math.max(r * r * m * m - r * r + 6460 * 6460, 0)), od = [0, 0, 0], N = 256;
    for (let i = 0; i < N; i++) { const t = d * (i + 0.5) / N, y = Math.max(0, Math.sqrt(r * r + 2 * r * m * t + t * t) - rg), R = Math.exp(-y / 8) * p.rayleigh, M = Math.exp(-y / p.mieHeight) * 3.996e-3 * p.turbidity * (1 + p.mieAbsorption), O = Math.max(0, 1 - Math.abs(y - 25) / 15) * p.ozone; for (let c = 0; c < 3; c++) od[c] += (RAY[c] * R + OZO[c] * O + M) * d / N; }
    return { dir, irradiance: od.map((o, c) => E[c % E.length] * Math.exp(-o) * vis) };
  }
  destroy() { for (const t of [this.lutT, this.lutM, this.lutV, this.aerL, this.aerT, this.u]) t.destroy(); }
}
