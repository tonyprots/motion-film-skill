/**
 * caustics.js — forward light tracing through a gem: every photon carries one wavelength, enters the stone, and leaves a share of its energy
 * wherever it exits. Energy landing on the floor (y = 0) and on the back wall (z = wall) is accumulated in two spectral irradiance maps;
 * the first photons also record their flight as line segments, drawn as light beams in thin haze (photon beams, Jarosz et al. 2011).
 */
import { gemWgsl } from './brilliant.js';

const EXITS = 7;
export class GemCaustics {
  /** @param o.gem Uniforms with GEM_FIELDS; size: texels per side; floor/wall: [centreX, centre(z|y), halfExtent] ; wallZ */
  constructor(gpu, { gem, size = 1024, photons = 1 << 20, beams = 0, floor = [0, 0, 6], wall = [0, 4, 8], wallZ = -8 }) {
    Object.assign(this, { gpu, gem, size, photons, beams, floor, wall, wallZ });
    this.bins = gpu.buffer(size * size * 2 * 4 * 4); this.segs = gpu.buffer(Math.max(beams, 1) * EXITS * 48);
    this.U = gpu.uniforms('Photons', { dir: 'vec3f', angle: 'f32', color: 'vec3f', count: 'u32', floorBox: 'vec3f', wallZ: 'f32', wallBox: 'vec3f', size: 'u32', seed: 'u32', beams: 'u32', first: 'u32', reach: 'f32', radius: 'f32', source: 'f32' });
    this.map = gpu.texture({ label: 'caustics', size: [size, size, 2], array: true, format: 'rgba16float' });
    const head = `#include <spectral>\n#include <pbr>\n${gem.wgsl}${this.U.wgsl}struct Seg { a: vec4f, b: vec4f, c: vec4f }\n@group(0) @binding(0) var<uniform> gem: ${gem.name};\n@group(0) @binding(1) var<uniform> p: Photons;`;
    this.trace = gpu.kernel({ label: 'photons', code: /* wgsl */`${head}
#include <hash>
@group(0) @binding(2) var<storage, read_write> bins: array<atomic<i32>>;
@group(0) @binding(3) var<storage, read_write> segs: array<Seg>;
${gemWgsl}
fn put(layer: u32, uv: vec2f, half: f32, e: vec3f) {
  let q = (uv / half * 0.5 + 0.5) * f32(p.size); if (any(q < vec2f(0.0)) || any(q >= vec2f(f32(p.size)))) { return; }
  let texel = 2.0 * half / f32(p.size); let v = vec3i(clamp(e / (texel * texel) * 32768.0, vec3f(-1e8), vec3f(1e8))); let k = (layer * p.size * p.size + u32(q.y) * p.size + u32(q.x)) * 4u;
  atomicAdd(&bins[k], v.x); atomicAdd(&bins[k + 1u], v.y); atomicAdd(&bins[k + 2u], v.z);
}
// Follow a ray that left the stone to whatever it lights; returns the distance.
fn land(o: vec3f, d: vec3f, e: vec3f) -> f32 {
  let tf = select(1e9, -o.y / d.y, d.y < -1e-5); let tw = select(1e9, (p.wallZ - o.z) / d.z, d.z < -1e-5);
  if (tf < tw) { let q = o + d * tf; put(0u, q.xz - p.floorBox.xy, p.floorBox.z, e); return tf; }
  if (tw < 1e8) { let q = o + d * tw; put(1u, q.xy - p.wallBox.xy, p.wallBox.z, e); return tw; } return 1e9;
}
fn seg(i: u32, k: u32, a: vec3f, d: vec3f, len: f32, e: vec3f) { if (i < p.beams && k < ${EXITS}u) { segs[(p.first + i) * ${EXITS}u + k] = Seg(vec4f(a, 1.0), vec4f(a + d * min(len, p.reach), 1.0), vec4f(e * f32(p.count) / f32(max(p.beams, 1u)), 1.0)); } }
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x; if (i >= p.count) { return; } if (i < p.beams) { for (var k = 0u; k < ${EXITS}u; k++) { segs[(p.first + i) * ${EXITS}u + k] = Seg(vec4f(0.0), vec4f(0.0), vec4f(0.0)); } }
  let r2 = fract(vec2f(u2f(i * 3242174889u), u2f(i * 2447445414u)) + f32(p.seed) * vec2f(0.7549, 0.5698)); let h3 = hash33(vec3i(i32(i), i32(p.seed), 5)); let u = vec4f(r2, h3.x, h3.y); let u5 = h3.z; // R2 over the beam, independent wavelength
  let b = onb(p.dir); let r = p.radius * sqrt(u.x); let l = p.angle * sqrt(u.w);
  let d = normalize(p.dir + (b[0] * cos(TAU * u5) + b[1] * sin(TAU * u5)) * l); let start = gem.pos + (b[0] * cos(TAU * u.y) + b[1] * sin(TAU * u.y)) * r - d * 12.0;
  let w = sampleWave(u.z); let edge = smoothstep(1.0, 0.8, sqrt(u.x)); var e = edge * max(waveRGB(w), vec3f(-10.0)) * p.color * (PI * p.radius * p.radius / f32(p.count));
  var o = gemLocal(start); var v = gemLocalDir(d); let h = gemEnter(o, v); if (h.t < 0.0) { return; }
  let ior = gemIor(w); o += v * h.t; let F0 = fresnelDielectric(dot(v, h.n), ior); seg(i, 0u, gemWorld(o) - d * 12.0, d, 12.0, e * p.source);
  let rd = gemWorldDir(reflect(v, h.n)); let rl = land(gemWorld(o), rd, e * F0); seg(i, 1u, gemWorld(o), rd, rl, e * F0);
  v = refract(v, h.n, 1.0 / ior); e *= 1.0 - F0; var k = 2u;
  for (var j = 0; j < 14; j++) {
    let x = gemExit(o, v); o += v * x.t; let F = fresnelDielectric(dot(v, x.n), 1.0 / ior);
    if (F < 0.9999) { let od = gemWorldDir(refract(v, -x.n, ior)); let q = e * (1.0 - F); let len = land(gemWorld(o), od, q); seg(i, k, gemWorld(o), od, len, q); k++; }
    e *= F; if (F < 0.003) { break; } v = reflect(v, x.n); o -= x.n * 1e-5;
  }
}` });
    this.clear = gpu.kernel({ label: 'photonClear', code: /* wgsl */`@group(0) @binding(0) var<storage, read_write> bins: array<vec4i>; @compute @workgroup_size(256) fn main(@builtin(global_invocation_id) i: vec3u) { let k = i.x + i.y * 16384u; if (k < arrayLength(&bins)) { bins[k] = vec4i(0); } }` });
    this.resolve = gpu.kernel({ label: 'photonResolve', code: /* wgsl */`@group(0) @binding(0) var<storage, read> bins: array<vec4i>; @group(0) @binding(1) var dst: texture_storage_2d_array<rgba16float, write>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) i: vec3u) { let n = ${size}i; var s = vec3f(0.0);
  for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) { let q = clamp(vec2i(i.xy) + vec2i(x, y), vec2i(0), vec2i(n - 1)); s += vec3f(bins[i32(i.z) * n * n + q.y * n + q.x].xyz) * f32((2 - abs(x)) * (2 - abs(y))); } }
  textureStore(dst, i.xy, i.z, vec4f(max(s / (16.0 * 32768.0), vec3f(0.0)), 1.0)); }` });
    this.H = gpu.uniforms('Haze', { gain: 'f32', near: 'f32', g: 'f32', fade: 'f32' });
    this.lines = gpu.raster({ label: 'beams', topology: 'line-list', targets: [{ format: 'rgba16float', blend: 'add' }], code: /* wgsl */`#include <view>
struct Seg { a: vec4f, b: vec4f, c: vec4f }
@group(0) @binding(0) var<uniform> view: View; @group(0) @binding(1) var<storage, read> segs: array<Seg>; @group(0) @binding(2) var depth: texture_2d<f32>; @group(0) @binding(3) var<uniform> haze: Haze;
${this.H.wgsl}
struct Out { @builtin(position) pos: vec4f, @location(0) @interpolate(flat) c: vec3f, @location(1) q: vec3f, @location(2) @interpolate(flat) d: vec3f, @location(3) @interpolate(flat) a: vec4f }
@vertex fn vs(@builtin(vertex_index) i: u32) -> Out { let s = segs[i / 2u]; var o: Out; if (s.c.w < 0.5) { o.pos = vec4f(2.0, 2.0, 2.0, 1.0); return o; }
  o.q = select(s.a.xyz, s.b.xyz, (i & 1u) == 1u); o.pos = view.viewProj * vec4f(o.q, 1.0); o.d = normalize(s.b.xyz - s.a.xyz); o.c = s.c.rgb; o.a = vec4f(s.a.xyz, select(haze.fade, 0.0, (i / 2u) % ${EXITS}u == 0u)); return o; }
@fragment fn fs(in: Out) -> @location(0) vec4f {
  let r = in.q - view.eye; let z = dot(r, view.fwd); if (z > textureLoad(depth, vec2i(in.pos.xy), 0).x) { discard; }
  let d = in.d; let c = dot(d, normalize(r)); let g = haze.g; let ph = (1.0 - g * g) / pow(1.0 + g * g + 2.0 * g * c, 1.5) * 0.0796;
  // a rasterised line lights one pixel per major-axis step: weight by the length each fragment stands for
  let s = vec2f(dot(d, view.right), dot(d, view.up)) - vec2f(dot(r, view.right), dot(r, view.up)) / z * dot(d, view.fwd); let major = max(abs(s.x), abs(s.y)) / max(length(s), 1e-5);
  let px = 2.0 * view.tanHalfFov * z / view.resolution.y;
  return vec4f(in.c * haze.gain * ph / (px * max(sqrt(1.0 - c * c), 0.12) * max(major, 0.7)) * smoothstep(haze.near * 0.5, haze.near, z) * exp(-distance(in.q, in.a.xyz) * in.a.w), 1.0); }` });
  }
  /** lights: [{ dir (travel), angle (radians, angular radius), color, radius (of the beam, in girdle radii), source (visibility of the incoming beam in haze) }]. Rebuilds both maps and the beam list. */
  update(lights, seed = 0) {
    const g = this.gpu, L = lights.length, count = Math.floor(this.photons / L), beams = Math.floor(this.beams / L), W = Math.ceil(this.size * this.size * 2 / 256);
    this.clear.run({ bins: this.bins }, Math.min(W, 64), Math.ceil(W / 64));
    lights.forEach((l, i) => { this.U.set({ dir: l.dir, angle: l.angle, color: l.color, count, floorBox: this.floor, wallBox: this.wall, wallZ: this.wallZ, size: this.size, seed: seed + i * 17, beams, first: i * beams, reach: 30, radius: l.radius ?? 1.12, source: l.source ?? 1 }); this.trace.over({ gem: this.gem, p: this.U, bins: this.bins, segs: this.segs }, count); });
    this.resolve.over({ bins: this.bins, dst: this.map.view() }, this.size, this.size, 2); this.live = L * beams;
  }
  /** Add the beams to an HDR target. depth: float texture, red = distance along the view axis of the nearest solid. */
  drawBeams(target, { view, depth, gain, g = 0.3, fade = 0.3 }) { if (!this.live || !gain) return; this.H.set({ gain, g, fade, near: 0.6 }); const p = this.gpu.pass(target, { load: true }); this.lines.draw(p, { view, segs: this.segs, depth, haze: this.H }, this.live * EXITS * 2); p.end(); }
  destroy() { this.bins.destroy(); this.segs.destroy(); this.map.destroy(); this.U.destroy(); this.H.destroy(); }
}
