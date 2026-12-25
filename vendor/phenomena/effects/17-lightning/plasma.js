/**
 * plasma.js — a few metres of lightning channel after the return stroke, simulated as hot, thermally expanding, conducting gas.
 *
 *  - low-Mach flow on a collocated grid: MacCormack advection, div v = (1/T) dT/dt (heating pushes air out, cooling pulls it back), red-black SOR
 *  - Joule heating: every horizontal slice carries the same current, shared between its cells by conductivity sigma(T).
 *    Heat per volume is therefore I^2 sigma / (sum sigma)^2: the current seeks the hot core, and a new stroke finds the old channel wherever the wind has carried it
 *  - radiative cooling ~T^4, conduction and buoyancy. Thin parts lose heat to conduction as 1/r^2 and go dark first: what survives is bead lightning
 * Temperatures are in kK. Standalone: core/gpu.js.
 */
import { V } from '../../core/math.js';

/** Colour and strength of the light of air at T kK: orange recombination and incandescence, pink H-alpha/N I, blue-white N II. */
export const plasmaGlowWGSL = /* wgsl */`fn plasmaGlow(T: f32) -> vec3f { var c = mix(vec3f(1.0, 0.26, 0.05), vec3f(1.0, 0.42, 0.36), smoothstep(3.4, 6.0, T)); c = mix(c, vec3f(0.86, 0.62, 1.0), smoothstep(6.0, 10.5, T)); c = mix(c, vec3f(0.66, 0.82, 1.0), smoothstep(11.0, 19.0, T)); return c * pow(T * 0.1, 3.4) * smoothstep(1.7, 4.2, T); }
`;
/** Lights gathered from the hot gas for lighting everything around it. */
export const BANDS = 12;
const code = (U) => /* wgsl */`
#include <noise>
${U.wgsl}${plasmaGlowWGSL}
@group(0) @binding(0) var<uniform> u: PU;
@group(0) @binding(1) var smp: sampler;
@group(0) @binding(2) var src: texture_3d<f32>;
@group(0) @binding(3) var orig: texture_3d<f32>;
@group(0) @binding(4) var dst: texture_storage_3d<rgba16float, write>;
@group(0) @binding(5) var<storage, read> path: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> slice: array<atomic<u32>>;
@group(0) @binding(7) var<storage, read_write> div: array<f32>;
@group(0) @binding(8) var<storage, read_write> prs: array<f32>;
@group(0) @binding(9) var mist: texture_3d<f32>;
fn ix(p: vec3i) -> u32 { let q = vec3u(clamp(p, vec3i(0), vec3i(u.n) - 1)); return q.x + u.n.x * (q.y + u.n.y * q.z); }
fn world(i: vec3u) -> vec3f { return u.lo + (vec3f(i) + 0.5) * u.h; }
fn sigma(T: f32) -> f32 { return pow(max(T - 2.4, 0.0) / 9.0, 1.5); }
fn at(t: texture_3d<f32>, p: vec3i) -> vec4f { return textureLoad(t, clamp(p, vec3i(0), vec3i(u.n) - 1), 0); }
fn wind(p: vec3f) -> vec3f { return vec3f(u.wind * (0.35 + 0.65 * smoothstep(0.0, 2.5, p.y)), 0.0, 0.0); }

@compute @workgroup_size(4, 4, 4) fn init(@builtin(global_invocation_id) i: vec3u) { if (any(i >= u.n)) { return; } let p = world(i); var T = 0.3;
  for (var k = 0u; k + 1u < u.points; k++) { let a = path[k]; let b = path[k + 1u]; let ab = b.xyz - a.xyz; let s = clamp(dot(p - a.xyz, ab) / dot(ab, ab), 0.0, 1.0); let r = mix(a.w, b.w, s); let d = length(p - a.xyz - ab * s) / r; T = max(T, 0.3 + 6.4 * exp(-d * d)); }
  let v = curl(p * 1.1 + 3.0) * 0.5 + curl(p * 3.1) * 0.32 + curl(p * 8.3) * 0.2; textureStore(dst, i, vec4f(wind(p) + v * u.turbulence * smoothstep(0.0, 0.4, p.y), T)); }

@compute @workgroup_size(4, 4, 4) fn gather(@builtin(global_invocation_id) i: vec3u) { if (any(i >= u.n)) { return; } let T = textureLoad(src, i, 0).w; if (T < 1.8) { return; } let c = plasmaGlow(T) * 256.0; let b = i.y * ${BANDS}u / u.n.y * 6u; let w = c.x + c.y + c.z;
  atomicAdd(&slice[b], u32(c.x)); atomicAdd(&slice[b + 1u], u32(c.y)); atomicAdd(&slice[b + 2u], u32(c.z)); atomicAdd(&slice[b + 3u], u32(w * 0.25 * f32(i.x) / f32(u.n.x))); atomicAdd(&slice[b + 4u], u32(w * 0.25 * f32(i.z) / f32(u.n.z))); atomicAdd(&slice[b + 5u], u32(w * 0.25)); }

// Vapour: fine water spray thrown up where the current enters the film
@compute @workgroup_size(4, 4, 4) fn advect(@builtin(global_invocation_id) i: vec3u) { if (any(i >= u.n)) { return; } let c = vec3f(i) + 0.5; let N = vec3f(u.n); let v0 = textureLoad(orig, i, 0).xyz; let k = u.dt / u.h; let mid = c - 0.5 * k * v0; let v = textureSampleLevel(orig, smp, mid / N, 0.0).xyz; textureStore(dst, i, textureSampleLevel(src, smp, (c - k * v) / N, 0.0)); }
@compute @workgroup_size(4, 4, 4) fn correct(@builtin(global_invocation_id) i: vec3u) { if (any(i >= u.n)) { return; } let c = vec3f(i) + 0.5; let N = vec3f(u.n); let k = u.dt / u.h; let v = textureLoad(orig, i, 0).xyz; let q = textureLoad(src, i, 0); let back = textureSampleLevel(src, smp, (c + k * v) / N, 0.0);
  let b = vec3i(floor(c - k * v - 0.5)); var lo = vec4f(1e9); var hi = vec4f(-1e9); for (var j = 0; j < 8; j++) { let s = at(orig, b + vec3i(j & 1, (j >> 1) & 1, j >> 2)); lo = min(lo, s); hi = max(hi, s); } textureStore(dst, i, clamp(q + 0.5 * (textureLoad(orig, i, 0) - back), lo, hi)); }
@compute @workgroup_size(4, 4, 4) fn conductance(@builtin(global_invocation_id) i: vec3u) { if (any(i >= u.n)) { return; } let s = sigma(textureLoad(src, i, 0).w); if (s > 0.0) { atomicAdd(&slice[i.y], u32(s * 512.0)); } }
@compute @workgroup_size(4, 4, 4) fn react(@builtin(global_invocation_id) i: vec3u) { if (any(i >= u.n)) { return; } let q = vec3i(i); let p = world(i); var s = textureLoad(src, i, 0); let T0 = max(s.w, 0.3); var T = T0; var nb = array<vec4f, 6>(at(src, q + vec3i(1,0,0)), at(src, q - vec3i(1,0,0)), at(src, q + vec3i(0,1,0)), at(src, q - vec3i(0,1,0)), at(src, q + vec3i(0,0,1)), at(src, q - vec3i(0,0,1)));
  let area = f32(atomicLoad(&slice[i.y])) / 512.0 * u.h * u.h + 4e-4; T += u.dt * u.power * sigma(T) / (area * area) * max(0.0, 1.0 - T / 34.0) ; T = min(T, max(33.0, T0));
  let lap = nb[0].w + nb[1].w + nb[2].w + nb[3].w + nb[4].w + nb[5].w - 6.0 * T0; T += u.conduct * u.dt / (u.h * u.h) * lap;
  let x = T * 0.1; let rad = u.cool * x * x * x * 330.0; T = 0.3 + (T - 0.3) * exp(-u.dt * (rad / 10.0 + 9.0));
  var v = s.xyz; v.y += u.dt * u.buoy * (1.0 - 0.3 / T); let edge = min(min(p.x - u.lo.x, u.lo.x + u.h * f32(u.n.x) - p.x), min(p.z - u.lo.z, u.lo.z + u.h * f32(u.n.z) - p.z)); let w = wind(p); v = mix(w, v, smoothstep(0.0, 0.25, edge)); T = mix(0.3, T, smoothstep(0.0, 0.12, edge)); if (i.y == 0u) { v.y = max(v.y, 0.0); }
  textureStore(dst, i, vec4f(clamp(v, vec3f(-60.0), vec3f(60.0)), T));
  div[ix(q)] = clamp((T - T0) / (u.dt * T0), -160.0, 700.0) * u.expand; }
@compute @workgroup_size(4, 4, 4) fn divergence(@builtin(global_invocation_id) i: vec3u) { if (any(i >= u.n)) { return; } let q = vec3i(i); var dn = at(src, q - vec3i(0,1,0)).y; if (i.y == 0u) { dn = 0.0; }
  let d = (at(src, q + vec3i(1,0,0)).x - at(src, q - vec3i(1,0,0)).x + at(src, q + vec3i(0,1,0)).y - dn + at(src, q + vec3i(0,0,1)).z - at(src, q - vec3i(0,0,1)).z) / (2.0 * u.h); div[ix(q)] = d - div[ix(q)]; }
@compute @workgroup_size(8, 8, 4) fn relax(@builtin(global_invocation_id) j: vec3u) { let i = vec3u(j.x * 2u + ((j.y + j.z + u.parity) & 1u), j.y, j.z); if (any(i >= u.n)) { return; } let q = vec3i(i); var s = 0.0;
  if (i.x > 0u) { s += prs[ix(q - vec3i(1,0,0))]; } if (i.x + 1u < u.n.x) { s += prs[ix(q + vec3i(1,0,0))]; } if (i.y + 1u < u.n.y) { s += prs[ix(q + vec3i(0,1,0))]; } s += prs[ix(q - vec3i(0,1,0))]; if (i.z > 0u) { s += prs[ix(q - vec3i(0,0,1))]; } if (i.z + 1u < u.n.z) { s += prs[ix(q + vec3i(0,0,1))]; }
  let k = ix(q); prs[k] += 1.72 * ((s - u.h * u.h * div[k]) / 6.0 - prs[k]); }
@compute @workgroup_size(4, 4, 4) fn project(@builtin(global_invocation_id) i: vec3u) { if (any(i >= u.n)) { return; } let q = vec3i(i); var s = textureLoad(src, i, 0); let g = vec3f(prs[ix(q + vec3i(1,0,0))] - prs[ix(q - vec3i(1,0,0))], prs[ix(q + vec3i(0,1,0))] - prs[ix(q - vec3i(0,1,0))], prs[ix(q + vec3i(0,0,1))] - prs[ix(q - vec3i(0,0,1))]) / (2.0 * u.h); textureStore(dst, i, vec4f(s.xyz - g, s.w)); }
@compute @workgroup_size(4, 4, 4) fn spray(@builtin(global_invocation_id) i: vec3u) { if (any(i >= u.n)) { return; } let p = world(i); var m = textureLoad(src, i, 0).x; let a = path[0].xyz + vec3f(u.drift, 0.0, 0.0); let r = length((p - a) * vec3f(1.0, 1.6, 1.0)); let k = 0.5 + 0.9 * gnoise(p * 9.0 + u.time * 40.0);
  m += u.dt * u.steam * exp(-r * r / 0.05) * max(k, 0.0); textureStore(dst, i, vec4f(m * exp(-u.dt * 2.5), 0.0, 0.0, 0.0)); }
`;
const FIELDS = { n: 'vec3u', points: 'u32', lo: 'vec3f', h: 'f32', dt: 'f32', wind: 'f32', turbulence: 'f32', power: 'f32', conduct: 'f32', cool: 'f32', buoy: 'f32', expand: 'f32', steam: 'f32', time: 'f32', drift: 'f32', parity: 'u32' };

