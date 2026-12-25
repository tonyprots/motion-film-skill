/**
 * landscape.js — WGSL for the setting: storm sky ray march, flooded salt flat, dead tree, rain drops, channel passes.
 * Expects the light volume and noise of storm.js and the channel geometry of flash.js.
 */
import { stormWGSL, VOLUME } from './storm.js';
import { channelWGSL } from './flash.js';
import { plasmaWGSL, plasmaGlowWGSL, BANDS } from './plasma.js';

export const SCENE = { lights: 'vec4f[40]', boltXZ: 'vec4f', shadowM: 'mat4x4f', dusk: 'vec4f', treeAt: 'vec4f', time: 'f32', grow: 'f32', gain: 'f32', halo: 'f32', radius: 'f32', rain: 'f32', wet: 'f32', chop: 'f32', scatter: 'f32', dtSub: 'f32', drops: 'f32', cloudSteps: 'i32', tint: 'vec4f', plasLo: 'vec4f', plasSize: 'vec4f', streak: 'f32', rainGain: 'f32', focus: 'f32', bokeh: 'f32' };
const head = (U) => /* wgsl */`
#include <view>
#include <sampling>
#include <color>
#include <pbr>
#include <phase>
${U.wgsl}
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<uniform> s: Scene;
@group(0) @binding(2) var noiseTex: texture_3d<f32>;
@group(0) @binding(3) var rep: sampler;
@group(0) @binding(4) var smp: sampler;
@group(0) @binding(5) var lightVol: texture_3d<f32>;
${stormWGSL}
const V0 = vec3f(${VOLUME.min.map((v) => v + '.0').join(',')}); const V1 = vec3f(${VOLUME.max.map((v) => v + '.0').join(',')});
// 20 000 K nitrogen/oxygen line emission is blue-white; as the channel cools it slides through pink towards incandescent orange.
fn lightTint() -> vec3f { return s.tint.rgb; }
fn fluence(p: vec3f) -> f32 { let c = 0.5 * (V0 + V1); let q = clamp(p, V0 + 40.0, V1 - 40.0); let e = length(p.xz - q.xz); let r = length(q.xz - c.xz); let k = r / (r + e); return textureSampleLevel(lightVol, smp, (q - V0) / (V1 - V0), 0.0).x * k * k; }
// Direct irradiance from the channel lights on a surface. x: diffuse, y: GGX specular
fn lit(p: vec3f, n: vec3f, v: vec3f, rough: f32, wrap: f32) -> vec2f { var r = vec2f(0.0); let a = max(rough * rough, 0.003);
  for (var i = 0; i < 32; i++) { let L = s.lights[i]; if (L.w <= 0.0) { continue; } let d = L.xyz - p; let d2 = dot(d, d); let l = d / sqrt(d2); let nl = dot(n, l); let e = L.w * 1e4 / d2; r.x += e * max(0.0, (nl + wrap) / (1.0 + wrap)); if (nl > 0.0) { let h = normalize(l + v); r.y += e * nl * dGGX(max(dot(n, h), 0.0), a) * vSmith(max(dot(n, v), 1e-3), nl, a) * fresnelSchlick(max(dot(h, v), 0.0), vec3f(0.03)).x; } } return r; }
fn dusk(d: vec3f) -> vec3f { let e = max(d.y, 0.0); let az = 0.5 + 0.5 * dot(normalize(d.xz + vec2f(1e-5, 0.0)), normalize(vec2f(-0.75, -1.0))); let glow = exp(-e * 15.0) * pow(az, 9.0); return s.dusk.rgb * (exp(-e * 21.0) * (0.25 + 0.9 * pow(az, 5.0)) + 0.05) + s.dusk.w * vec3f(0.62, 0.27, 0.085) * glow; }
`;

