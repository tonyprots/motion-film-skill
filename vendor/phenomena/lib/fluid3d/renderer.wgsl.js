/** WGSL for the volume renderer. MARCH is a library usable from any shader (see VolumeRenderer.wgsl). */
export const VOL_FIELDS = {
  boxMin: 'vec3f', extinction: 'f32', boxMax: 'vec3f', voxel: 'f32', size: 'vec3f', stepScale: 'f32', albedo: 'vec3f', maxSteps: 'u32', shadowTint: 'vec3f', shadowScale: 'f32',
  skyTop: 'vec3f', nLights: 'u32', skyBottom: 'vec3f', octaves: 'u32', skyHorizon: 'vec3f', indirect: 'f32',
  g1: 'f32', g2: 'f32', lobe: 'f32', msA: 'f32', msB: 'f32', msC: 'f32', cubic: 'u32', shadowDetail: 'u32',
  fire: 'f32', fireRef: 'f32', fireOpacity: 'f32', fireSoot: 'f32', fireStart: 'f32', fireFull: 'f32', ambientK: 'f32', advance: 'f32',
  fadeLo: 'vec3f', detailErode: 'f32', fadeHi: 'vec3f', detailWarp: 'f32', detailW: 'vec2f', detailScale: 'f32', detailContrast: 'f32', detailOff0: 'vec3f', sharpen: 'f32', detailOff1: 'vec3f', fluenceScale: 'f32',
  fireChroma: 'f32', lightPos: 'vec4f[4]', lightColor: 'vec4f[4]',
};
export const STRUCTS = (o) => /* wgsl */`
#include <noise>
#include <color>
#include <phase>
${o.volStruct}
${o.userStruct}
struct Medium { scatter: vec3f, extinction: f32, emission: vec3f }
`;
/** density/temperature/fuel/extra -> optical properties per metre */
export const MATERIAL = (o) => `${o.common || ''}\n` + (o.material || /* wgsl */`
fn volMaterial(p: vec3f, s: vec4f) -> Medium { return volDefaultMaterial(s); }`) + /* wgsl */`
fn volDefaultMaterial(s: vec4f) -> Medium { var m: Medium; let k = max(s.x, 0.0) * vol.extinction; m.extinction = k; m.scatter = k * vol.albedo; m.emission = vec3f(0.0);
  if (vol.fire > 0.0 && s.y > vol.fireStart * 0.5) { let hot = smoothstep(vol.fireStart, vol.fireFull, s.y); let a = vol.fireOpacity * hot; m.extinction += a; let K = s.y + vol.ambientK; let br = K / vol.fireRef; m.emission = blackbody(K * vol.fireChroma) * br * br * br * br * vol.fire * (a + k * vol.fireSoot * hot); }
  return m; }
` + (o.sky || /* wgsl */`
fn volSky(d: vec3f) -> vec3f { return select(mix(vol.skyHorizon, vol.skyBottom, smoothstep(0.0, 0.35, -d.y)), mix(vol.skyHorizon, vol.skyTop, smoothstep(0.0, 0.7, d.y)), d.y > 0.0); }`) + '\n';

