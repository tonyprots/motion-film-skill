/**
 * lib/env/envmap.js — turn any equirect HDR texture (or a WGSL radiance function) into a complete image-based light:
 *   mip-chained GGX prefilter, SH9 irradiance with automatic deringing, luminance CDFs for importance sampling. Everything runs on the GPU, synchronously recorded.
 */
import { registerChunk } from '../../core/wgsl/index.js';

/** WGSL for user shaders. Registered as `#include <env>` with group 1, binding 0..4. */
export const envWGSL = (group = 1, binding = 0) => /* wgsl */`
#include <sampling>
#include <pbr>
#include <color>
struct EnvU { rot: vec2f, intensity: f32, mips: f32, tint: vec3f, cdfW: f32, cdfH: f32, mapW: f32, pad0: f32, pad1: f32 }
struct EnvPick { dir: vec3f, radiance: vec3f, pdf: f32 }
@group(${group}) @binding(${binding}) var envTex: texture_2d<f32>;
@group(${group}) @binding(${binding + 1}) var envSmp: sampler;
@group(${group}) @binding(${binding + 2}) var<uniform> envU: EnvU;
@group(${group}) @binding(${binding + 3}) var<storage, read> envShBuf: array<vec4f>;
@group(${group}) @binding(${binding + 4}) var<storage, read> envCdf: array<f32>;
fn envToMap(d: vec3f) -> vec3f { return vec3f(envU.rot.x * d.x + envU.rot.y * d.z, d.y, -envU.rot.y * d.x + envU.rot.x * d.z); }
fn envFromMap(d: vec3f) -> vec3f { return vec3f(envU.rot.x * d.x - envU.rot.y * d.z, d.y, envU.rot.y * d.x + envU.rot.x * d.z); }
fn envDirToUv(d: vec3f) -> vec2f { return vec2f(atan2(d.z, d.x) / TAU + 0.5, acos(clamp(d.y, -1.0, 1.0)) / PI); }
fn envUvToDir(uv: vec2f) -> vec3f { let a = (uv.x - 0.5) * TAU; let t = uv.y * PI; return vec3f(sin(t) * cos(a), cos(t), sin(t) * sin(a)); }
// Roughness (perceptual, 0..1) <-> mip. alpha = roughness^2 roughly doubles per mip, matching the halving resolution.
fn envLod(rough: f32) -> f32 { let r = clamp(rough, 0.0, 1.0); return (envU.mips - 1.0) * r * (2.0 - r); }
fn envGain() -> vec3f { return envU.tint * envU.intensity; }
// Radiance arriving from direction d. lod 0 = sharp, envLod(roughness) = GGX prefiltered. Smooth (bicubic) in the small mips.
fn envSample(d: vec3f, lod: f32) -> vec3f {
  let uv = envDirToUv(envToMap(d)); if (lod < 3.0) { return textureSampleLevel(envTex, envSmp, uv, lod).rgb * envGain(); }
  let m = floor(lod); let f = lod - m; var c = envCubic(uv, m); if (f > 0.001) { c = mix(c, envCubic(uv, m + 1.0), f); } return c * envGain();
}
fn envCubic(uv: vec2f, m: f32) -> vec3f {
  let sz = vec2f(envU.mapW, envU.mapW * 0.5) * exp2(-m); let p = uv * sz - 0.5; let i = floor(p); let f = p - i; let f2 = f * f; let f3 = f2 * f;
  let w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0; let w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0; let w3 = f3 / 6.0; let w2 = 1.0 - w0 - w1 - w3; let g0 = w0 + w1; let g1 = w2 + w3;
  let a = (i + w1 / g0 - 0.5) / sz; let b = (i + 1.5 + w3 / g1) / sz;
  return (textureSampleLevel(envTex, envSmp, a, m).rgb * g0.x + textureSampleLevel(envTex, envSmp, vec2f(b.x, a.y), m).rgb * g1.x) * g0.y + (textureSampleLevel(envTex, envSmp, vec2f(a.x, b.y), m).rgb * g0.x + textureSampleLevel(envTex, envSmp, b, m).rgb * g1.x) * g1.y;
}
fn envRadiance(d: vec3f) -> vec3f { return envSample(d, 0.0); }
// Irradiance E(n) from SH9. Lambert radiance = albedo * envDiffuse(n).
fn envIrradiance(n0: vec3f) -> vec3f { let n = envToMap(n0);
  let e = envShBuf[0].rgb + envShBuf[1].rgb * n.y + envShBuf[2].rgb * n.z + envShBuf[3].rgb * n.x + envShBuf[4].rgb * (n.x * n.y) + envShBuf[5].rgb * (n.y * n.z) + envShBuf[6].rgb * (3.0 * n.z * n.z - 1.0) + envShBuf[7].rgb * (n.x * n.z) + envShBuf[8].rgb * (n.x * n.x - n.y * n.y);
  return max(e, vec3f(0.0)) * envGain(); }
fn envDiffuse(n: vec3f) -> vec3f { return envIrradiance(n) / PI; }
// Occlusion for reflections from ambient occlusion (Lagarde 2014).
fn envSpecOcc(nv: f32, ao: f32, rough: f32) -> f32 { return clamp(pow(nv + ao, exp2(-16.0 * rough - 1.0)) - 1.0 + ao, 0.0, 1.0); }
fn envReflDir(n: vec3f, v: vec3f, rough: f32) -> vec3f { let r = reflect(-v, n); let a = rough * rough; return normalize(mix(r, n, a * (0.3 * a + 0.35 * (1.0 - max(dot(n, v), 0.0))))); }
// Split-sum specular with multiple-scattering energy compensation (Fdez-Aguera 2019 style). v points to the viewer.
fn envSpecular(n: vec3f, v: vec3f, f0: vec3f, rough: f32) -> vec3f { let nv = clamp(dot(n, v), 0.0, 1.0); let L = envSample(envReflDir(n, v, rough), envLod(rough)); let F = envBRDF(f0, rough, nv); let ess = clamp(envBRDF(vec3f(1.0), rough, nv).x, 0.2, 1.0); return L * F * (1.0 + f0 * (1.0 / ess - 1.0)); }
// Complete ambient for a metal/rough surface.
fn envShade(n: vec3f, v: vec3f, albedo: vec3f, metal: f32, rough: f32, ao: f32) -> vec3f { let nv = clamp(dot(n, v), 0.0, 1.0); let f0 = mix(vec3f(0.04), albedo, metal); let F = envBRDF(f0, rough, nv); return envDiffuse(n) * albedo * (1.0 - metal) * (1.0 - F) * ao + envSpecular(n, v, f0, rough) * envSpecOcc(nv, ao, rough); }
fn envSearch(off: u32, n: u32, x: f32) -> u32 { var lo = 0u; var hi = n; while (hi - lo > 1u) { let m = (lo + hi) >> 1u; if (envCdf[off + m] <= x) { lo = m; } else { hi = m; } } return lo; }
// Draw a light direction proportional to luminance. pdf is with respect to solid angle; radiance is unoccluded.
fn envImportance(u: vec2f) -> EnvPick {
  let W = u32(envU.cdfW); let H = u32(envU.cdfH); let y = envSearch(1u, H, u.x); let a = envCdf[1u + y]; let b = envCdf[2u + y]; let row = 2u + H + y * (W + 1u); let x = envSearch(row, W, u.y); let c = envCdf[row + x]; let e = envCdf[row + x + 1u];
  let uv = vec2f((f32(x) + clamp((u.y - c) / max(e - c, 1e-9), 0.0, 1.0)) / envU.cdfW, (f32(y) + clamp((u.x - a) / max(b - a, 1e-9), 0.0, 1.0)) / envU.cdfH);
  let m = envUvToDir(uv); let d = envFromMap(m); return EnvPick(d, textureSampleLevel(envTex, envSmp, uv, 0.0).rgb * envGain(), envPdfUv(uv));
}
fn envPdfUv(uv: vec2f) -> f32 { let W = u32(envU.cdfW); let H = u32(envU.cdfH); let p = min(vec2u(uv * vec2f(envU.cdfW, envU.cdfH)), vec2u(W - 1u, H - 1u)); let w = envCdf[2u + H + H * (W + 1u) + p.y * W + p.x]; return w * envU.cdfW * envU.cdfH / (envCdf[0] * 2.0 * PI * PI * max(sin(uv.y * PI), 1e-4)); }
fn envPdf(d: vec3f) -> f32 { return envPdfUv(envDirToUv(envToMap(d))); }
fn envMis(a: f32, b: f32) -> f32 { let x = a * a; return x / max(x + b * b, 1e-20); }
`;
registerChunk('env', envWGSL());