const sky = /* wgsl */`
fn mountains(d: vec3f) -> f32 { let a = atan2(d.x, -d.z); let q = vec3f(a * 1.3, 0.2, 0.7); let h = 0.008 + 0.034 * smoothstep(0.42, 0.8, n3(q * 0.21).x) + 0.012 * n3(q * 0.9).x + 0.003 * n3(q * 4.0).x; let e = d.y / length(d.xz); return smoothstep(h + 0.0006, h - 0.0006, e); }
fn storm(o: vec3f, d0: vec3f, j: f32) -> vec3f {
  let d = normalize(vec3f(d0.x, max(d0.y, 0.0015), d0.z)); var T = 1.0; var c = vec3f(0.0); let tint = lightTint(); let m = mountains(d);
  let far = mix(19000.0, 13000.0, m); let tc = min((690.0 - o.y) / d.y, far); let te = min((2700.0 - o.y) / d.y, far);
  // rain and haze under the deck
  let NR = 26; var tp = 0.0; for (var i = 0; i < NR; i++) { let u = (f32(i) + j) / f32(NR); let t = tc * u * u * (1.35 - 0.35 * u); let u1 = f32(i + 1) / f32(NR); let tn = tc * u1 * u1 * (1.35 - 0.35 * u1); let dt = tn - tp; tp = tn; let p = o + d * t; let x = rainExt(p, s.rain);
    let b = normalize(vec3f(s.boltXZ.x, clamp(p.y, 200.0, 1000.0), s.boltXZ.y) - p); let ph = phaseHG(dot(d, b), 0.3) * 12.566; let a = 1.0 - exp(-x * dt); c += T * a * (tint * fluence(p) * s.scatter * 0.55 * ph + dusk(vec3f(d.x, max(d.y, 0.05), d.z)) * 0.8); T *= 1.0 - a; }
  var t = tc + j * 30.0; for (var i = 0; i < s.cloudSteps; i++) { if (t > te || T < 0.012) { break; } let p = o + d * t; let x = cloudExt(p, select(2, 1, t > 9000.0)); var dt = max(26.0, t * 0.017) * select(1.0, 1.7, x < 1e-5);
    if (x > 0.0) { let a = 1.0 - exp(-x * dt); let fl = fluence(p); let hz = exp(-t * 0.00007); c += T * a * (tint * fl * s.scatter * 1.5 + s.dusk.rgb * (0.018 + 0.16 * exp(-max(p.y - 700.0, 0.0) / 260.0) * (0.35 + t / 14000.0))) * hz; T *= 1.0 - a; }
    else { T *= exp(-rainExt(p, s.rain) * dt); } t += dt; }
  if (te >= far) { c += T * mix(dusk(d), s.dusk.rgb * 0.035 + tint * s.lights[0].w * 2e-6, m); } return c; }
`;

