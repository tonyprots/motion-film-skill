/**
 * lib/env/studio.js — procedural HDRI generator. A rig is plain data: a base gradient, an optional room, and a list of rectangular/round emitters
 * placed in metres around the origin (so perspective, spill on walls and reflections are consistent). It is evaluated per texel, supersampled, to an equirect.
 */
import { bakeEquirect } from './envmap.js';

const rad = Math.PI / 180, dirOf = (az, el) => [Math.cos(el * rad) * Math.sin(az * rad), Math.sin(el * rad), Math.cos(el * rad) * Math.cos(az * rad)];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], len = (a) => Math.hypot(...a), norm = (a) => { const l = len(a) || 1; return a.map((x) => x / l); };
/** Linear-sRGB blackbody colour with unit luminance (same fit as the WGSL `blackbody`). */
export function kelvin(T) { const u = (0.860117757 + 1.54118254e-4 * T + 1.28641212e-7 * T * T) / (1 + 8.42420235e-4 * T + 7.08145163e-7 * T * T), v = (0.317398726 + 4.22806245e-5 * T + 4.20481691e-8 * T * T) / (1 - 2.89741816e-5 * T + 1.61456053e-7 * T * T), d = 2 * u - 8 * v + 4, x = 3 * u / d, y = 2 * v / d, X = x / y, Z = (1 - x - y) / y; return [3.2404542 * X - 1.5371385 - 0.4985314 * Z, -0.969266 * X + 1.8760108 + 0.041556 * Z, 0.0556434 * X - 0.2040259 + 1.0572252 * Z].map((c) => Math.max(c, 0)); }
const colorOf = (l) => { const c = l.kelvin ? kelvin(l.kelvin) : l.color || [1, 1, 1], i = l.intensity ?? 10; return c.map((x) => x * i); };

const GOBO = { none: 0, window: 1, blinds: 2, leaves: 3, grid: 4, clouds: 5 };
const MAX = 512, STRIDE = 24;
/** Resolve one light description to { pos, u, v, n, half:[w,h], color }. */
export function resolveLight(l) {
  const d = l.pos ? norm(l.pos) : dirOf(l.az ?? 0, l.el ?? 30), dist = l.pos ? len(l.pos) : l.dist ?? 3, pos = l.pos || d.map((x) => x * dist); const n = l.normal ? norm(l.normal) : d.map((x) => -x);
  let up = l.up || (Math.abs(n[1]) > 0.98 ? [0, 0, 1] : [0, 1, 0]), r = norm(cross(up, n)), u2 = cross(n, r); const a = (l.roll || 0) * rad, c = Math.cos(a), s = Math.sin(a); [r, u2] = [r.map((x, i) => x * c + u2[i] * s), u2.map((x, i) => x * c - r[i] * s)];
  const half = l.angle ? [Math.tan(l.angle * rad) * dist, Math.tan(l.angle * rad) * dist] : (l.size || [1, 1]).map((x) => x / 2); return { pos, u: r, v: u2, n, half, color: colorOf(l), dist };
}
function pack(lights) {
  if (lights.length > MAX) throw new Error(`studio rig: at most ${MAX} lights`); const a = new Float32Array(Math.max(lights.length, 1) * STRIDE);
  lights.forEach((l, i) => { const r = resolveLight(l), o = i * STRIDE; const g = l.gobo || {}; a.set([...r.pos, l.feather ?? 0.08, ...r.u.map((x) => x / r.half[0]), l.round ?? 0.1, ...r.v.map((x) => x / r.half[1]), l.hot ?? 0.35, ...r.color, l.twoSided ? 1 : 0, GOBO[g.type || 'none'] ?? 0, g.nx ?? 3, g.ny ?? 4, g.width ?? 0.08, ...(l.hotPos || [0, 0]), l.tilt ?? 0, g.seed ?? i], o); });
  return a;
}
/** Direct light a small surface at the origin receives from a light: { dir, irradiance, angle } (irradiance on a surface facing dir). For shadow-casting key lights. */
export function lightAtOrigin(l) { const r = resolveLight(l), g = l.gobo || {}, w = g.width ?? 0.08, d = norm(r.pos), cosL = Math.abs(r.n[0] * d[0] + r.n[1] * d[1] + r.n[2] * d[2]), area = 4 * r.half[0] * r.half[1] * (1 - 0.2146 * (l.round ?? 0.1)), k = area * cosL / (r.dist * r.dist + area / Math.PI) * (1 - 0.4 * (l.hot ?? 0.35)) * (g.type === 'window' ? (1 - w) ** 2 : g.type === 'blinds' ? 0.87 * (1 - w) : g.type === 'leaves' ? Math.max(0.1, 1.05 - 1.25 * w) : 1); return { dir: d, irradiance: r.color.map((c) => c * k), angle: Math.atan(Math.sqrt(area / Math.PI) / r.dist) }; }