export class PlasmaChannel {
  /** @param o.size [x,y,z] metres, floor at y = 0   @param o.cell grid spacing (m)   @param o.path [[x,y,z,radius], ...] initial channel */
  constructor(gpu, { size = [3.2, 5.8, 2.4], cell = 0.02, path, wind = 4, turbulence = 2.8, conduct = 0.0025, cool = 1, buoy = 30, expand = 0.8, iterations = 16 }) {
    this.gpu = gpu; this.n = size.map((s) => Math.ceil(s / cell / 8) * 8); this.h = cell; this.lo = [-this.n[0] * cell / 2, 0, -this.n[2] * cell / 2]; this.size = this.n.map((k) => k * cell); this.path = path; this.iterations = iterations; this.time = 0;
    const cells = this.n[0] * this.n[1] * this.n[2], T = (label) => gpu.texture({ label, size: this.n, format: 'rgba16float' });
    this.state = T('plasma'); this.prev = T('plasma-prev'); this.a = T('plasma-a'); this.b = T('plasma-b'); this.mist = gpu.pingpong({ size: this.n, format: 'rgba16float' });
    this.bands = gpu.buffer(BANDS * 24); this.div = gpu.buffer(cells * 4); this.prs = gpu.buffer(cells * 4); this.slice = gpu.buffer(this.n[1] * 4); this.pathBuf = gpu.buffer(new Float32Array(path.flat()));
    const base = { n: this.n, points: path.length, lo: this.lo, h: cell, wind, turbulence, conduct, cool, buoy, expand }; this.wind = wind; this.U = gpu.uniforms('PU', FIELDS, base); this.R = [0, 1].map((parity) => gpu.uniforms('PU', FIELDS, { ...base, parity }));
    const src = code(this.U); this.k = Object.fromEntries(['init', 'advect', 'correct', 'conductance', 'react', 'divergence', 'relax', 'project', 'spray', 'gather'].map((entry) => [entry, gpu.kernel({ code: src, entry, label: 'plasma-' + entry })]));
    this.k.init.over({ u: this.U, dst: this.state, path: this.pathBuf }, this.n); gpu.copyTex(this.state, this.prev);
  }
  /** One step. power: squared channel current in heating units (about 0.3 lifts the core by 20 kK per ms); steam: spray source. */
  step(dt, power, steam = 0) {
    const { k, n, gpu, U } = this, smp = gpu.samplers.linear; const t = this.prev; this.prev = this.state; this.state = t; U.set({ dt, power, steam, time: this.time, drift: this.time * this.wind * 0.35 }); const S = this.prev;
    k.advect.over({ u: U, smp, src: S, orig: S, dst: this.a }, n); k.correct.over({ u: U, smp, src: this.a, orig: S, dst: this.b }, n); k.advect.over({ u: U, smp, src: this.mist.read, orig: S, dst: this.mist.write }, n); this.mist.swap(); k.spray.over({ u: U, src: this.mist.read, dst: this.mist.write, path: this.pathBuf }, n); this.mist.swap();
    gpu.clear(this.slice); k.conductance.over({ u: U, src: this.b, slice: this.slice }, n); k.react.over({ u: U, src: this.b, dst: this.a, slice: this.slice, div: this.div }, n); k.divergence.over({ u: U, src: this.a, div: this.div }, n);
    const half = [n[0] / 2, n[1], n[2]]; for (let i = 0; i < this.iterations; i++) for (const R of this.R) k.relax.over({ u: R, div: this.div, prs: this.prs }, half);
    k.project.over({ u: U, src: this.a, dst: this.state, prs: this.prs }, n); this.time += dt;
  }
  /** Reads back where and how strongly the channel shines: [{ pos, rgb }], rgb = integral of emission over volume (m^3). */
  async lights() {
    this.gpu.clear(this.bands); this.k.gather.over({ u: this.U, src: this.state, slice: this.bands }, this.n); const d = await this.gpu.read(this.bands, Uint32Array), v = this.h ** 3 / 256, out = [];
    for (let b = 0; b < BANDS; b++) { const o = b * 6, w = d[o + 5] || 1; out.push({ pos: [this.lo[0] + d[o + 3] / w * this.size[0], (b + 0.5) / BANDS * this.size[1], this.lo[2] + d[o + 4] / w * this.size[2]], rgb: [d[o] * v, d[o + 1] * v, d[o + 2] * v] }); } return out;
  }
  destroy() { for (const x of [this.state, this.prev, this.a, this.b, this.mist, this.div, this.prs, this.slice, this.bands, this.pathBuf, this.U, ...this.R]) x.destroy(); }
}

