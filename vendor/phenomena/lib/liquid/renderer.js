import { liquidCommon } from './sim.js';
import { surfaceWGSL } from './surface.js';
import { Batch } from './util.js';
import { V } from '../../core/math.js';

const has = (src, n) => new RegExp(`fn\\s+${n}\\b`).test(src);
export const RENDER_DEFAULTS = {
  sunDir: [0.4, 0.8, 0.3], sunColor: [10, 9.4, 8.6], ambient: [0.5, 0.6, 0.75], ior: 1.333,
  absorption: [0.45, 0.075, 0.05], scattering: [0.02, 0.05, 0.055], anisotropy: 0.7, roughness: 0.03,
  foamDensity: 1, foamAlbedo: [0.93, 0.95, 0.97], foamSize: 1, foamOpacity: 1, droplets: 1, dropletSize: 0.16, caustics: 1, causticBlur: 1, shutter: 0.5,
};
/**
 * Raymarched water (Fresnel, multi-interface refraction, Beer absorption, single scattering), light volume, caustic/shadow map and lit whitewater sprites.
 * `scene` is WGSL supplied by the caller, see README.
 */
export class LiquidRenderer {
  constructor(gpu, { liquid, surface, whitewater, scene, bindings = {}, causticSize = 768, lightScale = 0.75, bounces = 6, dropletCapacity = 1 << 18 }) {
    Object.assign(this, { gpu, liquid, surface, whitewater, bindings, causticSize, dropCap: dropletCapacity }); this.params = { ...RENDER_DEFAULTS };
    let sc = scene; if (!has(sc, 'liquidOverlay')) sc += '\nfn liquidOverlay(o: vec3f, d: vec3f, t0: f32, t1: f32) -> vec4f { return vec4f(0.0); }'; if (!has(sc, 'liquidCaster')) sc += '\nfn liquidCaster(p: vec3f) -> f32 { return min(solidSDF(p, lqU.time), select(1e6, p.y - lqU.lo.y, (L.open & 4u) == 0u)); }';
    this.ld = liquid.dims.map((d) => Math.ceil(d * lightScale)); const R = causticSize;
    this.R = gpu.uniforms('Rn', { sunDir: 'vec3f', ior: 'f32', sunColor: 'vec3f', g: 'f32', ambient: 'vec3f', rough: 'f32', absorb: 'vec3f', foam: 'f32', scatter: 'vec3f', fsize: 'f32', falbedo: 'vec3f', fopac: 'f32', lr: 'vec3f', crad: 'f32', lu: 'vec3f', cblur: 'f32', cen: 'vec3f', caus: 'f32', ldims: 'vec3u', lvox: 'f32', wlead: 'f32', drop: 'f32', dsize: 'f32', seed: 'u32', streak: 'f32' });
    const T3 = (l) => gpu.texture({ label: l, size: this.ld, dim: '3d', format: 'rgba16float' }); this.foamT = T3('lr:foam'); this.lightT = T3('lr:light'); this.foamA = gpu.buffer(this.ld[0] * this.ld[1] * this.ld[2] * 4); this.causA = gpu.buffer(R * R * 12); this.causT = gpu.texture({ label: 'lr:caustics', size: [R, R], format: 'rgba16float' });
    this.drops = gpu.buffer(this.dropCap * 32); this.dropN = gpu.buffer(16); this.dropArgs = gpu.buffer(32); this.none = gpu.buffer(64);
    const head = /* wgsl */`#include <view>
#include <pbr>
#include <phase>
${liquidCommon(liquid.U, liquid.solidWGSL)}
${surfaceWGSL(surface.U, 1)}
${surface.clipWGSL}
${this.R.wgsl}
@group(0) @binding(5) var<uniform> rn: Rn;
@group(0) @binding(6) var lqLight: texture_3d<f32>;
@group(0) @binding(7) var lqCaustic: texture_2d<f32>;
@group(0) @binding(8) var<uniform> view: View;
struct LqHit { t: f32, color: vec3f }
fn lqLightAt(p: vec3f) -> vec4f { return textureSampleLevel(lqLight, lqSmp, (p - lqU.origin) / (rn.lvox * vec3f(rn.ldims)), 0.0); }
fn lqShadow(p: vec3f, k: f32) -> f32 { var t = lqU.hf * 1.5; var s = 1.0; for (var i = 0; i < 40; i++) { let d = liquidCaster(p + rn.sunDir * t); s = min(s, 0.5 + 0.5 * k * d / t); if (s <= 0.0) { return 0.0; } t += clamp(d, lqU.hf * 0.7, 0.6 * rn.crad); if (t > 2.0 * rn.crad) { break; } } return s * s * (3.0 - 2.0 * s); }
// Sunlight reaching an opaque point: solid shadows x water shadow and caustics x whitewater shadow. Multiply by sunColor, n.l and the BRDF.
fn liquidSun(p: vec3f, n: vec3f) -> vec3f { let q = p + n * lqU.hf * 0.5; let s = lqShadow(q, 48.0); if (s <= 0.0) { return vec3f(0.0); } let e = p - rn.cen; let uv = vec2f(dot(e, rn.lr), dot(e, rn.lu)) / rn.crad * 0.5 + 0.5; var c = vec3f(1.0); if (all(uv > vec2f(0.005)) && all(uv < vec2f(0.995))) { c = mix(vec3f(1.0), textureSampleLevel(lqCaustic, lqSmp, uv, 0.0).rgb, rn.caus); } if (lqIn(q)) { c *= exp(-lqLightAt(q).y * 0.5); } return c * s; }
fn liquidAmbientAt(p: vec3f) -> f32 { if (!lqIn(p)) { return 1.0; } return exp(-lqLightAt(p).w); }
${sc}`;
    const light = /* wgsl */`${head}
@group(0) @binding(9) var foamR: texture_3d<f32>;
@group(0) @binding(10) var dst: texture_storage_3d<rgba16float, write>;
@group(0) @binding(11) var<storage, read_write> fa: array<atomic<u32>>;
@group(0) @binding(12) var<storage, read> wP: array<vec4f>;
@group(0) @binding(13) var<storage, read> wV: array<vec4f>;
@group(0) @binding(14) var<storage, read> wN: array<u32>;
@group(0) @binding(15) var<storage, read_write> ca: array<atomic<u32>>;
@group(0) @binding(16) var cdst: texture_storage_2d<rgba16float, write>;
@group(0) @binding(17) var<storage, read> pos: array<PosId>;
@group(0) @binding(18) var<storage, read> aux: array<vec4f>;
@group(0) @binding(19) var<uniform> LN: vec4u;
@group(0) @binding(20) var<storage, read_write> dr: array<vec4f>;
@group(0) @binding(21) var<storage, read_write> dn: array<atomic<u32>>;
@group(0) @binding(22) var<storage, read_write> da: array<u32>;
@group(0) @binding(23) var<storage, read> vel: array<VelC>;
@group(0) @binding(24) var<storage, read_write> pa: array<u32>;
const CR = ${R}u; const FA = 1024.0;
fn li(c: vec3u) -> u32 { return c.x + rn.ldims.x * (c.y + rn.ldims.y * c.z); }
@compute @workgroup_size(256) fn foamSplat(@builtin(global_invocation_id) g: vec3u) { let i = g.x; if (i >= wN[0]) { return; } let P = wP[i]; let V = wV[i]; let x = P.xyz - V.xyz * L.dt * (1.0 - rn.wlead); let q = (x - lqU.origin) / rn.lvox - 0.5; let b = floor(q); let f = q - b; if (any(b < vec3f(0.0)) || any(b + 1.0 >= vec3f(rn.ldims))) { return; }
  let a = 3.14159 * V.w * V.w * rn.fsize * rn.fsize * smoothstep(0.0, 0.25, P.w) / (rn.lvox * rn.lvox * rn.lvox) * 2.0; for (var k = 0u; k < 8u; k++) { let o = vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u); let w = select(1.0 - f, f, o == vec3u(1u)); atomicAdd(&fa[li(vec3u(b) + o)], u32(w.x * w.y * w.z * a * FA)); } }
@compute @workgroup_size(4, 4, 4) fn foamLoad(@builtin(global_invocation_id) c: vec3u) { if (any(c >= rn.ldims)) { return; } textureStore(dst, c, vec4f(min(f32(atomicLoad(&fa[li(c)])) / FA * rn.foam, 400.0), 0.0, 0.0, 0.0)); }
fn foamAt(p: vec3f) -> f32 { return textureSampleLevel(foamR, lqSmp, (p - lqU.origin) / (rn.lvox * vec3f(rn.ldims)), 0.0).x; }
@compute @workgroup_size(4, 4, 4) fn lightVol(@builtin(global_invocation_id) c: vec3u) { if (any(c >= rn.ldims)) { return; } let p = lqU.origin + (vec3f(c) + 0.5) * rn.lvox; var wl = 0.0; var fo = 0.0; var st = rn.lvox * 0.9; var t = st * 0.5;
  for (var i = 0; i < 56; i++) { let x = p + rn.sunDir * t; if (!lqIn(x) && i > 1) { break; } let v = textureSampleLevel(lqField, lqSmp, lqTex(x), 0.0).w; wl += st * clamp(0.5 - v * 0.7, 0.0, 1.0); fo += st * foamAt(x); t += st * 0.5; st *= 1.045; t += st * 0.5; }
  var up = 0.0; var fu = 0.0; st = rn.lvox; t = st * 0.5; for (var i = 0; i < 14; i++) { let x = p + vec3f(0.0, t, 0.0); if (!lqIn(x) && i > 1) { break; } up += st * clamp(0.5 - textureSampleLevel(lqField, lqSmp, lqTex(x), 0.0).w * 0.7, 0.0, 1.0); fu += st * foamAt(x); t += st * 0.5; st *= 1.3; t += st * 0.5; }
  textureStore(dst, c, vec4f(wl, fo, foamAt(p), fu * 0.3 + up * dot(rn.absorb + rn.scatter * 0.5, vec3f(0.3333)))); }
// Photons from the sun: deposited in light space at the first opaque hit, so the map holds irradiance relative to unobstructed sun.
@compute @workgroup_size(8, 8) fn photons(@builtin(global_invocation_id) g: vec3u) { if (any(g.xy >= vec2u(CR * 2u))) { return; } let r = hash33(vec3i(vec2i(g.xy), i32(rn.seed))); let uv = (vec2f(g.xy) + r.xy) / f32(CR * 2u) * 2.0 - 1.0; var o = rn.cen + (rn.lr * uv.x + rn.lu * uv.y) * rn.crad + rn.sunDir * rn.crad * 1.6; var d = -rn.sunDir; var w = vec3f(1.0); var ins = false; var got = false;
  for (var b = 0; b < 5; b++) { let tw = lqTrace(o, d, 0.0, 4.0 * rn.crad, ins); if (tw < 0.0 && b == 0) { return; } let tl = select(4.0 * rn.crad, tw, tw >= 0.0); var t = 0.0; var hit = false; for (var i = 0; i < 72; i++) { let s = liquidCaster(o + d * t); if (s < lqU.hf * 0.08) { hit = true; break; } t += max(s, lqU.hf * 0.08); if (t > tl) { break; } }
    if (hit) { if (b == 0) { return; } if (ins) { w *= exp(-(rn.absorb + rn.scatter * 0.5) * t); } let e = o + d * t - rn.cen; let q = (vec2f(dot(e, rn.lr), dot(e, rn.lu)) / rn.crad * 0.5 + 0.5) * f32(CR) - 0.5; let i = floor(q); let f = q - i; for (var k = 0u; k < 4u; k++) { let c = vec2i(i) + vec2i(i32(k & 1u), i32(k >> 1u)); if (any(c < vec2i(0)) || any(c >= vec2i(i32(CR)))) { continue; } let m = select(1.0 - f, f, vec2u(k & 1u, k >> 1u) == vec2u(1u)); let a = w * m.x * m.y * 0.25 * 4096.0; let j = (u32(c.x) + CR * u32(c.y)) * 3u; atomicAdd(&ca[j], u32(a.x)); atomicAdd(&ca[j + 1u], u32(a.y)); atomicAdd(&ca[j + 2u], u32(a.z)); } got = true; break; }
    if (tw < 0.0) { break; } let p = o + d * tw; var n = lqNormal(p); if (ins) { w *= exp(-(rn.absorb + rn.scatter * 0.5) * tw); n = -n; } if (dot(n, d) > 0.0) { n = normalize(n - d * (dot(n, d) + 0.02)); } let eta = select(rn.ior, 1.0 / rn.ior, ins); let rf = refract(d, n, 1.0 / eta); if (dot(rf, rf) < 0.5) { d = reflect(d, n); } else { w *= 1.0 - fresnelDielectric(dot(n, d), eta); d = normalize(rf); ins = !ins; } o = p + d * lqU.hf * 0.12; }
  _ = got; }
// Photons that never touch water are not traced to a receiver: mark their light-space cell as fully lit instead.
@compute @workgroup_size(8, 8) fn causLoad(@builtin(global_invocation_id) c: vec3u) { if (any(c.xy >= vec2u(CR))) { return; } var s = vec3f(0.0); var ws = 0.0; for (var y = -2; y <= 2; y++) { for (var x = -2; x <= 2; x++) { let q = vec2i(c.xy) + vec2i(x, y); if (any(q < vec2i(0)) || any(q >= vec2i(i32(CR)))) { continue; } let w = exp(-0.5 * f32(x * x + y * y) / max(rn.cblur * rn.cblur, 0.05)); let j = (u32(q.x) + CR * u32(q.y)) * 3u; s += w * vec3f(f32(atomicLoad(&ca[j])), f32(atomicLoad(&ca[j + 1u])), f32(atomicLoad(&ca[j + 2u]))); ws += w; } }
  textureStore(cdst, c.xy, vec4f(min(s / ws / 4096.0, vec3f(8.0)), 1.0)); }
@compute @workgroup_size(8, 8) fn direct(@builtin(global_invocation_id) g: vec3u) { if (any(g.xy >= vec2u(CR))) { return; } var n = 0.0; for (var k = 0u; k < 4u; k++) { let uv = (vec2f(g.xy) + (vec2f(vec2u(k & 1u, k >> 1u)) + 0.5) * 0.5) / f32(CR) * 2.0 - 1.0; let o = rn.cen + (rn.lr * uv.x + rn.lu * uv.y) * rn.crad + rn.sunDir * rn.crad * 1.6; let tw = lqTrace(o, -rn.sunDir, 0.0, 4.0 * rn.crad, false); if (tw < 0.0) { n += 0.25; continue; } var t = 0.0; for (var i = 0; i < 64; i++) { let s = liquidCaster(o - rn.sunDir * t); if (s < lqU.hf * 0.08) { n += 0.25; break; } t += max(s, lqU.hf * 0.08); if (t > tw) { break; } } }
  let j = (g.x + CR * g.y) * 3u; let a = u32(n * 4096.0); atomicAdd(&ca[j], a); atomicAdd(&ca[j + 1u], a); atomicAdd(&ca[j + 2u], a); }
// Liquid particles outside the reconstructed surface become droplet sprites.
@compute @workgroup_size(256) fn dropFind(@builtin(global_invocation_id) g: vec3u) { let i = g.x; if (i >= LN.x) { return; } let x = pos[i].x - aux[i].xyz * (1.0 - lqU.lead); if (!lqIn(x)) { return; } let ph = textureSampleLevel(lqField, lqSmp, lqTex(x), 0.0).w; if (ph < 0.9) { return; } let j = atomicAdd(&dn[0], 1u); if (j >= ${this.dropCap}u) { return; } dr[2u * j] = vec4f(x, smoothstep(0.9, 1.5, ph)); dr[2u * j + 1u] = vec4f(vel[i].v, bitcast<f32>((pos[i].id & 0x3fffffu) | 0x3f800000u)); }
@compute @workgroup_size(1) fn dropArgs() { da[0] = 6u; da[1] = min(atomicLoad(&dn[0]), ${this.dropCap}u) * 4u; da[2] = 0u; da[3] = 0u; }`;
    this.k = {}; for (const e of ['foamSplat', 'foamLoad', 'lightVol', 'photons', 'direct', 'causLoad', 'dropFind', 'dropArgs']) this.k[e] = gpu.kernel({ code: light, entry: e, label: 'lr:' + e });
    this.main = gpu.screen({ label: 'lr:water', targets: ['rgba16float', 'r32uint'], code: /* wgsl */`${head}
struct Out { @location(0) c: vec4f, @location(1) t: u32 }
fn lqMedium(o: vec3f, d: vec3f, len: f32, j: f32, thr: ptr<function, vec3f>) -> vec3f { let n = clamp(i32(len / (rn.lvox * 1.3)) + 1, 1, 18); let ds = len / f32(n); var S = vec3f(0.0); let ph = phaseDual(dot(d, rn.sunDir), rn.g, -0.2, 0.25);
  for (var i = 0; i < n; i++) { let l = lqLightAt(o + d * ds * (f32(i) + j)); let ext = rn.absorb + rn.scatter + l.z; let sun = rn.sunColor * exp(-(rn.absorb + rn.scatter * 0.5) * l.x); let fs = exp(-l.y * 0.4); let amb = rn.ambient * exp(-l.w);
    let e = rn.scatter * (sun * fs * (ph + 0.06) + amb) + l.z * rn.falbedo * (sun * fs * 0.2 + amb * 0.8); let tr = exp(-ext * ds); S += *thr * e * (1.0 - tr) / max(ext, vec3f(1e-4)); *thr *= tr; } return S; }
fn lqGlint(n: vec3f, v: vec3f) -> vec3f { let nl = dot(n, rn.sunDir); if (nl <= 0.0) { return vec3f(0.0); } let h = normalize(v + rn.sunDir); let nv = max(dot(n, v), 0.02); return rn.sunColor * fresnelDielectric(dot(h, v), rn.ior) * dGGX(max(dot(n, h), 0.0), max(rn.rough, 0.004)) * 0.25 / nv * min(1.0, 4.0 * nl * nv); }
fn lqBack(o: vec3f, d: vec3f, tmax: f32) -> vec3f { let s = liquidScene(o, d, tmax, 1); if (s.t >= 0.0) { return s.color; } return liquidEnv(d); }
fn lqReflect(o: vec3f, d: vec3f, j: f32) -> vec3f { let s = liquidScene(o, d, 1e4, 1); let tm = select(1e4, s.t, s.t >= 0.0); let ov = liquidOverlay(o, d, 0.0, tm); let tw = lqTrace(o, d, 0.0, tm, false); var c: vec3f;
  if (tw < 0.0) { if (s.t >= 0.0) { c = s.color; } else { c = liquidEnv(d); } } else { let p = o + d * tw; var n = lqNormal(p); if (dot(n, d) > 0.0) { n = normalize(n - d * (dot(n, d) + 0.02)); } let F = fresnelDielectric(dot(n, d), rn.ior); let rf = normalize(refract(d, n, 1.0 / rn.ior)); let q = p + rf * lqU.hf * 0.12; let sb = liquidScene(q, rf, 1e4, 1); let tb = select(1e4, sb.t, sb.t >= 0.0); let tx = lqTrace(q, rf, 0.0, tb, true); let len = min(select(tb, tx, tx >= 0.0), 8.0); var th = vec3f(1.0); c = lqMedium(q, rf, len, j, &th); if (tx < 0.0 && sb.t >= 0.0) { c += th * sb.color; } else { c += th * liquidEnv(rf); } c = c * (1.0 - F) + F * liquidEnv(reflect(d, n)) + lqGlint(n, -d) * lqShadow(p, 24.0); }
  return c * (1.0 - ov.a) + ov.rgb; }
@fragment fn fs(in: FsIn) -> Out { var rs = seedPixel(vec2u(in.pos.xy), view.seed); var o = view.eye; var d = normalize(worldFromDepth(view, in.uv, 1.0) - view.eye); let j = rand(&rs);
  var col = vec3f(0.0); var th = vec3f(1.0); var first = -1.0; var ins = lqIn(o) && lqPhi(o) < 0.0; var trav = 0.0; var done = false;
  for (var b = 0; b < ${bounces}; b++) { let s = liquidScene(o, d, 1e4, select(0, 1, b > 2)); let tm = select(1e4, s.t, s.t >= 0.0); let tw = lqTrace(o, d, 0.0, tm, ins); let te = select(tm, tw, tw >= 0.0);
    if (ins) { col += lqMedium(o, d, min(te, 20.0), j, &th); } else { let ov = liquidOverlay(o, d, 0.0, te); col += th * ov.rgb; th *= 1.0 - ov.a; }
    if (first < 0.0) { first = te; }
    if (tw < 0.0) { col += th * select(liquidEnv(d), s.color, s.t >= 0.0); done = true; break; }
    let p = o + d * tw; var n = lqNormal(p); if (ins) { n = -n; } if (dot(n, d) > -0.01) { n = normalize(n - d * (dot(n, d) + 0.02)); }
    let eta = select(rn.ior, 1.0 / rn.ior, ins); let F = fresnelDielectric(dot(n, d), eta); let rl = reflect(d, n); let rf = refract(d, n, 1.0 / eta);
    if (!ins) { if (b < 3) { col += th * (F * lqReflect(p + rl * lqU.hf * 0.12 + n * lqU.hf * 0.05, rl, j) + lqGlint(n, -d) * lqShadow(p, 24.0)); } else { col += th * F * liquidEnv(rl); } th *= 1.0 - F; d = normalize(rf); ins = true; }
    else if (F > 0.98 || dot(rf, rf) < 0.5) { d = rl; }
    else { if (b < 3 && F > 0.02) { var t2 = th * F; let q = p + rl * lqU.hf * 0.12; let sb = liquidScene(q, rl, 1e4, 1); let tb = select(1e4, sb.t, sb.t >= 0.0); let tx = lqTrace(q, rl, 0.0, tb, true); let e = select(tb, tx, tx >= 0.0); col += lqMedium(q, rl, min(e, 8.0), j, &t2); col += t2 * select(liquidEnv(rl), sb.color, tx < 0.0 && sb.t >= 0.0); } th *= 1.0 - F; d = normalize(rf); ins = false; }
    o = p + d * lqU.hf * 0.12; }
  if (!done) { col += th * lqBack(o, d, 1e4); } var r: Out; r.c = vec4f(min(col, vec3f(2000.0)), 1.0); r.t = bitcast<u32>(max(first, 0.0)); return r; }` });
    const sprite = (drop) => /* wgsl */`${head}
@group(0) @binding(9) var<storage, read> wP: array<vec4f>;
@group(0) @binding(10) var<storage, read> wV: array<vec4f>;
@group(0) @binding(11) var tPrim: texture_2d<u32>;
struct VO { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) @interpolate(flat) sun: vec3f, @location(2) @interpolate(flat) amb: vec3f, @location(3) @interpolate(flat) k: vec4f, @location(4) @interpolate(flat) e: f32 }
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VO { var o: VO; o.pos = vec4f(2.0, 2.0, 2.0, 1.0);
  ${drop ? `let P = wP[2u * (ii / 4u)]; let V = wP[2u * (ii / 4u) + 1u]; let h = hash33(vec3i(i32(bitcast<u32>(V.w)), i32(ii % 4u), 3)); let h2 = hash33(vec3i(i32(bitcast<u32>(V.w)), i32(ii % 4u), 8)); var x = P.xyz + (h - 0.5) * L.h * 1.1; var r = L.h * rn.dsize * (0.25 + 0.9 * h2.x * h2.x * h2.x) * P.w; let life = 1.0;` : `let P = wP[ii]; let V = wV[ii]; var x = P.xyz - V.xyz * L.dt * (1.0 - rn.wlead); var r = V.w * rn.fsize; let life = smoothstep(0.0, 0.25, P.w);`}
  if (life <= 0.0 || r <= 0.0) { return o; } r *= 0.5 + 0.5 * life; let c = view.viewProj * vec4f(x, 1.0); if (c.w < 0.02) { return o; } let vv = V.xyz; let c1 = view.viewProj * vec4f(x + vv * rn.streak * view.dt / f32(view.subCount), 1.0); let px = r / (c.w * view.tanHalfFov) * view.resolution.y * 0.5; let pr = max(px, 0.75); let q = array<vec2f, 6>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0))[vi];
  // capsule covering the motion within this sub-frame, so fast spray leaves streaks instead of dots
  let s0 = c.xy / c.w * 0.5 * view.resolution; let s1 = c1.xy / max(c1.w, 0.02) * 0.5 * view.resolution; let ms = s1 - s0; let ml = min(length(ms), 200.0); let ax = select(vec2f(1.0, 0.0), ms / max(length(ms), 1e-6), ml > 0.01); let half = 0.5 * ml; let ctr = s0 + ax * half; let off = ax * q.x * (pr + half) + vec2f(-ax.y, ax.x) * q.y * pr;
  o.pos = vec4f((ctr + off) * 2.0 / view.resolution * c.w, c.zw); o.uv = vec2f(q.x * (1.0 + half / pr), q.y); o.e = half / pr; let l = lqLightAt(x); let vd = normalize(x - view.eye); let sh = lqShadow(x, 24.0); let cs = dot(vd, rn.sunDir);
  o.sun = rn.sunColor * exp(-(rn.absorb + rn.scatter * 0.5) * l.x) * exp(-l.y * 0.4) * sh * (0.2 + ${drop ? '0.9' : '0.35'} * phaseHG(cs, 0.75)); o.amb = rn.ambient * exp(-l.w) * 0.8; o.k = vec4f(min(1.0, px * px / (pr * pr)) / (1.0 + 1.27 * half / pr) * life * ${drop ? '0.75' : 'rn.fopac'}, distance(x, view.eye), r, 0.0); return o; }
@fragment fn fs(i: VO) -> @location(0) vec4f { let uv = vec2f(max(abs(i.uv.x) - i.e, 0.0) * sign(i.uv.x), i.uv.y); let r2 = dot(uv, uv); if (r2 > 1.0) { discard; } let tp = bitcast<f32>(textureLoad(tPrim, vec2i(i.pos.xy), 0).x); let bias = L.h * 1.0; let f = 1.0 - smoothstep(0.0, bias, i.k.y - tp - i.k.z); if (f <= 0.0) { discard; }
  let n = view.right * uv.x + view.up * uv.y - view.fwd * sqrt(1.0 - r2); let nl = dot(n, rn.sunDir); let c = rn.falbedo * (i.sun * (0.55 + 0.75 * max(nl, 0.0)) + i.amb * (0.8 + 0.2 * n.y)); let a = i.k.x * f * smoothstep(1.0, 0.55, r2); return vec4f(c * a, a); }`;
    const tg = [{ format: 'rgba16float', blend: 'premultiplied' }]; this.sprW = gpu.raster({ code: sprite(false), targets: tg, label: 'lr:foam' }); this.sprD = gpu.raster({ code: sprite(true), targets: tg, label: 'lr:drops' });
  }
  /** Change look parameters (see RENDER_DEFAULTS). */
  set(p) { Object.assign(this.params, p); return this; }
  /** Rebuild light volume, caustics and droplet list. Call after surface.build(). */
  prepare({ seed = 0, lead = this.liquid.lead } = {}) {
    const { gpu, k, liquid: l, params: p, whitewater: w } = this, s = V.norm(p.sunDir), r = V.norm(V.cross(Math.abs(s[1]) > 0.95 ? [1, 0, 0] : [0, 1, 0], s)), u = V.cross(s, r), c = V.mul(V.add(l.min, l.max), 0.5), rad = V.len(V.sub(l.max, l.min)) * 0.5 * 1.02;
    this.R.set({ sunDir: s, ior: p.ior, sunColor: p.sunColor, g: p.anisotropy, ambient: p.ambient, rough: p.roughness, absorb: p.absorption, foam: p.foamDensity, scatter: p.scattering, fsize: p.foamSize, falbedo: p.foamAlbedo, fopac: p.foamOpacity, lr: r, crad: rad, lu: u, cblur: p.causticBlur, cen: c, caus: p.caustics, ldims: this.ld, lvox: l.h * l.dims[0] / this.ld[0], wlead: lead, drop: p.droplets, dsize: p.dropletSize, seed, streak: p.shutter });
    const wp = w?.particles, B = { ...this.bindings, L: l.U, ...this.surface.bindings, rn: this.R, view: this.R, wP: wp?.P, wV: wp?.V, wN: wp?.count, fa: this.foamA, ca: this.causA, pos: l.particles.pos, vel: l.particles.vel, aux: l.particles.disp, LN: { buffer: l.nU }, dr: this.drops, dn: this.dropN, da: this.dropArgs };
    gpu.clear(this.foamA); gpu.clear(this.causA); gpu.clear(this.dropN); const b = new Batch(gpu, 'lr:prepare'), R = this.causticSize; if (w) b.indirect(k.foamSplat, B, w.args);
    b.over(k.foamLoad, { ...B, dst: this.foamT }, this.ld).over(k.lightVol, { ...B, foamR: this.foamT, dst: this.lightT }, this.ld); if (p.caustics > 0) b.over(k.direct, B, [R, R, 1]).over(k.photons, B, [2 * R, 2 * R, 1]); b.over(k.causLoad, { ...B, cdst: this.causT }, [R, R, 1]); if (p.droplets > 0) b.indirect(k.dropFind, B, l.args); b.run(k.dropArgs, B); b.end();
  }
  /** Draw scene + water + whitewater into `target` (linear HDR rgba16float). `view` = ctx.view. The effect must declare lens: 'global'. */
  render({ target, view }) {
    const { gpu, whitewater: w } = this; if (!this.tT || this.tT.width !== target.width || this.tT.height !== target.height) { this.tT?.destroy(); this.tT = gpu.texture({ label: 'lr:t', size: [target.width, target.height], format: 'r32uint', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT }); }
    const B = { ...this.bindings, L: this.liquid.U, ...this.surface.bindings, rn: this.R, lqLight: this.lightT, lqCaustic: this.causT, view }; this.main.full(B, [target, this.tT]);
    const p = gpu.pass(target, { load: true }); if (this.params.droplets > 0) this.sprD.drawIndirect(p, { ...B, wP: this.drops, tPrim: this.tT }, this.dropArgs); if (w) this.sprW.drawIndirect(p, { ...B, wP: w.particles.P, wV: w.particles.V, tPrim: this.tT }, w.args, 16); p.end();
  }
  destroy() { for (const n of ['R', 'foamT', 'lightT', 'foamA', 'causA', 'causT', 'drops', 'dropN', 'dropArgs', 'none', 'tT']) this[n]?.destroy(); }
}