const code = /* wgsl */`
#include <noise>
struct RigU { zenith: vec4f, horizon: vec4f, nadir: vec4f, glow: vec4f, glowDir: vec4f, room: vec4f, roomC: vec4f, wall: vec4f, floorC: vec4f, ceil: vec4f, count: u32, kind: u32, seed: f32, gain: f32 }
struct Light { pos: vec3f, feather: f32, u: vec3f, round: f32, v: vec3f, hot: f32, color: vec3f, two: f32, gobo: vec4f, ex: vec4f }
@group(0) @binding(1) var<uniform> rig: RigU;
@group(0) @binding(2) var<storage, read> lights: array<Light>;
fn band(x: f32, w: f32, e: f32) -> f32 { return smoothstep(w - e, w + e, abs(x)); }
fn goboMask(l: Light, q: vec2f) -> f32 {
  let k = u32(l.gobo.x); if (k == 0u) { return 1.0; } let n = l.gobo.yz; let w = l.gobo.w; let c = (q * 0.5 + 0.5) * n;
  if (k == 1u) { let f = abs(fract(c) - 0.5); return smoothstep(0.5 - w * 0.5, 0.5 - w * 0.5 - 0.012 * n.x, f.x) * smoothstep(0.5 - w * 0.5, 0.5 - w * 0.5 - 0.012 * n.y, f.y); }
  if (k == 2u) { let f = abs(fract(c.y) - 0.5); return smoothstep(0.5 - w * 0.5, 0.5 - w * 0.5 - 0.06, f) * mix(0.75, 1.0, hash21(vec2i(i32(floor(c.y)), i32(l.ex.w)))); }
  if (k == 3u) { let p = vec3f(c, l.ex.w * 7.3); let b = worley(p * vec3f(1.0, 1.0, 1.0) + 0.55 * vec3f(gnoise(p * 1.7), gnoise(p * 1.7 + 9.0), 0.0)); let s = worley(p * 2.7 + 5.0); return smoothstep(w, w + 0.16, 0.62 * b.x + 0.38 * s.x - 0.1 * gnoise(p * 0.6)); }
  if (k == 4u) { let f = abs(fract(c) - 0.5); return mix(0.35, 1.0, smoothstep(0.5, 0.5 - w, max(f.x, f.y))); }
  let f = fbm(vec3f(c, l.ex.w * 3.1), 6); return clamp(0.55 + w * 6.0 * f, 0.05, 2.0);
}
// Emission of one light seen from point o along d; t returned for occlusion against walls.
fn emit(l: Light, o: vec3f, d: vec3f) -> vec3f {
  let n = cross(l.u, l.v); let dn = dot(d, n); let po = l.pos - o; let pn = dot(po, n); if (dn * pn <= 0.0 || (l.two < 0.5 && dn > 0.0)) { return vec3f(0.0); }
  let h = d * (pn / dn) - po; let q = vec2f(dot(h, l.u), dot(h, l.v)); let fe = l.feather; if (any(abs(q) > vec2f(1.0 + fe))) { return vec3f(0.0); }
  // rounded rectangle in pixel-proportional space: feather measured against the shorter side
  let asp = vec2f(1.0 / length(l.u), 1.0 / length(l.v)); let s = min(asp.x, asp.y); let b = asp / s; let r = l.round * 1.0; let e = abs(q) * b - (b - r); let sd = length(max(e, vec2f(0.0))) + min(max(e.x, e.y), 0.0) - r;
  let m = 1.0 - smoothstep(-fe, fe * 0.5, sd); if (m <= 0.0) { return vec3f(0.0); }
  let g = q - l.ex.xy; let hot = mix(1.0, exp(-dot(g, g) * 1.6), l.hot); return l.color * m * hot * goboMask(l, q);
}
fn baseSky(d: vec3f) -> vec3f {
  let up = pow(clamp(d.y, 0.0, 1.0), rig.zenith.w); let dn = pow(clamp(-d.y, 0.0, 1.0), rig.nadir.w); var c = mix(rig.horizon.rgb, rig.zenith.rgb, up); c = select(c, mix(rig.horizon.rgb * rig.horizon.w, rig.nadir.rgb, dn), d.y < 0.0);
  let k = max(dot(d, normalize(rig.glowDir.xyz + 1e-6)), 0.0); return c + rig.glow.rgb * pow(k, rig.glow.w);
}
// Box room around the origin. Walls are Lambertian, lit by every light (point approximation with area-softened distance) plus an ambient term.
fn roomColor(d: vec3f) -> vec3f {
  let hs = rig.room.xyz * 0.5; let c = rig.roomC.xyz; let sg = select(vec3f(-1.0), vec3f(1.0), d >= vec3f(0.0)); let t3 = (sg * hs + c) / (sg * max(abs(d), vec3f(1e-5))); let t = min(t3.x, min(t3.y, t3.z)); let p = d * t; var n: vec3f; var uv: vec2f; var alb = rig.wall.rgb; var grime = 1.0;
  if (t == t3.x) { n = vec3f(-sign(d.x), 0.0, 0.0); uv = p.zy; } else if (t == t3.z) { n = vec3f(0.0, 0.0, -sign(d.z)); uv = p.xy; } else { n = vec3f(0.0, -sign(d.y), 0.0); uv = p.xz; alb = select(rig.floorC.rgb, rig.ceil.rgb, d.y > 0.0); }
  let det = rig.roomC.w; let big = fbm(p * 0.35 + rig.seed, 5); let fine = fbm(p * 2.6 + 3.0, 4); grime = 1.0 + det * (0.7 * big + 0.35 * fine);
  if (abs(n.y) < 0.5) { let hgt = (uv.y - (c.y - hs.y)) / rig.room.y; grime *= mix(1.0, mix(0.62, 1.05, smoothstep(0.0, 0.35, hgt + 0.1 * big)), det); let bay = rig.wall.w; if (bay > 0.0) { let f = abs(fract(uv.x / bay) - 0.5) * bay; let col = smoothstep(0.32, 0.26, f); grime *= mix(1.0, 0.55, col * det) * (1.0 - 0.5 * det * smoothstep(0.05, 0.0, abs(f - 0.33))); grime *= 1.0 - 0.35 * det * smoothstep(0.04, 0.0, abs(fract(uv.y / 1.4) - 0.5) * 1.4); } }
  else if (d.y > 0.0) { let bay = max(rig.ceil.w, 0.0); if (bay > 0.0) { let f = abs(fract(uv.y / bay) - 0.5) * bay; let g = abs(fract(uv.x / (bay * 0.33)) - 0.5) * bay * 0.33; grime *= mix(1.0, 0.3, smoothstep(0.3, 0.2, f)) * mix(1.0, 0.6, smoothstep(0.1, 0.05, g)); } }
  else { let bay = rig.floorC.w; if (bay > 0.0) { let f = abs(fract(uv / bay) - 0.5) * bay; grime *= 1.0 - 0.45 * smoothstep(0.03, 0.0, min(f.x, f.y)); } }
  var E = rig.room.w * vec3f(1.0); let cn = min(rig.count, 48u);
  for (var i = 0u; i < cn; i++) { let l = lights[i]; let ln = normalize(cross(l.u, l.v)); let v = l.pos - p; let d2 = dot(v, v); let w = v / sqrt(d2); let area = 4.0 / (length(l.u) * length(l.v)); let cl = abs(dot(ln, w)); let cs = max(dot(n, w), 0.0); E += l.color * (0.65 * area * cl * cs / (d2 + area * 0.4)); }
  let cor = hs - abs(p - c); let ao = (1.0 - 0.45 * exp(-(cor.x) * 1.3) * f32(abs(n.x) < 0.5)) * (1.0 - 0.45 * exp(-(cor.y) * 1.3) * f32(abs(n.y) < 0.5)) * (1.0 - 0.45 * exp(-(cor.z) * 1.3) * f32(abs(n.z) < 0.5));
  return alb * max(grime, 0.05) * ao * E / 3.14159;
}
// Skyline silhouettes with lit windows, for the city rig.
fn city(d: vec3f, c0: vec3f) -> vec3f {
  var c = c0; let az = atan2(d.z, d.x); let el = d.y / max(length(d.xz), 1e-4);
  for (var k = 0; k < 3; k++) { let fk = f32(k); let cells = 46.0 - fk * 13.0; let u = (az / 6.2831853 + 0.5) * cells; let i = vec2i(i32(floor(u)), k * 7 + i32(rig.seed)); let h = hash22(i); let x = fract(u); let hgt = (0.10 + 0.38 * h.x * h.x * h.x + 0.08 * h.y) * (0.65 + 0.3 * fk); let edge = smoothstep(0.0, 0.012, x - 0.04 * h.y) * smoothstep(0.0, 0.012, 1.0 - 0.05 * h.x - x);
    let inside = edge * smoothstep(0.002, -0.002, el - hgt) * step(-0.02, el); var b = mix(vec3f(0.012, 0.015, 0.026), vec3f(0.004, 0.005, 0.008), fk * 0.5) + rig.glow.rgb * 0.05 * exp(-max(el, 0.0) * 9.0);
    let wn = vec2f(x * (9.0 + floor(h.x * 7.0)), el * (62.0 - 12.0 * fk)); let wi = vec2i(floor(wn)); let wh = hash33(vec3i(wi, i.x * 31 + k)); let wf = fract(wn); let lit = step(0.70 - 0.12 * h.y, wh.x) * smoothstep(0.12, 0.2, wf.x) * smoothstep(0.9, 0.8, wf.x) * smoothstep(0.2, 0.3, wf.y) * smoothstep(0.85, 0.75, wf.y);
    b += lit * mix(vec3f(1.0, 0.62, 0.28), vec3f(0.75, 0.88, 1.0), step(0.72, wh.y)) * (0.15 + 1.3 * wh.z * wh.z) * (0.45 + 0.25 * fk); c = mix(c, b, inside); }
  return c;
}
fn radiance(d0: vec3f) -> vec3f {
  var d = d0; var refl = 1.0; var tintR = vec3f(1.0); let isCity = rig.kind == 1u;
  if (isCity && d.y < 0.0) { let n = fbm(vec3f(d.xz / max(-d.y, 0.02) * 3.0, 1.0), 4); d = normalize(vec3f(d.x + 0.02 * n, -d.y * (0.85 + 0.5 * n) , d.z)); refl = 0.14 + 0.5 * pow(1.0 - d.y, 5.0); }
  var c: vec3f; if (rig.room.x > 0.0) { c = roomColor(d); } else { c = baseSky(d); } if (isCity) { c = city(d, c); }
  for (var i = 0u; i < rig.count; i++) { c += emit(lights[i], vec3f(0.0), d); }
  return max(c, vec3f(0.0)) * refl * tintR * rig.gain;
}`;