export const landscapeWGSL = (U) => /* wgsl */`${head(U)}${sky}
@group(0) @binding(6) var boltTex: texture_2d<f32>;
@group(0) @binding(7) var mirrorTex: texture_2d<f32>;
@group(0) @binding(8) var shadowTex: texture_depth_2d;
@group(0) @binding(9) var shadowSmp: sampler_comparison;
// Salt polygons: distance to the nearest Voronoi border, metres
fn cracks(p: vec2f) -> vec2f { let q = p / 1.55; let i = vec2i(floor(q)); let f = fract(q); var md = 9.0; var mr = vec2f(0.0); var id = 0.0; for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) { let o = vec2i(x, y); let r = vec2f(o) + 0.12 + 0.76 * hash22(i + o) - f; let e = dot(r, r); if (e < md) { md = e; mr = r; id = hash21(i + o); } } }
  var b = 9.0; for (var y = -2; y <= 2; y++) { for (var x = -2; x <= 2; x++) { let o = vec2i(x, y); let r = vec2f(o) + 0.12 + 0.76 * hash22(i + o) - f; let e = r - mr; if (dot(e, e) > 1e-4) { b = min(b, dot(0.5 * (mr + r), normalize(e))); } } } return vec2f(b * 1.55, id); }
fn salt(p: vec2f) -> f32 { let w = n3(vec3f(p / 5.0, 0.4)); let c = cracks(p + (w.xw - 0.5) * 0.4 + (n3(vec3f(p / 1.1, 0.8)).xw - 0.5) * 0.16); let g = n3(vec3f(p / 0.9, 0.2)); let k = n3(vec3f(p / 0.23, 0.7)); let r = exp(-c.x * c.x / 0.009) * max(-0.25 + 2.3 * g.x, 0.0) + 0.35 * exp(-c.x / 0.16); let m = n3(vec3f(p / 0.085, 0.3)); return 0.085 * r * (0.7 + 0.7 * k.y) + 0.03 * (g.y - 0.5) + 0.022 * (k.z - 0.4) + 0.012 * (m.y - 0.5) * smoothstep(0.02, 0.4, r); }
// Rings of rain drops on the film: height slope
fn rings(p: vec2f, scale: f32, seed: i32) -> vec2f { let q = p / scale; let i = vec2i(floor(q)); var g = vec2f(0.0); for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) { let c = i + vec2i(x, y); let ph = hash21(c + seed) * 7.0 + s.time * 2.3; let h = hash22(c * 3 + seed + i32(floor(ph)) * 91); if (h.x > 0.25 + s.rain * 0.4) { continue; } let a = fract(ph); let r = (q - vec2f(c) - hash22(c + seed + i32(floor(ph)) * 17)) * scale; let l = length(r); let w = l - a * 0.32; g += r / (l + 1e-4) * sin(w * 160.0) * exp(-w * w * 900.0) * (1.0 - a) * (1.0 - a); } } return g; }
@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  var sd = seedPixel(vec2u(in.pos.xy), view.seed); let ray = cameraRay(view, in.uv, vec2f(0.5)); let j = fract(ign(in.pos.xy, view.frame * 7u) + f32(view.sub) * 0.61803399); let px = 2.0 * view.tanHalfFov / view.resolution.y;
  let B = textureLoad(boltTex, vec2i(in.pos.xy), 0);
  if (ray.d.y >= -1e-5) { return vec4f(storm(ray.o, ray.d, j) * (1.0 - B.a) + B.rgb, 1.0); }
  let t = -ray.o.y / ray.d.y; let p = ray.o + ray.d * t; let foot = px * t / max(-ray.d.y, 1e-3); let near = smoothstep(0.7, 0.12, foot * 0.25);
  // crust above the water film
  let pool = n3(vec3f(p.xz / 47.0, 0.55)); let pool2 = n3(vec3f(p.xz / 13.0, 0.15)); let level = 0.026 + 0.08 * (s.wet - 0.5) + 0.05 * (pool.x - 0.5) + 0.028 * (pool2.x - 0.5);
  var h = 0.0; var gr = vec2f(0.0); if (near > 0.0) { let e = max(0.006, foot * 0.08); h = salt(p.xz); gr = (vec2f(salt(p.xz + vec2f(e, 0.0)), salt(p.xz + vec2f(0.0, e))) - h) / e; }
  let crust = mix(0.10 * smoothstep(0.02, -0.01, level - 0.012), smoothstep(-0.004, 0.006, h - level), near);
  // water slopes: slow swell, wind ripples, drop rings, and the part that is smaller than a pixel as random slope
  let k = s.chop; let a1 = n3(vec3f(p.xz / 9.0, s.time * 0.05)); let a2 = n3(vec3f(p.zx / 2.1, s.time * 0.11)); var sl = ((a1.xw - 0.5) * 0.010 + (a2.xw - 0.5) * 0.016 * smoothstep(3.0, 0.3, foot * 0.25)) * k;
  if (foot < 1.2) { sl += (rings(p.xz, 0.42, 3) + rings(p.xz + 7.1, 0.27, 11)) * 0.045 * smoothstep(0.3, 0.02, foot * 0.25) * step(0.02, s.rain); }
  let r2 = rand2(&sd); sl += sqrt(-2.0 * log(1.0 - r2.x * 0.995)) * vec2f(cos(TAU * r2.y), sin(TAU * r2.y)) * k * mix(0.0022, 0.0065, smoothstep(0.01, 1.5, foot));
  let nw = normalize(vec3f(-sl.x, 1.0, -sl.y)); var r = reflect(ray.d, nw); r.y = max(r.y, 0.0008); r = normalize(r);
  let clip = view.viewProj * vec4f(ray.o + vec3f(r.x, -r.y, r.z) * 5e4, 1.0); let muv = clip.xy / clip.w * vec2f(0.5, -0.5) + 0.5; let M = textureSampleLevel(mirrorTex, smp, clamp(muv, vec2f(0.001), vec2f(0.999)), 0.0);
  let F = 0.02 + 0.98 * pow(1.0 - clamp(dot(nw, -ray.d), 0.0, 1.0), 5.0); let refl = storm(vec3f(p.x, 0.5, p.z), r, j) * (1.0 - M.a) + M.rgb;
  // tree shadow, thrown towards us by the channel
  let q = s.shadowM * vec4f(p, 1.0); let suv = q.xy * vec2f(0.5, -0.5) + 0.5; var vis = 1.0; if (all(suv > vec2f(0.0)) && all(suv < vec2f(1.0))) { vis = textureSampleCompareLevel(shadowTex, shadowSmp, suv, q.z - 0.0005); }
  let ns = normalize(vec3f(-gr.x, 1.0, -gr.y)); let v = -ray.d; let L = lit(p, ns, v, 0.42, 0.04); let tint = lightTint(); let amb = tint * fluence(vec3f(p.x, 420.0, p.z)) * 0.25 * s.scatter + s.dusk.rgb * 0.16;
  let g = n3(vec3f(p.xz / 0.6, 0.9)); let alb = mix(0.2, 0.62, g.x) * mix(0.5, 1.15, n3(vec3f(p.xz / 0.11, 0.6)).y) * vec3f(1.0, 0.985, 0.95) * mix(0.45, 1.0, smoothstep(0.004, 0.035, h - level + 0.03 * (1.0 - near)));
  let cr = alb * (tint * L.x * vis / PI + amb) + tint * L.y * vis; let up = normalize(vec3f(-gr.x * 0.12, 1.0, -gr.y * 0.12)); let Lw = lit(p, up, v, 0.5, 0.0);
  let bed = vec3f(0.045, 0.05, 0.05) * (tint * Lw.x * vis / PI + amb); let water = refl * F + bed * (1.0 - F);
  var g0 = mix(water, cr, crust); if (t > 700.0) { g0 = mix(storm(ray.o, vec3f(ray.d.x, 0.002, ray.d.z), j), g0, exp(-(t - 700.0) / 5000.0)); }
  return vec4f(g0 * (1.0 - B.a) + B.rgb, 1.0); }
`;