/** Tortuous path from the ground to the top of the box with a varying radius (which later decides where the beads sit). */
export function channelPath(rng, { height = 6, wander = 0.34, rough = 0.16, radius = 0.036, levels = 6 } = {}) {
  let p = [[0, -0.05, 0], [rng.range(-0.5, 0.5) * wander, height * 0.27, rng.range(-0.5, 0.5) * wander], [rng.range(-1, 1) * wander, height * 0.62, rng.range(-0.6, 0.6) * wander], [rng.range(-1, 1) * wander, height, rng.range(-0.6, 0.6) * wander]];
  for (let l = 0; l < levels - 1; l++) { const q = [p[0]]; for (let i = 1; i < p.length; i++) { const a = p[i - 1], b = p[i], L = V.dist(a, b); q.push([(a[0] + b[0]) / 2 + rng.gauss() * L * rough, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2 + rng.gauss() * L * rough * 0.7], b); } p = q; }
  let s = 0; return p.map((a) => { s = 0.86 * s + 0.5 * rng.gauss(); return [...a, radius * Math.exp(0.55 * Math.max(-1.3, Math.min(1.6, s)))]; });
}

/** Emission of the hot gas and a ray march through the box. Needs plasmaGlowWGSL, a `plasmaLight(p) -> vec3f`, `plasA`, `plasB` (two states), `mistTex`, `smp`. */
export const plasmaWGSL = /* wgsl */`
// B-spline filtered temperature (8 linear taps): no voxel stairs on the steep rim of the core
fn plasmaT(q: vec3f, alpha: f32) -> f32 { let N = vec3f(textureDimensions(plasA)); let x = q * N - 0.5; let i = floor(x); let f = x - i; let w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0; let w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0; let w3 = f * f * f / 6.0; let w2 = 1.0 - w0 - w1 - w3; let g0 = w0 + w1; let g1 = w2 + w3; let a = (i - 0.5 + w1 / g0) / N; let b = (i + 1.5 + w3 / g1) / N; var s = 0.0;
  for (var k = 0; k < 8; k++) { let o = vec3f(f32(k & 1), f32((k >> 1) & 1), f32(k >> 2)); let p = mix(a, b, o); let w = mix(g0, g1, o); s += w.x * w.y * w.z * mix(textureSampleLevel(plasA, smp, p, 0.0).w, textureSampleLevel(plasB, smp, p, 0.0).w, alpha); } return s; }
struct Plasma { c: vec3f, a: f32 }
fn marchPlasma(o: vec3f, d: vec3f, lo: vec3f, size: vec3f, h: f32, alpha: f32, j: f32, gain: f32) -> Plasma {
  let inv = 1.0 / d; let t0 = (lo - o) * inv; let t1 = (lo + size - o) * inv; let a = min(t0, t1); let b = max(t0, t1); let tn = max(max(a.x, a.y), max(a.z, 0.0)); let tf = min(b.x, min(b.y, b.z)); var r = Plasma(vec3f(0.0), 0.0); if (tn >= tf) { return r; }
  var T = 1.0; var t = tn + h * j; for (var i = 0; i < 420; i++) { if (t > tf || T < 0.02) { break; } let p = o + d * t; let q = (p - lo) / size; var k = textureSampleLevel(plasB, smp, q, 0.0).w; if (k > 0.9) { k = plasmaT(q, alpha); } let m = textureSampleLevel(mistTex, smp, q, 0.0).x; let ds = h * select(1.6, 0.8, k > 1.2);
    let e = plasmaGlow(k) * gain; let x = m * 1.6; let op = 1.0 - exp(-(x + pow(k * 0.06, 3.0) * 5.0) * ds); var s = e * ds * 14.0; if (m > 0.003) { s += plasmaLight(p) * x * ds; } r.c += T * s; T *= 1.0 - op; t += ds; }
  r.a = 1.0 - T; return r; }
`;