const U_FIELDS = { rot: 'vec2f', intensity: 'f32', mips: 'f32', tint: 'vec3f', cdfW: 'f32', cdfH: 'f32', mapW: 'f32', pad0: 'f32', pad1: 'f32' };
const geo = /* wgsl */`
#include <sampling>
fn uvToDir(uv: vec2f) -> vec3f { let a = (uv.x - 0.5) * TAU; let t = uv.y * PI; return vec3f(sin(t) * cos(a), cos(t), sin(t) * sin(a)); }
fn dirToUv(d: vec3f) -> vec2f { return vec2f(atan2(d.z, d.x) / TAU + 0.5, acos(clamp(d.y, -1.0, 1.0)) / PI); }
`;

/**
 * Bake `fn radiance(d: vec3f) -> vec3f` (WGSL source, may declare its own bindings in group 0 starting at binding 1) to an equirect rgba16float Tex.
 * samples = n for n x n supersampling per texel. Values are clamped to `max` (half floats end at 65504).
 */
export function bakeEquirect(gpu, { code, binds = {}, size = [2048, 1024], samples = 2, max = 6e4, tex, mips = true, label = 'env-bake' }) {
  const out = tex || gpu.texture({ size, format: 'rgba16float', mips, label });
  const cache = (gpu._envBake ||= new Map()), key = `${samples}|${max}|${code}`; let s = cache.get(key);
  if (!s) cache.set(key, (s = gpu.screen({ label, code: geo + code + /* wgsl */`
    @group(0) @binding(0) var<uniform> bakeU: BakeU;
    @fragment fn fs(in: FsIn) -> @location(0) vec4f { var c = vec3f(0.0); for (var y = 0; y < ${samples}; y++) { for (var x = 0; x < ${samples}; x++) { c += min(max(radiance(uvToDir((floor(in.pos.xy) + (vec2f(f32(x), f32(y)) + 0.5) / ${samples}.0) / bakeU.size)), vec3f(0.0)), vec3f(${max.toExponential()})); } } return vec4f(c / ${samples * samples}.0, 1.0); }`.replace('@group(0) @binding(0)', 'struct BakeU { size: vec2f, pad: vec2f }\n    @group(0) @binding(0)') })));
  const u = (gpu._envBakeU ||= gpu.uniforms('BakeU', { size: 'vec2f', pad: 'vec2f' })); u.set({ size: [out.width, out.height] });
  s.full({ ...binds, bakeU: u }, out); if (out.mips > 1) gpu.mips(out); return out;
}