const VELAT = /* wgsl */`
fn velAt(x: vec3f) -> vec3f { let d = 1.0 / (vol.size + 1.0); let c = clamp(x, vec3f(0.5), vol.size - 0.5); let f = c + 0.5; return vec3f(textureSampleLevel(vel, smp, vec3f(f.x, c.y, c.z) * d, 0.0).x, textureSampleLevel(vel, smp, vec3f(c.x, f.y, c.z) * d, 0.0).y, textureSampleLevel(vel, smp, vec3f(c.x, c.y, f.z) * d, 0.0).z); }`;
/** Resample the simulation: advance along the flow for sub-step motion, sharpen for the B-spline, fade open faces. */
export const PACK = (o) => STRUCTS(o) + /* wgsl */`
@group(0) @binding(0) var<uniform> vol: Vol; @group(0) @binding(1) var smp: sampler; @group(0) @binding(2) var field: texture_3d<f32>; @group(0) @binding(3) var vel: texture_3d<f32>; @group(0) @binding(4) var dst: texture_storage_3d<rgba16float, write>;
${VELAT}
fn S(x: vec3f) -> vec4f { return textureSampleLevel(field, smp, x / vol.size, 0.0); }
@compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) g: vec3u) {
  if (any(vec3f(g) >= vol.size)) { return; } let c = vec3f(g) + 0.5; var x = c; if (vol.advance > 0.0) { let k = vol.advance / vol.voxel; x = c - velAt(c - 0.5 * k * velAt(c)) * k; }
  let s = S(x); var r = s;
  if (vol.sharpen > 0.0) { let a = S(x + vec3f(1,0,0)); let b = S(x - vec3f(1,0,0)); let d = S(x + vec3f(0,1,0)); let e = S(x - vec3f(0,1,0)); let f = S(x + vec3f(0,0,1)); let h = S(x - vec3f(0,0,1));
    // inverse of the cubic B-spline's smoothing (first order), limited so it cannot ring into negative or invent new maxima by much
    r = s - (a + b + d + e + f + h - 6.0 * s) * (vol.sharpen / 6.0); let lo = min(min(min(a, b), min(d, e)), min(min(f, h), s)); let hi = max(max(max(a, b), max(d, e)), max(max(f, h), s)); r = clamp(r, lo - (s - lo) * 0.25, hi + (hi - s) * 0.25 + (hi - lo) * 0.1); }
  let lo = select(vec3f(1.0), smoothstep(vec3f(0.0), vol.fadeLo, c - 0.5), vol.fadeLo > vec3f(0.0)); let hi = select(vec3f(1.0), smoothstep(vec3f(0.0), vol.fadeHi, vol.size - c - 0.5), vol.fadeHi > vec3f(0.0)); let k = lo.x * lo.y * lo.z * hi.x * hi.y * hi.z;
  textureStore(dst, g, vec4f(max(r.xyz, vec3f(0.0)) * k, r.w)); }
`;
/** Carry the noise displacement fields along with the sub-step advance, so detail and density move together. */
export const DISPLACE = (o) => STRUCTS(o) + /* wgsl */`
@group(0) @binding(0) var<uniform> vol: Vol; @group(0) @binding(1) var smp: sampler; @group(0) @binding(2) var vel: texture_3d<f32>; @group(0) @binding(3) var a: texture_3d<f32>; @group(0) @binding(4) var b: texture_3d<f32>; @group(0) @binding(5) var oa: texture_storage_3d<rgba16float, write>; @group(0) @binding(6) var ob: texture_storage_3d<rgba16float, write>;
${VELAT}
@compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) g: vec3u) { let n = textureDimensions(oa); if (any(g >= n)) { return; } let c = (vec3f(g) + 0.5) / vec3f(n) * vol.size; let k = vol.advance / vol.voxel; let d = -velAt(c - 0.5 * k * velAt(c)) * k; let u = (c + d) / vol.size; let s = vec4f(d * vol.voxel, 0.0);
  textureStore(oa, g, textureSampleLevel(a, smp, u, 0.0) + s); textureStore(ob, g, textureSampleLevel(b, smp, u, 0.0) + s); }
`;
export const OCCUPANCY = /* wgsl */`
@group(0) @binding(0) var src: texture_3d<f32>; @group(0) @binding(1) var dst: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) g: vec3u) { if (any(g >= textureDimensions(dst))) { return; } let n = vec3i(textureDimensions(src)); var m = vec4f(0.0);
  for (var z = -2; z < 10; z++) { for (var y = -2; y < 10; y++) { for (var x = -2; x < 10; x++) { m = max(m, abs(textureLoad(src, clamp(vec3i(g) * 8 + vec3i(x, y, z), vec3i(0), n - 1), 0))); } } } textureStore(dst, g, m); }
`;
/** Low-resolution optical properties. */
export const MEDIUM = (o) => STRUCTS(o) + /* wgsl */`
@group(0) @binding(0) var<uniform> vol: Vol; @group(0) @binding(1) var<uniform> volUser: VolUser; @group(0) @binding(2) var smp: sampler; @group(0) @binding(3) var volTex: texture_3d<f32>; @group(0) @binding(4) var outS: texture_storage_3d<rgba16float, write>; @group(0) @binding(5) var outE: texture_storage_3d<rgba16float, write>;
${o.resources || ''}
${MATERIAL(o)}
@compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) g: vec3u) { let n = textureDimensions(outS); if (any(g >= n)) { return; } var s = vec4f(0.0); var e = vec3f(0.0);
  for (var k = 0; k < 8; k++) { let u = (vec3f(g) + 0.25 + 0.5 * vec3f(f32(k & 1), f32((k >> 1) & 1), f32(k >> 2))) / vec3f(n); let m = volMaterial(mix(vol.boxMin, vol.boxMax, u), textureSampleLevel(volTex, smp, u, 0.0)); s += vec4f(m.scatter, m.extinction); e += m.emission; }
  textureStore(outS, g, s * 0.125); textureStore(outE, g, vec4f(e * 0.125, 1.0)); }
`;
const LIGHTDIR = /* wgsl */`
fn volLightDir(i: u32, p: vec3f) -> vec4f { let l = vol.lightPos[i]; if (l.w < 0.5) { return vec4f(l.xyz, 1e9); } let d = l.xyz - p; let r = max(length(d), 1e-4); return vec4f(d / r, r); }
fn volBoxExit(p: vec3f, d: vec3f) -> f32 { let q = select(d, vec3f(1e-7), abs(d) < vec3f(1e-7)); let t = max((vol.boxMin - p) / q, (vol.boxMax - p) / q); return min(t.x, min(t.y, t.z)); }
`;
/** Optical depth towards up to four lights, one per channel. */
export const SHADOW = (o) => STRUCTS(o) + /* wgsl */`
@group(0) @binding(0) var<uniform> vol: Vol; @group(0) @binding(1) var smp: sampler; @group(0) @binding(2) var med: texture_3d<f32>; @group(0) @binding(3) var dst: texture_storage_3d<rgba16float, write>;
${LIGHTDIR}
@compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) g: vec3u) { let n = textureDimensions(dst); if (any(g >= n)) { return; } let sz = vol.boxMax - vol.boxMin; let p = mix(vol.boxMin, vol.boxMax, (vec3f(g) + 0.5) / vec3f(n)); let cell = sz.x / f32(n.x); var od = vec4f(0.0);
  for (var i = 0u; i < vol.nLights; i++) { let l = volLightDir(i, p); let L = min(l.w, volBoxExit(p, l.xyz)); var t = 0.0; var s = 0.0; var ds = cell * 0.8;
    // steps grow with distance, and read coarser mips as they grow
    for (var k = 0; k < 96; k++) { let e = min(t + ds, L); let q = p + l.xyz * (0.5 * (t + e)); s += textureSampleLevel(med, smp, (q - vol.boxMin) / sz, max(log2(ds / cell), 0.0)).a * (e - t); t = e; if (t >= L || s > 40.0) { break; } ds = min(ds * 1.05, max(cell * 4.0, L / 60.0)); }
    od[i] = min(s, 100.0) * vol.shadowScale; }
  textureStore(dst, g, od); }
`;
/** Isotropic source radiance per metre: emission + in-scattered light (direct + previous bounce). */
export const INJECT = (o) => STRUCTS(o) + /* wgsl */`
@group(0) @binding(0) var<uniform> vol: Vol; @group(0) @binding(1) var smp: sampler; @group(0) @binding(2) var med: texture_3d<f32>; @group(0) @binding(3) var emi: texture_3d<f32>; @group(0) @binding(4) var shadow: texture_3d<f32>; @group(0) @binding(5) var prev: texture_3d<f32>; @group(0) @binding(6) var dst: texture_storage_3d<rgba16float, write>;
${LIGHTDIR}
@compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) g: vec3u) { let n = textureDimensions(dst); if (any(g >= n)) { return; } let u = (vec3f(g) + 0.5) / vec3f(n); let p = mix(vol.boxMin, vol.boxMax, u); let m = textureLoad(med, g, 0); let od = textureLoad(shadow, g, 0);
  var L = textureSampleLevel(prev, smp, u, 0.0).rgb; for (var i = 0u; i < vol.nLights; i++) { let l = volLightDir(i, p); let c = vol.lightColor[i]; L += c.rgb * select(1.0, 1.0 / (l.w * l.w + c.w * c.w), vol.lightPos[i].w > 0.5) * exp(-od[i] * vol.shadowTint) * 0.0795774715; }
  textureStore(dst, g, vec4f(textureLoad(emi, g, 0).rgb + m.rgb * L, m.a)); }
`;
/** Mean radiance by voxel cone tracing over the whole sphere; escaping cones see the sky. */
export const GATHER = (o) => STRUCTS(o) + /* wgsl */`
#include <sampling>
@group(0) @binding(0) var<uniform> vol: Vol; @group(0) @binding(1) var<uniform> volUser: VolUser; @group(0) @binding(2) var smp: sampler; @group(0) @binding(3) var src: texture_3d<f32>; @group(0) @binding(4) var dst: texture_storage_3d<rgba16float, write>;
override CONES: u32 = 32u;
${o.resources || ''}
${LIGHTDIR}
${MATERIAL(o)}
@compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) g: vec3u) { let n = textureDimensions(dst); if (any(g >= n)) { return; } let sz = vol.boxMax - vol.boxMin; let p = mix(vol.boxMin, vol.boxMax, (vec3f(g) + 0.5) / vec3f(n)); let h = sz.x / f32(textureDimensions(src).x); let c = 1.0 - 2.0 / f32(CONES); let tn = sqrt(1.0 - c * c) / c; var J = vec3f(0.0);
  for (var i = 0u; i < CONES; i++) { let d = fib(f32(i), f32(CONES)); let L = volBoxExit(p, d); var t = 0.0; var T = 1.0; var ds = h * 0.75;
    for (var k = 0; k < 48; k++) { let e = min(t + ds, L); let mid = 0.5 * (t + e); let s = textureSampleLevel(src, smp, (p + d * mid - vol.boxMin) / sz, max(log2(2.0 * tn * mid / h), 0.0)); let a = exp(-s.a * (e - t)); J += T * s.rgb * select((1.0 - a) / max(s.a, 1e-6), e - t, s.a * (e - t) < 1e-4); T *= a; t = e; if (t >= L || T < 0.003) { break; } ds = max(h * 0.75, t * tn * 0.8); }
    J += T * volSky(d); }
  textureStore(dst, g, vec4f(J / f32(CONES), 1.0)); }
`;
/** Tileable vector noise: xyz = three independent fields, w = billowy field in 0..1. */
export const DETAIL_NOISE = /* wgsl */`
#include <noise>
@group(0) @binding(0) var dst: texture_storage_3d<rgba16float, write>;
fn wrap(i: vec3i, n: i32) -> vec3i { return ((i % n) + n) % n; }
fn pn(x: vec3f, n: i32, seed: i32) -> f32 { let i = vec3i(floor(x)); let f = fract(x); let u = quintic(f); var r = 0.0;
  for (var k = 0; k < 8; k++) { let o = vec3i(k & 1, (k >> 1) & 1, k >> 2); let g = normalize(hash33(wrap(i + o, n) + vec3i(seed * 131, seed * 57, seed * 17)) * 2.0 - 1.0 + 1e-4); let w = mix(1.0 - u, u, vec3f(o)); r += w.x * w.y * w.z * dot(g, f - vec3f(o)); } return r * 1.5; }
fn f3(u: vec3f, s: i32) -> f32 { return pn(u * 5.0, 5, s) + 0.5 * pn(u * 10.0, 10, s + 1) + 0.25 * pn(u * 20.0, 20, s + 2); }
@compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) g: vec3u) { let u = (vec3f(g) + 0.5) / vec3f(textureDimensions(dst));
  let b = 1.0 - (abs(pn(u * 4.0, 4, 41)) + 0.5 * abs(pn(u * 8.0, 8, 42)) + 0.25 * abs(pn(u * 16.0, 16, 43))) * 1.5; textureStore(dst, g, vec4f(f3(u, 1), f3(u, 11), f3(u, 21), b)); }
`;

