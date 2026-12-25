/**
 * lib/particles/points.js — HDR additive point renderer for tens of millions of points.
 *
 * Each point is a tiny light with a total flux. Three energy-equivalent paths, chosen per point and per frame:
 *   in focus            -> one sub-pixel splat (bilinear or quadratic B-spline) through 64-bit fixed-point atomics
 *   blurred, dim        -> K stratified lens/shutter samples into a pyramid level matched to the blur size
 *   blurred, bright     -> one analytic aperture-shaped disc (or motion-swept capsule), rasterised at full resolution
 */
import { spread, LINEAR } from './util.js';
import { RadixSort } from './sort.js';

const LEVELS = 6, SCALE = 65536;
export const POINT_STRUCT = /* wgsl */`
struct Point { pos: vec3f, radius: f32, color: vec3f, vel: vec3f }
`;
const LENS = /* wgsl */`
const LPI = 3.14159265359;
// Radius of the aperture polygon at angle th, relative to the circumscribed circle.
fn bladeRadius(th: f32) -> f32 { if (u.blades < 3.0) { return 1.0; } let s = 6.28318530718 / u.blades; let a = fract((th + u.bladeAngle) / s) * s - 0.5 * s; return mix(cos(0.5 * s) / cos(a), 1.0, u.bladeRound); }
// Transmission at lens point o (unit disc), m = mean value over the disc is 1 by construction. rho = |o| / bladeRadius.
fn rimWeight(rho: f32) -> f32 { return max(0.0, 1.0 + u.rim * (2.0 * rho * rho - 1.0)); }
fn catEye(o: vec2f, ndc: vec2f) -> f32 { let q = o + ndc * u.catEye; return smoothstep(1.03, 0.97, length(q)); }
`;
const FIELDS = { res: 'vec2f', first: 'u32', count: 'u32', frame: 'u32', sub: 'u32', subCount: 'u32', taps: 'u32', maxTaps: 'u32', heroCap: 'u32', hiOff: 'u32', kernel: 'u32', gain: 'f32', refDistance: 'f32', aperture: 'f32', focus: 'f32', shutter: 'f32', maxCoc: 'f32', heroThreshold: 'f32', detail: 'f32', blades: 'f32', bladeAngle: 'f32', bladeRound: 'f32', rim: 'f32', catEye: 'f32', squeeze: 'f32', lensNorm: 'f32', useDepth: 'u32', lv: `vec4u[${LEVELS}]` };

export const POINT_DEFAULTS = {
  gain: 1,             // multiplies every point's flux
  refDistance: 0,      // >0: physical 1/d^2 falloff, flux is as given at this distance
  aperture: undefined, // lens radius in metres; default: view.aperture (0 when the effect uses lens:'global')
  focus: undefined,    // focus distance along the view axis; default: view.focus
  shutter: 0,          // seconds of motion blur along point.vel, centred on the current time
  taps: 12,            // lens samples per dim blurred point
  maxTaps: 48,         // upper bound including motion samples
  detail: 5,           // minimum blur radius, in pyramid pixels, of the sampled path. Higher = crisper and slower
  heroThreshold: 0.02, // discs whose own radiance exceeds this are drawn analytically
  maxCoc: 0.12,        // clamp of the blur radius, fraction of image height
  filter: 'bilinear',  // 'bilinear' | 'bspline' (3x3, no shimmer without sub-frame jitter)
  blades: 0, bladeAngle: 0, bladeRound: 0.15, // aperture polygon: 0 = circular; bladeRound 0..1 curves the edges
  rim: 0,              // -1..1 spherical aberration: >0 bright edge, <0 soft edge
  catEye: 0,           // 0..1 mechanical vignetting toward the frame corners
  squeeze: 1,          // >1 anamorphic: ovals this many times taller than wide
};