const prefilterCode = /* wgsl */`
${geo}
#include <pbr>
struct PreU { rough: f32, samples: f32, srcW: f32, srcMips: f32 }
@group(0) @binding(0) var src: texture_2d<f32>; @group(0) @binding(1) var smp: sampler; @group(0) @binding(2) var<uniform> u: PreU;
fn radInv(b0: u32) -> f32 { return f32(reverseBits(b0)) * 2.3283064365386963e-10; }
@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  let n = uvToDir(in.uv); if (u.rough <= 0.0) { // resample to mip 0. Box filter over the output texel, so small bright emitters keep their energy when the map is smaller than the source
    let k = clamp(i32(ceil(f32(textureDimensions(src).x) / u.srcW * 0.5 - 0.01)), 1, 16); let px = vec2f(1.0, 2.0) / u.srcW; var b = vec3f(0.0);
    for (var y = 0; y < k; y++) { for (var x = 0; x < k; x++) { b += textureSampleLevel(src, smp, in.uv + ((vec2f(f32(x), f32(y)) + 0.5) / f32(k) - 0.5) * px, 0.0).rgb; } } return vec4f(b / f32(k * k), 1.0); }
  let a = u.rough * u.rough; let m = onb(n); let N = u32(u.samples); var c = vec3f(0.0); var w = 0.0; let texel = 2.0 * PI * PI / (u.srcW * u.srcW * 0.5);
  for (var i = 0u; i < N; i++) {
    let e = vec2f((f32(i) + 0.5) / f32(N), radInv(i)); let ct2 = (1.0 - e.x) / (1.0 + (a * a - 1.0) * e.x); let ct = sqrt(ct2); let st = sqrt(max(1.0 - ct2, 0.0)); let ph = TAU * e.y;
    let l = vec3f(2.0 * ct * st * cos(ph), 2.0 * ct * st * sin(ph), 2.0 * ct2 - 1.0); if (l.z <= 0.0) { continue; }
    let pdf = dGGX(ct, a) * 0.25; let d = m * l; let lod = max(0.5 * log2(1.0 / (f32(N) * pdf * texel)) + 0.6, 0.0); // equator texel size on purpose: compensating for the poles would smear latitudes
    c += textureSampleLevel(src, smp, dirToUv(d), min(lod, u.srcMips - 1.0)).rgb * l.z; w += l.z; }
  return vec4f(c / w, 1.0);
}`;