export const channelPassWGSL = (U) => /* wgsl */`${head(U)}${channelWGSL}
// Cloud between the lens and this piece of channel
fn veil(p: vec3f) -> f32 { let o = view.eye; let d = p - o; let t0 = clamp((640.0 - o.y) / d.y, 0.0, 1.0); if (p.y < 640.0) { return 1.0; } var tau = 0.0; for (var i = 0; i < 14; i++) { tau += cloudExt(o + d * mix(t0, 1.0, (f32(i) + 0.5) / 14.0), 1); } return exp(-tau * length(d) * (1.0 - t0) / 14.0 * 0.6); }
fn build(vi: u32, ii: u32, flip: f32) -> ChV { var o = channelVertex(view, vi, ii, s.radius, s.halo, s.grow, flip); if (o.pos.z >= 0.0) { let g = segs[ii]; o.l *= veil(0.5 * (g.a.xyz + g.b.xyz)); } return o; }
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> ChV { return build(vi, ii, 1.0); }
@vertex fn vsMirror(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> ChV { return build(vi, ii, -1.0); }
@fragment fn fs(i: ChV) -> @location(0) vec4f { let p = channelProfile(i, s.halo * view.resolution.y / 1080.0); let L = i.l * s.gain; let hot = smoothstep(0.002, 0.08, i.l);
  let core = mix(vec3f(0.74, 0.62, 1.0), vec3f(0.86, 0.91, 1.0), hot); let c = mix(core, vec3f(1.0, 0.70, 0.62), s.tint.w * 0.6); return vec4f(c * L * p.x + vec3f(0.42, 0.36, 1.0) * L * p.y * 0.02, 0.0); }
`;