export class PointRenderer {
  /**
   * @param {object} o
   * @param {string} o.code     WGSL with `fn point(i: u32) -> Point` and its own bindings in @group(1)
   * @param {number} o.width @param {number} o.height  target size
   * @param {number} [o.heroCapacity=131072] max analytic discs per frame; the rest fall back to sampling
   */
  constructor(gpu, { code, width, height, heroCapacity = 131072 }) {
    this.gpu = gpu; this.width = width; this.height = height; this.cap = heroCapacity; this.lv = []; let off = 0;
    for (let l = 0; l < LEVELS; l++) { const w = Math.ceil(width / 2 ** l), h = Math.ceil(height / 2 ** l); this.lv.push([off, w, h, 0]); off += w * h * 3; }
    this.hiOff = off; this.acc = gpu.buffer(off * 8, { label: 'point-acc' });
    this.tex = this.lv.map(([, w, h]) => gpu.texture({ size: [w, h], format: 'rgba16float' })); this.black = gpu.texture({ size: [1, 1], format: 'rgba16float' }); this.noDepth = gpu.texture({ size: [1, 1], format: 'depth32float' });
    this.heroes = gpu.buffer(heroCapacity * 48); this.hKey = gpu.buffer(heroCapacity * 4); this.hOrd = gpu.buffer(heroCapacity * 4); this.args = gpu.buffer(16); this.sort = new RadixSort(gpu, heroCapacity);
    this.U = gpu.uniforms('PointU', FIELDS, { res: [width, height], lv: this.lv, hiOff: off, heroCap: heroCapacity });
    this.splat = gpu.kernel({ label: 'point-splat', code: /* wgsl */`
#include <view>
#include <hash>
${this.U.wgsl}${POINT_STRUCT}${LINEAR}
struct Hero { c: vec4f, ab: vec4f, z: vec4f }
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<uniform> u: PointU;
@group(0) @binding(2) var<storage, read_write> acc: array<atomic<u32>>;
@group(0) @binding(3) var<storage, read_write> heroes: array<Hero>;
@group(0) @binding(4) var<storage, read_write> hKey: array<u32>;
@group(0) @binding(5) var<storage, read_write> hArgs: array<atomic<u32>>;
@group(0) @binding(6) var sceneDepth: texture_depth_2d;
${LENS}
${code}
// 32.32 split accumulator: the low word is Q16.16; wrap-around carries into the high word. Stochastic rounding keeps dim splats unbiased.
fn add(o: u32, c: vec3f, dither: f32) { for (var k = 0u; k < 3u; k++) { let q = u32(min(c[k] * ${SCALE}.0 + dither, 4.29e9)); if (q > 0u) { let old = atomicAdd(&acc[o + k], q); if (old > 0xffffffffu - q) { atomicAdd(&acc[o + k + u.hiOff], 1u); } } } }
fn deposit(l: u32, p: vec2f, c: vec3f, s: ptr<function, u32>) {
  let L = u.lv[l]; let dim = vec2i(L.yz);
  if (u.kernel == 0u || l > 0u) {
    let q = p - 0.5; let i = vec2i(floor(q)); let f = q - floor(q);
    for (var y = 0; y < 2; y++) { for (var x = 0; x < 2; x++) { let j = i + vec2i(x, y); if (any(j < vec2i(0)) || any(j >= dim)) { continue; } let w = select(1.0 - f.x, f.x, x == 1) * select(1.0 - f.y, f.y, y == 1); add(L.x + u32(j.y * dim.x + j.x) * 3u, c * w, rand(s)); } }
  } else {
    let i = vec2i(floor(p)); let f = p - floor(p) - 0.5; let wx = vec3f(0.5 * (0.5 - f.x) * (0.5 - f.x), 0.75 - f.x * f.x, 0.5 * (0.5 + f.x) * (0.5 + f.x)); let wy = vec3f(0.5 * (0.5 - f.y) * (0.5 - f.y), 0.75 - f.y * f.y, 0.5 * (0.5 + f.y) * (0.5 + f.y));
    for (var y = 0; y < 3; y++) { for (var x = 0; x < 3; x++) { let j = i + vec2i(x, y) - 1; if (any(j < vec2i(0)) || any(j >= dim)) { continue; } add(L.x + u32(j.y * dim.x + j.x) * 3u, c * wx[x] * wy[y], rand(s)); } }
  }
}
fn toPx(c: vec4f) -> vec2f { return (c.xy / c.w * vec2f(0.5, -0.5) + 0.5) * u.res; }
fn hidden(p: vec2f, z: f32) -> bool { if (u.useDepth == 0u) { return false; } let q = vec2i(floor(p)); if (any(q < vec2i(0)) || any(q >= vec2i(u.res))) { return false; } return z > textureLoad(sceneDepth, q, 0); }
@compute @workgroup_size(64) fn main(@builtin(local_invocation_index) li: u32, @builtin(workgroup_id) w: vec3u, @builtin(num_workgroups) nw: vec3u) {
  let n0 = linGroup(w, nw) * 64u + li; if (n0 >= u.count) { return; } let i = n0 + u.first;
  let P = point(i); if (!(max(P.color.r, max(P.color.g, P.color.b)) > 0.0)) { return; }
  let cc = view.viewProj * vec4f(P.pos, 1.0); if (cc.w < view.near) { return; }
  let pxPerM = 0.5 * u.res.y / (view.tanHalfFov * cc.w); let ndc = cc.xy / cc.w;
  let sgn = select(1.0, -1.0, cc.w < u.focus);
  let coc = min(u.aperture * abs(cc.w / u.focus - 1.0) * pxPerM, u.maxCoc * u.res.y); let rp = P.radius * pxPerM; let r = sqrt(coc * coc + rp * rp);
  let ctr = toPx(cc); var a = ctr; var b = ctr;
  if (u.shutter > 0.0) { let h = P.vel * u.shutter * 0.5; let c0 = view.viewProj * vec4f(P.pos - h, 1.0); let c1 = view.viewProj * vec4f(P.pos + h, 1.0); if (min(c0.w, c1.w) > view.near) { a = toPx(c0); b = toPx(c1); } }
  let m = r + 2.0; if (any(max(a, b) < vec2f(-m)) || any(min(a, b) > u.res + m)) { return; }
  var flux = P.color * u.gain; if (u.refDistance > 0.0) { let q = u.refDistance / cc.w; flux *= q * q; }
  let len = distance(a, b); let z = cc.z / cc.w; let peak = max(flux.r, max(flux.g, flux.b));
  var s = pcg(i ^ pcg(u.frame * 8191u + u.sub + 1u)); 
  let area = LPI * r * r * u.lensNorm + 2.0 * r * len + 1.0;
  if ((r > 0.6 || len > 1.5) && peak > u.heroThreshold * area && u.heroCap > 0u) {
    let slot = atomicAdd(&hArgs[1], 1u);
    if (slot < u.heroCap) { heroes[slot] = Hero(vec4f(flux, max(r, 1.0) * sgn), vec4f(a, b), vec4f(z, ndc, 0.0)); hKey[slot] = ~i; return; }
  }
  if (r < 0.6 && len < 0.8) { if (!hidden(ctr, z)) { deposit(0u, ctr, flux, &s); } return; }
  let l = u32(clamp(floor(log2(max(r / u.detail, 1.0))), 0.0, ${LEVELS - 1}.0)); let inv = 1.0 / f32(1u << l);
  let n = u32(clamp(max(min(ceil(r * r * 1.5), f32(u.taps)), ceil(len * inv / 0.75)), 1.0, f32(u.maxTaps)));
  let hp = pcg(i * 3u + 7u); let off = vec3f(u2f(hp), u2f(pcg(hp + 1u)), u2f(pcg(hp + 2u))) + f32(u.frame % 1024u) * vec3f(0.6180339887, 0.4142135624, 0.7320508076); let e = flux / f32(n);
  let phase = fract(off.z + f32(u.sub) * 0.6180339887);
  for (var k = 0u; k < n; k++) { // R2 lens sequence shared by all sub-frames; the shutter is stepped evenly (random phase), so thin streaks do not bead
    let q = fract(off + f32(k * u.subCount + u.sub) * vec3f(0.7548776662, 0.5698402910, 0.0));
    let rho = sqrt(q.x); let th = 6.28318530718 * q.y; let br = bladeRadius(th); let o = vec2f(cos(th), sin(th)) * rho * br * sgn;
    let wt = br * br / u.lensNorm * rimWeight(rho) * select(1.0, catEye(o, ndc), u.catEye > 0.0);
    let p = mix(a, b, (f32(k) + phase) / f32(n)) + o * r * vec2f(1.0 / u.squeeze, 1.0);
    if (wt > 0.0 && !hidden(p, z)) { deposit(l, p * inv, e * wt, &s); }
  }
}` });
    this.fix = gpu.kernel({ label: 'point-args', code: /* wgsl */`${this.U.wgsl} @group(0) @binding(0) var<storage, read_write> hArgs: array<u32>; @group(0) @binding(1) var<storage, read_write> hOrd: array<u32>; @group(0) @binding(2) var<uniform> u: PointU; @compute @workgroup_size(1) fn main() { hArgs[0] = 6u; hArgs[1] = min(hArgs[1], u.heroCap); hArgs[2] = 0u; hArgs[3] = 0u; }` });
    this.ident = gpu.kernel({ label: 'point-ident', code: `@group(0) @binding(0) var<storage, read_write> hOrd: array<u32>; @compute @workgroup_size(256) fn main(@builtin(global_invocation_id) g: vec3u) { if (g.x < arrayLength(&hOrd)) { hOrd[g.x] = g.x; } }` });
    this.RU = gpu.uniforms('ResolveU', { off: 'u32', w: 'u32', hi: 'u32', top: 'u32', tex: 'vec2f' });
    const res = (blend) => ({ code: /* wgsl */`${this.RU.wgsl}
@group(0) @binding(0) var<storage, read> acc: array<u32>; @group(0) @binding(1) var<uniform> r: ResolveU; @group(0) @binding(2) var up: texture_2d<f32>; @group(0) @binding(3) var smp: sampler;
@fragment fn fs(in: FsIn) -> @location(0) vec4f { let i = r.off + (u32(in.pos.y) * r.w + u32(in.pos.x)) * 3u;
  var c = vec3f(f32(acc[i]), f32(acc[i + 1u]), f32(acc[i + 2u])) / ${SCALE}.0 + vec3f(f32(acc[i + r.hi]), f32(acc[i + 1u + r.hi]), f32(acc[i + 2u + r.hi])) * 65536.0;
  if (r.top == 0u) { let p = in.pos.xy * 0.5; for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) { c += textureSampleLevel(up, smp, (p + vec2f(f32(x), f32(y))) * r.tex, 0.0).rgb * f32((2 - abs(x)) * (2 - abs(y))) / 64.0; } } }
  return vec4f(min(c, vec3f(3e4)), 0.0); }`, label: 'point-resolve', targets: [blend ? { format: 'rgba16float', blend: 'add' } : 'rgba16float'] });
    this.resolve = gpu.screen(res(false)); this.resolveAdd = gpu.screen(res(true));
    this.hero = gpu.raster({ label: 'point-hero', targets: [{ format: 'rgba16float', blend: 'add' }], code: /* wgsl */`${this.U.wgsl}
struct Hero { c: vec4f, ab: vec4f, z: vec4f }
@group(0) @binding(0) var<uniform> u: PointU; @group(0) @binding(1) var<storage, read> heroes: array<Hero>; @group(0) @binding(2) var<storage, read> hOrd: array<u32>; @group(0) @binding(3) var sceneDepth: texture_depth_2d;
${LENS}
struct V { @builtin(position) pos: vec4f, @location(0) @interpolate(flat) id: u32 }
@vertex fn vs(@builtin(vertex_index) v: u32, @builtin(instance_index) inst: u32) -> V {
  let id = hOrd[u.heroCap - 1u - inst]; let h = heroes[id]; let q = vec2f(f32(v == 1u || v == 2u || v == 4u), f32(v == 2u || v == 4u || v == 5u)) * 2.0 - 1.0;
  let d = h.ab.zw - h.ab.xy; let len = length(d); let t = select(vec2f(1.0, 0.0), d / max(len, 1e-6), len > 0.01); let R = abs(h.c.w) + 1.5;
  let p = 0.5 * (h.ab.xy + h.ab.zw) + t * q.x * (0.5 * len + R) + vec2f(-t.y, t.x) * q.y * R; var o: V; o.pos = vec4f(p / u.res * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.5, 1.0); o.id = id; return o; }
fn disc(p: vec2f, r: f32, sg: f32, ndc: vec2f) -> f32 { let o = p / r * vec2f(u.squeeze, 1.0); let br = bladeRadius(atan2(o.y * sg, o.x * sg)); let rho = length(o) / br; let cov = clamp((1.0 - rho) * r * br + 0.5, 0.0, 1.0); if (cov <= 0.0) { return 0.0; }
  return cov * rimWeight(min(rho, 1.0)) * select(1.0, catEye(o, ndc), u.catEye > 0.0) * u.squeeze / (LPI * r * r * u.lensNorm); }
@fragment fn fs(in: V) -> @location(0) vec4f { let h = heroes[in.id]; let r = abs(h.c.w); let sg = sign(h.c.w); let p = in.pos.xy;
  if (u.useDepth != 0u && h.z.x > textureLoad(sceneDepth, vec2i(p), 0)) { discard; }
  let d = h.ab.zw - h.ab.xy; let len = length(d); var k = 0.0;
  if (len < 0.5) { k = disc(p - 0.5 * (h.ab.xy + h.ab.zw), r, sg, h.z.yz); }
  else if (len < 3.0 * r) { for (var i = 0; i < 12; i++) { k += disc(p - h.ab.xy - d * (f32(i) + 0.5) / 12.0, r, sg, h.z.yz) / 12.0; } }
  else { let t = d / len; let q = p - h.ab.xy; let x = dot(q, t); let y = dot(q, vec2f(-t.y, t.x)); let hh = sqrt(max(r * r - y * y, 0.0)); k = max(min(x + hh, len) - max(x - hh, 0.0), 0.0) / (len * LPI * r * r); }
  return vec4f(h.c.rgb * k, 0.0); }` });
  }
  /** Mean transmitted area of the aperture polygon relative to the full disc. */
  _lensNorm(o) { if (o.blades < 3) return 1; const s = 2 * Math.PI / o.blades; let a = 0; for (let i = 0; i < 64; i++) { const t = ((i + 0.5) / 64 - 0.5) * s, r = Math.cos(s / 2) / Math.cos(t) * (1 - o.bladeRound) + o.bladeRound; a += r * r / 64; } return a; }
  /**
   * Add `count` points to `target` (rgba16float, content is kept).
   * @param {object} o { target, view, binds, count, first=0, depth?: depth32float Tex, chunk?, ...POINT_DEFAULTS overrides }
   */
  render({ target, view, binds = {}, count, first = 0, depth = null, chunk = 8388608, ...opt }) {
    const g = this.gpu, o = { ...POINT_DEFAULTS, ...opt }, v = view.values, res = (this.height / 1080) ** 2;
    this.U.set({ gain: o.gain * res, refDistance: o.refDistance, aperture: o.aperture ?? v.aperture, focus: o.focus ?? v.focus, shutter: o.shutter, taps: o.taps, maxTaps: o.maxTaps, detail: o.detail, heroThreshold: o.heroThreshold, maxCoc: o.maxCoc, kernel: o.filter === 'bspline' ? 1 : 0, blades: o.blades, bladeAngle: o.bladeAngle, bladeRound: o.bladeRound, rim: o.rim, catEye: o.catEye, squeeze: o.squeeze, lensNorm: this._lensNorm(o), useDepth: depth ? 1 : 0, frame: v.frame, sub: v.sub, subCount: v.subCount });
    g.clear(this.acc); g.clear(this.args); g.clear(this.hKey); const dt = depth || this.noDepth; if (!depth && !this._dz) { this._dz = true; g.pass([], { depth: this.noDepth }).end(); }
    for (let a = 0; a < count; a += chunk) { const n = Math.min(chunk, count - a); this.U.set({ first: first + a, count: n }); this.splat.run({ view, u: this.U, acc: this.acc, heroes: this.heroes, hKey: this.hKey, hArgs: this.args, sceneDepth: dt, ...binds }, ...spread(Math.ceil(n / 64))); }
    for (let l = LEVELS - 1; l >= 0; l--) {
      const [off, w] = this.lv[l], up = this.tex[l + 1] || this.black; this.RU.set({ off, w, hi: this.hiOff, top: l === LEVELS - 1 ? 1 : 0, tex: [1 / up.width, 1 / up.height] });
      const B = { acc: this.acc, r: this.RU, up, smp: g.samplers.linear }; if (l) this.resolve.full(B, this.tex[l]); else this.resolveAdd.full(B, target, { load: true });
    }
    if (this.cap && o.heroThreshold < 1e9) {
      this.fix.run({ hArgs: this.args, hOrd: this.hOrd, u: this.U }); this.ident.run({ hOrd: this.hOrd }, ...spread(Math.ceil(this.cap / 256))); this.sort.run(this.hKey, this.hOrd, this.cap); // index order: additive float blending becomes reproducible
      const p = g.pass(target, { load: true }); this.hero.drawIndirect(p, { u: this.U, heroes: this.heroes, hOrd: this.hOrd, sceneDepth: dt }, this.args); p.end();
    }
  }
  /** Number of analytic discs in the last render() (async readback; for tuning heroThreshold). */
  async heroCount() { return (await this.gpu.read(this.args, Uint32Array))[1]; }
  destroy() { for (const x of [this.acc, this.heroes, this.hKey, this.hOrd, this.args, this.black, this.noDepth, ...this.tex, this.sort, this.U, this.RU]) x.destroy(); }
}