const reduceCode = /* wgsl */`
${geo}
struct RedU { w: f32, h: f32, mip: f32, window: f32 }
@group(0) @binding(0) var src: texture_2d<f32>; @group(0) @binding(1) var<storage, read_write> rows: array<vec4f>; @group(0) @binding(2) var<storage, read_write> sh: array<vec4f>; @group(0) @binding(3) var<storage, read_write> cdf: array<f32>; @group(0) @binding(4) var<uniform> u: RedU;
// One workgroup per row: SH9 projection at full resolution with exact texel solid angles.
@compute @workgroup_size(1) fn shRows(@builtin(global_invocation_id) id: vec3u) {
  let s = textureDimensions(src); if (id.x >= s.y) { return; } let W = f32(s.x); let H = f32(s.y); let y = f32(id.x); let dw = TAU / W * (cos(y / H * PI) - cos((y + 1.0) / H * PI)); var a: array<vec3f, 9>;
  for (var x = 0u; x < s.x; x++) { let c = textureLoad(src, vec2u(x, id.x), 0).rgb * dw; let d = uvToDir(vec2f((f32(x) + 0.5) / W, (y + 0.5) / H));
    a[0] += c; a[1] += c * d.y; a[2] += c * d.z; a[3] += c * d.x; a[4] += c * d.x * d.y; a[5] += c * d.y * d.z; a[6] += c * (3.0 * d.z * d.z - 1.0); a[7] += c * d.x * d.z; a[8] += c * (d.x * d.x - d.y * d.y); }
  for (var k = 0u; k < 9u; k++) { rows[id.x * 9u + k] = vec4f(a[k], 0.0); }
}
fn evalSh(c: ptr<function, array<vec3f, 9>>, n: vec3f, w1: f32, w2: f32) -> vec3f { return (*c)[0] + w1 * ((*c)[1] * n.y + (*c)[2] * n.z + (*c)[3] * n.x) + w2 * ((*c)[4] * n.x * n.y + (*c)[5] * n.y * n.z + (*c)[6] * (3.0 * n.z * n.z - 1.0) + (*c)[7] * n.x * n.z + (*c)[8] * (n.x * n.x - n.y * n.y)); }
@compute @workgroup_size(1) fn shSum() {
  let H = textureDimensions(src).y; var a: array<vec3f, 9>; for (var y = 0u; y < H; y++) { for (var k = 0u; k < 9u; k++) { a[k] += rows[y * 9u + k].rgb; } }
  // basis constants squared times the cosine-lobe band factors (pi, 2pi/3, pi/4)
  let b0 = 0.25; let b1 = 0.75 / PI * TAU / 3.0; let b2 = 3.75 / PI * PI / 4.0; let b20 = 0.3125 / PI * PI / 4.0; let b22 = 0.9375 / PI * PI / 4.0;
  a[0] *= b0; a[1] *= b1; a[2] *= b1; a[3] *= b1; a[4] *= b2; a[5] *= b2; a[6] *= b20; a[7] *= b2; a[8] *= b22;
  // Automatic deringing: widen a Laplacian window (Sloan 2008) until irradiance is non-negative everywhere.
  var lam = 0.0; if (u.window < 0.0) { for (var it = 0; it < 16; it++) { var mn = vec3f(1e9); for (var i = 0; i < 128; i++) { mn = min(mn, evalSh(&a, fib(f32(i), 128.0), 1.0 / (1.0 + 4.0 * lam), 1.0 / (1.0 + 36.0 * lam))); } if (all(mn >= a[0] * 0.02)) { break; } lam = select(lam * 1.5, 0.002, lam == 0.0); } } else { lam = u.window; }
  let w1 = 1.0 / (1.0 + 4.0 * lam); let w2 = 1.0 / (1.0 + 36.0 * lam); for (var k = 0u; k < 9u; k++) { sh[k] = vec4f(a[k] * select(select(w2, w1, k < 4u), 1.0, k == 0u), lam); }
}
@compute @workgroup_size(1) fn cdfRows(@builtin(global_invocation_id) id: vec3u) {
  let W = u32(u.w); let H = u32(u.h); let y = id.x; if (y >= H) { return; } let st = sin((f32(y) + 0.5) / u.h * PI); let row = 2u + H + y * (W + 1u); let fo = 2u + H + H * (W + 1u) + y * W; var s = 0.0; cdf[row] = 0.0;
  for (var x = 0u; x < W; x++) { let c = textureLoad(src, vec2u(x, y), i32(u.mip)).rgb; let l = (dot(c, vec3f(0.2126, 0.7152, 0.0722)) + 1e-6) * st; cdf[fo + x] = l; s += l; cdf[row + x + 1u] = s; }
  for (var x = 1u; x <= W; x++) { cdf[row + x] /= s; } cdf[2u + y] = s;
}
@compute @workgroup_size(1) fn cdfMarginal() { let H = u32(u.h); var s = 0.0; cdf[1] = 0.0; for (var y = 0u; y < H; y++) { s += cdf[2u + y]; cdf[2u + y] = s; } for (var y = 0u; y < H; y++) { cdf[2u + y] /= s; } cdf[0] = s; }
`;