export const treeWGSL = (U) => /* wgsl */`${head(U)}
@group(1) @binding(0) var<storage, read> P: array<f32>;
@group(1) @binding(1) var<storage, read> N: array<f32>;
@group(1) @binding(2) var<storage, read> T: array<f32>;
@group(1) @binding(3) var boltTex: texture_2d<f32>;
struct TV { @builtin(position) pos: vec4f, @location(0) w: vec3f, @location(1) n: vec3f, @location(2) uv: vec2f }
// Wind: the trunk leans slowly, twigs flutter. Fence posts (u >= 16) stand still.
fn at(i: u32) -> vec3f { let p = vec3f(P[i * 3u], P[i * 3u + 1u], P[i * 3u + 2u]); var w = vec3f(0.0);
  if (T[i * 2u] < 16.0) { let y = max(p.y, 0.0) / 7.5; w = vec3f(1.0, -0.15, 0.3) * y * y * (0.16 * sin(s.time * 4.6 + 0.4) + 0.05 * sin(s.time * 11.0 + p.x * 1.3 + p.z)) + y * 0.022 * vec3f(sin(s.time * 24.0 + p.y * 3.1), cos(s.time * 21.0 + p.x * 3.7), sin(s.time * 27.0 + p.x * 2.3)) * smoothstep(0.35, 0.8, y); }
  return p + w + s.treeAt.xyz; }
fn tv(i: u32, flip: f32) -> TV { var o: TV; o.w = at(i); o.n = vec3f(N[i * 3u], N[i * 3u + 1u], N[i * 3u + 2u]); o.uv = vec2f(T[i * 2u], T[i * 2u + 1u]); o.pos = view.viewProj * vec4f(o.w * vec3f(1.0, flip, 1.0), 1.0); return o; }
@vertex fn vs(@builtin(vertex_index) i: u32) -> TV { return tv(i, 1.0); }
@vertex fn vsMirror(@builtin(vertex_index) i: u32) -> TV { return tv(i, -1.0); }
@vertex fn vsShadow(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return s.shadowM * vec4f(at(i), 1.0); }
fn bark(i: TV) -> vec4f { if (i.w.y < 0.0) { discard; } let v = normalize(view.eye - i.w); let b = n3(vec3f(i.uv.x * 2.0, i.uv.y * 0.55, 0.3)); let b2 = n3(vec3f(i.w.xz * 3.0, i.w.y * 1.1)); let t = normalize(cross(i.n, vec3f(0.1, 1.0, 0.0)));
  let n = normalize(i.n + t * (b.y - 0.5) * 1.5 + vec3f(0.0, 1.0, 0.0) * (b2.z - 0.4) * 0.6); let L = lit(i.w, n, v, 0.38, 0.12); let k = lightTint(); let a = 0.05 + 0.08 * b.y * b2.x; let up = 0.5 + 0.5 * n.y;
  return vec4f(k * (L.x * a / PI + L.y) + a * (s.dusk.rgb * mix(0.35, 0.18, up) + k * fluence(i.w + vec3f(0.0, 400.0, 0.0)) * 0.12 * s.scatter), 1.0); }
@fragment fn fsMirror(i: TV) -> @location(0) vec4f { return bark(i); }
// The close-up channel stands at z = 0: wood behind it gets the hot gas composited on top.
@fragment fn fs(i: TV) -> @location(0) vec4f { let c = bark(i); if (s.boltXZ.w < 0.5 || i.w.z > 0.0) { return c; } let B = textureLoad(boltTex, vec2i(i.pos.xy), 0); return vec4f(c.rgb * (1.0 - B.a) + B.rgb, 1.0); }
`;