/** The march. Bindings are named vol*, so they never collide with yours. */
export const MARCH = (o, group, first) => { const usesExtra = !!o.material; let b = first; const B = () => `@group(${group}) @binding(${b++}) var`; return /* wgsl */`
${B()}<uniform> vol: Vol; ${B()}<uniform> volUser: VolUser; ${B()} volSmp: sampler; ${B()} volRep: sampler; ${B()} volTex: texture_3d<f32>; ${B()} volShadow: texture_3d<f32>; ${B()} volFluence: texture_3d<f32>; ${B()} volOcc: texture_3d<f32>; ${B()} volNoise: texture_3d<f32>; ${B()} volDA: texture_3d<f32>; ${B()} volDB: texture_3d<f32>;
${LIGHTDIR}
${MATERIAL(o)}
struct VolumeHit { radiance: vec3f, transmittance: f32, distance: f32 }
fn volUvw(p: vec3f) -> vec3f { return (p - vol.boxMin) / (vol.boxMax - vol.boxMin); }
// Tricubic B-spline from 8 trilinear fetches (Sigg and Hadwiger 2005). The volume was pre-sharpened, so this nearly interpolates.
fn volCubic(u: vec3f) -> vec4f { let x = u * vol.size - 0.5; let i = floor(x); let f = x - i; let f2 = f * f; let f3 = f2 * f; let w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0; let w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0; let w3 = f3 / 6.0; let w2 = 1.0 - w0 - w1 - w3;
  let g0 = w0 + w1; let g1 = w2 + w3; let a = (i - 0.5 + w1 / g0) / vol.size; let b = (i + 1.5 + w3 / g1) / vol.size; // texel centres are at +0.5
  let c00 = mix(textureSampleLevel(volTex, volSmp, vec3f(b.x, a.y, a.z), 0.0), textureSampleLevel(volTex, volSmp, a, 0.0), g0.x); let c10 = mix(textureSampleLevel(volTex, volSmp, vec3f(b.x, b.y, a.z), 0.0), textureSampleLevel(volTex, volSmp, vec3f(a.x, b.y, a.z), 0.0), g0.x);
  let c01 = mix(textureSampleLevel(volTex, volSmp, vec3f(b.x, a.y, b.z), 0.0), textureSampleLevel(volTex, volSmp, vec3f(a.x, a.y, b.z), 0.0), g0.x); let c11 = mix(textureSampleLevel(volTex, volSmp, b, 0.0), textureSampleLevel(volTex, volSmp, vec3f(a.x, b.y, b.z), 0.0), g0.x);
  return mix(mix(c11, c01, g0.y), mix(c10, c00, g0.y), g0.z); }
fn volNoiseAt(p: vec3f, u: vec3f) -> vec4f { let k = 1.0 / vol.detailScale; let a = (p + textureSampleLevel(volDA, volSmp, u, 0.0).xyz) * k * 0.2 + vol.detailOff0; let b = (p + textureSampleLevel(volDB, volSmp, u, 0.0).xyz) * k * 0.2 + vol.detailOff1; // the tile holds 5 features
  var r = vec4f(0.0); if (vol.detailW.x > 0.01) { r += vol.detailW.x * (textureSampleLevel(volNoise, volRep, a, 0.0) - vec4f(0.0, 0.0, 0.0, 0.405) + 0.4 * (textureSampleLevel(volNoise, volRep, a.yzx * 3.7, 0.0) - vec4f(0.0, 0.0, 0.0, 0.405))); }
  if (vol.detailW.y > 0.01) { r += vol.detailW.y * (textureSampleLevel(volNoise, volRep, b, 0.0) - vec4f(0.0, 0.0, 0.0, 0.405) + 0.4 * (textureSampleLevel(volNoise, volRep, b.yzx * 3.7, 0.0) - vec4f(0.0, 0.0, 0.0, 0.405))); }
  return r / sqrt(dot(vol.detailW, vol.detailW)); }
// Final field at a world position: density, temperature, fuel, extra (after detail).
fn volSampleField(p: vec3f) -> vec4f { let u = volUvw(p); if (any(u < vec3f(0.0)) || any(u > vec3f(1.0))) { return vec4f(0.0); } var q = u;
  if (vol.detailErode + vol.detailWarp <= 0.0) { if (vol.cubic == 1u) { return max(volCubic(u), vec4f(0.0, 0.0, 0.0, -1e9)); } return textureSampleLevel(volTex, volSmp, u, 0.0); }
  let c = textureSampleLevel(volTex, volSmp, u, 0.0); if (c.x + c.y * 0.001 < 1e-5) { return c; }
  let n = volNoiseAt(p, u); q = u + n.xyz * vol.detailWarp / (vol.boxMax - vol.boxMin); var s: vec4f; if (vol.cubic == 1u) { s = max(volCubic(q), vec4f(0.0, 0.0, 0.0, -1e9)); } else { s = textureSampleLevel(volTex, volSmp, q, 0.0); }
  let k = vol.detailErode; let body = s.x / (s.x + vol.detailContrast); // thin regions are carved, thick ones only modulated
  s.x *= max(0.0, 1.0 + k * n.w * mix(3.2, 1.0, body)) ; s.y *= max(0.0, 1.0 + 0.5 * k * n.w); return s; }
fn volShadowOD(p: vec3f, i: u32) -> f32 { return textureSampleLevel(volShadow, volSmp, volUvw(p), 0.0)[i]; }
// Transmittance from any world point (inside or outside the box) to light i. Use it to shadow your scene with the smoke.
fn volumeShadow(p: vec3f, i: u32) -> vec3f { let l = volLightDir(i, p); let q = select(l.xyz, vec3f(1e-7), abs(l.xyz) < vec3f(1e-7)); let a = (vol.boxMin - p) / q; let b = (vol.boxMax - p) / q; let lo = min(a, b); let hi = max(a, b); let t0 = max(max(lo.x, max(lo.y, lo.z)), 0.0); let t1 = min(hi.x, min(hi.y, hi.z)); if (t1 <= t0 || t0 > l.w) { return vec3f(1.0); } return exp(-volShadowOD(p + l.xyz * t0, i) * vol.shadowTint); }
// Mean radiance (fire + scattered light + sky) near a point; fades to the plain sky away from the box.
fn volumeAmbient(p: vec3f) -> vec3f { let c = clamp(p, vol.boxMin, vol.boxMax); let J = textureSampleLevel(volFluence, volSmp, volUvw(c), 0.0).rgb; let e = length(p - c) / (0.35 * length(vol.boxMax - vol.boxMin)); let w = 1.0 / ((1.0 + e) * (1.0 + e)); return max(mix(0.25 * (vol.skyTop + vol.skyBottom) + 0.5 * vol.skyHorizon, J, w), vec3f(0.0)); }
fn volPhaseOct(c: f32, od: f32) -> vec3f { var a = 1.0; var b = 1.0; var k = 1.0; var s = vec3f(0.0); for (var i = 0u; i < vol.octaves; i++) { s += b * exp(-od * a * vol.shadowTint) * phaseDual(c, vol.g1 * k, vol.g2 * k, vol.lobe); a *= vol.msA; b *= vol.msB; k *= vol.msC; } return s; }
// Radiance scattered towards the viewer per unit scattering coefficient. rd = ray direction.
fn volInscatter(p: vec3f, rd: vec3f) -> vec3f { var L = textureSampleLevel(volFluence, volSmp, volUvw(p), 0.0).rgb * vol.indirect;
  for (var i = 0u; i < vol.nLights; i++) { let l = volLightDir(i, p); let c = vol.lightColor[i]; var od = 0.0;
    if (i == 0u && vol.shadowDetail > 0u) { let ds = vol.voxel * 1.6; var q = p; for (var k = 0u; k < vol.shadowDetail; k++) { q += l.xyz * ds; od += textureSampleLevel(volTex, volSmp, volUvw(q - l.xyz * ds * 0.5), 0.0).x * vol.extinction * vol.shadowScale * ds; } od += volShadowOD(q, i); } else { od = volShadowOD(p, i); }
    L += c.rgb * select(1.0, 1.0 / (l.w * l.w + c.w * c.w), vol.lightPos[i].w > 0.5) * volPhaseOct(dot(rd, l.xyz), od); }
  return L; }
// March a ray through the volume. rd must be normalised; jitter in [0,1); stops at tMax (metres along the ray).
fn volumeMarch(ro: vec3f, rd: vec3f, tMin: f32, tMax: f32, jitter: f32) -> VolumeHit { var r = VolumeHit(vec3f(0.0), 1.0, tMax);
  let q = select(rd, vec3f(1e-7), abs(rd) < vec3f(1e-7)); let a = (vol.boxMin - ro) / q; let b = (vol.boxMax - ro) / q; let lo = min(a, b); let hi = max(a, b); let t0 = max(max(lo.x, max(lo.y, lo.z)), tMin); let t1 = min(min(hi.x, min(hi.y, hi.z)), tMax); if (t1 <= t0) { return r; }
  let ds = vol.voxel * vol.stepScale; let bs = 8.0 * vol.voxel; let nb = vec3i(textureDimensions(volOcc)); var t = t0 + ds * jitter; var dw = 0.0; var ds0 = ds * jitter; var W = 0.0;
  for (var i = 0u; i < vol.maxSteps; i++) { if (t >= t1) { break; } let p = ro + rd * t; let bl = clamp(vec3i(floor((p - vol.boxMin) / bs)), vec3i(0), nb - 1); let o = textureLoad(volOcc, bl, 0);
    if (o.x ${usesExtra ? '+ o.w ' : ''}< 1e-4 && (vol.fire <= 0.0 || o.y < vol.fireStart * 0.5)) { let c0 = vol.boxMin + vec3f(bl) * bs; let e = max((c0 - p) / q, (c0 + bs - p) / q); let te = min(e.x, min(e.y, e.z)); t += max(ceil(te / ds), 1.0) * ds; continue; }
    let m = volMaterial(p, volSampleField(p)); if (m.extinction > 1e-5 || m.emission.r > 1e-6) { let S = m.scatter * volInscatter(p, rd) + m.emission; let T = exp(-m.extinction * ds); r.radiance += r.transmittance * S * select((1.0 - T) / max(m.extinction, 1e-6), ds, m.extinction * ds < 1e-4); let w = r.transmittance * (1.0 - T); dw += w * t; W += w; r.transmittance *= T; if (r.transmittance < 0.004) { r.transmittance = 0.0; break; } }
    t += ds; }
  if (W > 1e-4) { r.distance = dw / W; } return r; }
`; };