const v4 = (c, w) => [...(c || [0, 0, 0]), w];
/**
 * Bake a rig to an equirect rgba16float Tex with full mips.
 * rig = { base:{zenith,horizon,nadir,power,bounce,glow:{color,power,az,el}}, room:{size,center,wall,floor,ceiling,ambient,detail,bay}, lights:[...], city:bool, gain, seed }
 */
export function bakeStudio(gpu, rig, { size = [2048, 1024], samples = 3, tex } = {}) {
  const b = rig.base || {}, g = b.glow || {}, r = rig.room, lights = rig.lights || [];
  const u = (gpu._rigU ||= gpu.uniforms('RigU', { zenith: 'vec4f', horizon: 'vec4f', nadir: 'vec4f', glow: 'vec4f', glowDir: 'vec4f', room: 'vec4f', roomC: 'vec4f', wall: 'vec4f', floorC: 'vec4f', ceil: 'vec4f', count: 'u32', kind: 'u32', seed: 'f32', gain: 'f32' }));
  u.set({ zenith: v4(b.zenith, b.power ?? 0.6), horizon: v4(b.horizon, b.bounce ?? 1), nadir: v4(b.nadir, b.nadirPower ?? 0.5), glow: v4(g.color, g.power ?? 8), glowDir: v4(dirOf(g.az ?? 0, g.el ?? 0), 0),
    room: v4(r?.size, r?.ambient ?? 0.02), roomC: v4(r?.center || (r ? [0, r.size[1] / 2 - 1.2, 0] : null), r?.detail ?? 0.5), wall: v4(r?.wall || [0.5, 0.5, 0.5], r?.bay ?? 0), floorC: v4(r?.floor || [0.25, 0.25, 0.25], r?.tile ?? 0), ceil: v4(r?.ceiling || [0.4, 0.4, 0.4], r?.bay ?? 0),
    count: lights.length, kind: rig.city ? 1 : 0, seed: rig.seed ?? 0, gain: rig.gain ?? 1 });
  const buf = gpu.buffer(pack(lights)); const out = bakeEquirect(gpu, { code, binds: { rig: u, lights: buf }, size, samples, tex, label: 'studio' }); gpu.flush(); gpu.device.queue.onSubmittedWorkDone().then(() => buf.destroy()); return out;
}