/**
 * Image-based light. `source` is an equirect Tex (any size, any mip count) or omitted (call update(tex) later).
 * Spread `env.binds` into draws whose shader has `#include <env>`.
 */
export class EnvMap {
  constructor(gpu, source, { width = 2048, mips = 7, samples = 512, importance = 512, rotation = 0, intensity = 1, tint = [1, 1, 1], shWindow = -1 } = {}) {
    this.gpu = gpu; this.width = width; this.mips = mips; this.samples = samples; const size = [width, width / 2];
    /** Prefiltered map: mip 0 = the source, mips = increasing roughness. */
    this.tex = gpu.texture({ size, format: 'rgba16float', mips, label: 'env-prefiltered' }); this.chain = gpu.texture({ size, format: 'rgba16float', mips: true, label: 'env-box' });
    this.cw = Math.min(importance, width); this.ch = this.cw / 2; this.sh = gpu.buffer(16 * 9, { label: 'env-sh' }); this.rows = gpu.buffer(size[1] * 9 * 16, { label: 'env-rows' }); this.cdf = gpu.buffer(4 * (2 + this.ch + this.ch * (this.cw + 1) + this.ch * this.cw), { label: 'env-cdf' });
    this.u = gpu.uniforms('EnvU', U_FIELDS, { mips, mapW: width, cdfW: this.cw, cdfH: this.ch }); this.pu = gpu.uniforms('PreU', { rough: 'f32', samples: 'f32', srcW: 'f32', srcMips: 'f32' }); this.ru = gpu.uniforms('RedU', { w: 'f32', h: 'f32', mip: 'f32', window: 'f32' }, { w: this.cw, h: this.ch, mip: Math.log2(width / this.cw), window: shWindow });
    const c = (gpu._envProg ||= { pre: gpu.screen({ code: prefilterCode, label: 'env-prefilter' }), ...Object.fromEntries(['shRows', 'shSum', 'cdfRows', 'cdfMarginal'].map((entry) => [entry, gpu.kernel({ code: reduceCode, entry, label: 'env-' + entry })])) }); this.p = c;
    this.binds = { envTex: this.tex, envSmp: gpu.samplers.env, envU: this.u, envShBuf: this.sh, envCdf: this.cdf }; this.set({ rotation, intensity, tint }); if (source) this.update(source);
  }
  /** Cheap, any time: rotation in degrees (adds to azimuth: +Z towards +X), intensity, rgb tint. */
  set({ rotation, intensity, tint }) { const v = {}; if (rotation != null) { this.rotation = rotation; const a = -rotation * Math.PI / 180; v.rot = [Math.cos(a), Math.sin(a)]; } if (intensity != null) v.intensity = intensity; if (tint) v.tint = tint; this.u.set(v); return this; }
  /** Roughness stored in mip m. */
  static mipRoughness(m, mips = 7) { return 1 - Math.sqrt(Math.max(0, 1 - m / (mips - 1))); }
  /** Rebuild from an equirect Tex. Records GPU work into the current encoder. `importance:false` / `sh:false` skip parts. */
  update(source, { samples = this.samples, importance = true, sh = true } = {}) {
    const g = this.gpu, s = g.samplers.env, P = this.p, run = (rough, n, src, dst, w, m) => { this.pu.set({ rough, samples: n, srcW: w, srcMips: m }); P.pre.full({ src, smp: s, u: this.pu }, dst); };
    run(0, 0, source, this.chain.view({ mip: 0 }), this.width, 0); g.mips(this.chain); g.enc.copyTextureToTexture({ texture: this.chain.handle, mipLevel: 0 }, { texture: this.tex.handle, mipLevel: 0 }, [this.width, this.width / 2]);
    for (let m = 1; m < this.mips; m++) run(EnvMap.mipRoughness(m, this.mips), samples * [0, 0.5, 1, 1.5, 3, 4, 4][Math.min(m, 6)], this.chain, this.tex.view({ mip: m }), this.width, this.chain.mips);
    const b = { src: this.chain, rows: this.rows, sh: this.sh, cdf: this.cdf, u: this.ru }; if (sh) { P.shRows.run(b, this.width / 2); P.shSum.run(b); } if (importance) { P.cdfRows.run(b, this.ch); P.cdfMarginal.run(b); } return this;
  }
  /** Read the nine irradiance SH coefficients back (Float32Array 9 x rgba; a = window lambda). */
  async readSH() { return this.gpu.read(this.sh, Float32Array); }
  destroy() { for (const x of [this.tex, this.chain, this.sh, this.rows, this.cdf, this.u, this.pu, this.ru]) x.destroy(); }
}