export const dropsWGSL = (U) => /* wgsl */`${head(U)}
struct DV { @builtin(position) pos: vec4f, @location(0) q: vec2f, @location(1) @interpolate(flat) e: vec3f, @location(2) @interpolate(flat) len: f32, @location(3) @interpolate(flat) big: f32 }
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> DV { var o: DV; o.pos = vec4f(0.0, 0.0, -1.0, 1.0); if (f32(ii) > s.drops) { return o; } let h = hash33(vec3i(i32(ii), 5, 9)); let h2 = hash33(vec3i(i32(ii), 8, 2)); let box = vec3f(16.0, 9.0, 16.0); let c = view.eye;
  var p = h * box + vec3f(1.5, -8.5, 0.3) * s.time; p = c + (fract((p - c) / box) - 0.5) * box; if (p.y < 0.0) { return o; } let r = mix(0.0006, 0.0021, h2.x * h2.x); let vel = vec3f(1.5, -8.5, 0.3) * max(s.dtSub, s.streak); let q = p + vel;
  let a = view.viewProj * vec4f(p, 1.0); let b = view.viewProj * vec4f(q, 1.0); if (a.w < 0.35 || b.w < 0.35) { return o; } let hr = view.resolution * 0.5; let pa = a.xy / a.w * hr; let pb = b.xy / b.w * hr; let len = length(pb - pa); let t = select(vec2f(0.0, 1.0), (pb - pa) / max(len, 1e-4), len > 0.01); let n = vec2f(-t.y, t.x);
  let px = r * hr.y / view.tanHalfFov / a.w; let coc = s.bokeh * hr.y / view.tanHalfFov * abs(1.0 / a.w - 1.0 / s.focus); let R = max(px, 0.75) + coc; let k = array<vec2f, 6>(vec2f(0.0, -1.0), vec2f(1.0, -1.0), vec2f(0.0, 1.0), vec2f(0.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0))[vi]; let at = select(pa, pb, k.x > 0.5) + t * (k.x * 2.0 - 1.0) * R + n * k.y * R;
  o.q = vec2f(select(-R, len + R, k.x > 0.5), k.y * R) / R; o.len = len / R; o.big = smoothstep(1.5, 5.0, px) * smoothstep(1.0, 0.3, coc / px); let d = normalize(p - c); let toB = normalize(vec3f(s.boltXZ.x, s.boltXZ.z, s.boltXZ.y) - p); let L = lit(p, toB, -d, 1.0, 0.0).x; let ph = phaseHG(dot(d, toB), 0.6) * 9.0 + 0.12;
  o.e = (lightTint() * L * ph + s.dusk.rgb * 0.22) * (px / R) * (px / R) * s.rainGain * smoothstep(0.08, 0.5, px) * smoothstep(0.35, 0.9, a.w) * (2.0 * R / (2.0 * R + len)); o.pos = vec4f(at / hr, a.z / a.w, 1.0); return o; }
@fragment fn fs(i: DV) -> @location(0) vec4f { let x = clamp(i.q.x, 0.0, i.len); let r = vec2f(i.q.x - x, i.q.y); let d2 = dot(r, r); if (d2 > 1.0) { discard; } let rim = pow(d2, 2.5); let glint = exp(-dot(r - vec2f(0.35, -0.25), r - vec2f(0.35, -0.25)) * 26.0) * 5.0; let shape = mix(1.0 - d2, 0.1 + 0.7 * rim * (0.5 + 0.5 * r.x) + glint, i.big); return vec4f(i.e * shape, 0.0); }
`;

/** Fullscreen march of the close-up channel; `fsMirror` is the same thing seen in still water. */
export const plasmaPassWGSL = (U) => /* wgsl */`${head(U)}
@group(1) @binding(0) var plasA: texture_3d<f32>;
@group(1) @binding(1) var plasB: texture_3d<f32>;
@group(1) @binding(2) var mistTex: texture_3d<f32>;
${plasmaGlowWGSL}
fn plasmaLight(p: vec3f) -> vec3f { var e = 0.0; for (var i = 0; i < ${BANDS}; i++) { let d = s.lights[i].xyz - p; e += s.lights[i].w * 1e4 / (dot(d, d) + 0.05); } return s.tint.rgb * e * 0.08; }
${plasmaWGSL}
fn go(in: FsIn, flip: f32) -> vec4f { let r = cameraRay(view, in.uv, vec2f(0.5)); let j = fract(ign(in.pos.xy, view.frame * 5u) + f32(view.sub) * 0.61803399); let k = vec3f(1.0, flip, 1.0); let m = marchPlasma(r.o * k, r.d * k, s.plasLo.xyz, s.plasSize.xyz, s.plasLo.w, s.plasSize.w, j, s.gain); return vec4f(m.c, m.a); }
@fragment fn fs(in: FsIn) -> @location(0) vec4f { return go(in, 1.0); }
@fragment fn fsMirror(in: FsIn) -> @location(0) vec4f { return go(in, -1.0); }
`;
