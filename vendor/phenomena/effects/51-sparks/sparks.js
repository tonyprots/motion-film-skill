/**
 * effects/51-sparks/sparks.js — GPU simulation and renderer for steel sparks. Knows nothing about the scene: you give it an emitter, a floor and a few boxes.
 *
 * Every spark is a burning iron droplet with a radius, a temperature and some carbon. It is slowed by finite-Reynolds-number drag, heated by its
 * own oxidation, cooled by the air, and may burst when the carbon boils off as CO. A burst releases K1 fragments, each of which may release K2 more.
 * Slots are fixed (parent i owns its fragments), so a run is deterministic without atomics.
 * Rendering draws the path flown during each sub-step as an energy-conserving capsule with an analytic lens blur.
 */
import { M } from '../../core/math.js';

export const K1 = 9, K2 = 3, STRIDE = 1 + K1 + K1 * K2, MAX_BOXES = 6;
const SPARK = /* wgsl */`
struct Spark { pos: vec3f, temp: f32, prev: vec3f, radius: f32, vel: vec3f, fuse: f32, seed: u32, age: f32, fuel: f32, sinceHit: f32 }
`;
const SIM = { first: 'u32', count: 'u32', gen: 'u32', parents: 'u32', cursor: 'u32', born: 'u32', serial: 'u32', boxes: 'u32', dt: 'f32', time: 'f32', speed: 'f32', spread: 'f32', burst: 'f32', fuseMean: 'f32', fragSpeed: 'f32', wrap: 'f32', bounce: 'f32', size: 'f32', wheelRadius: 'f32', spray: 'f32', wheel: 'vec3f', phi0: 'f32', boxMin: `vec4f[${MAX_BOXES}]`, boxMax: `vec4f[${MAX_BOXES}]` };
const DRAW = { vp: 'mat4x4f', res: 'vec2f', pxPerRad: 'f32', aperture: 'f32', focus: 'f32', gain: 'f32', tail: 'f32', near: 'f32', minPx: 'f32', maxCoc: 'f32', map: 'vec4f', glow: 'f32' };

export class Sparks {
  /**
   * @param {object} o
   * @param {number} [o.parents=16384] ring size: must exceed rate x lifetime (about 1.2 s)
   * @param {[number,number,number]} o.wheel  centre of the grinding disc, which lies in the XY plane and turns counter-clockwise seen from +Z
   * @param {number} o.wheelRadius @param {number} o.contact  exit angle of the cut, radians from the bottom of the disc
   * @param {Array<{min:number[],max:number[]}>} [o.boxes]  solids to bounce off, besides the floor y = 0
   * @param {[number,number,number]} [o.irradianceMap]  x, z centre and width in metres of the floor light map
   */
  constructor(gpu, { parents = 16384, wheel, wheelRadius, contact = 0.38, boxes = [], irradianceMap = [1, 0, 5], mapSize = 512 }) {
    this.gpu = gpu; this.parents = parents; this.total = parents * STRIDE; this.buf = gpu.buffer(this.total * 64, { label: 'sparks' }); this.acc = 0; this.cursor = 0; this.serial = 1; this.span = 0;
    const pad = (k) => Array.from({ length: MAX_BOXES }, (_, i) => [...(boxes[i]?.[k] || [0, -9, 0]), 0]);
    this.U = gpu.uniforms('SimU', SIM, { parents, wheel, wheelRadius, phi0: contact, boxes: boxes.length, boxMin: pad('min'), boxMax: pad('max'), speed: 9, spread: 1, burst: 0.5, fuseMean: 0.07, fragSpeed: 5, wrap: 0.2, bounce: 0.4, size: 1, spray: 1 });
    this.D = gpu.uniforms('DrawU', DRAW); this.map = irradianceMap; this.irradiance = gpu.texture({ label: 'spark floor light', size: [mapSize, mapSize], format: 'rgba16float' });
    this.step = gpu.kernel({ label: 'spark-step', code: /* wgsl */`
#include <noise>
#include <sampling>
${this.U.wgsl}${SPARK}
@group(0) @binding(0) var<uniform> u: SimU;
@group(0) @binding(1) var<storage, read_write> S: array<Spark>;
fn launch(serial: u32, sub: f32) -> Spark {
  var g = pcg(serial * 2654435761u + 17u); var s: Spark; s.seed = pcg(g ^ 0x9e3779b9u); let h = rand3(&g); let k = rand3(&g); let q = rand3(&g);
  // most chips leave where the disc exits the steel; some ride round on the rim and are flung off later
  let carried = h.x < u.wrap; let phi = u.phi0 + select(0.05 * (h.y - 0.5), -log(max(h.y, 1e-3)) * 0.42, carried);
  let out = vec3f(sin(phi), -cos(phi), 0.0); let tan = vec3f(cos(phi), sin(phi), 0.0);
  let cone = u.spread * vec2f(k.x + k.y - 1.0, q.x + q.y + q.z - 1.5);
  let dir = normalize(tan + out * (0.16 * cone.x + 0.05) + vec3f(0.0, 0.0, 0.26 * cone.y)); let sp = u.speed * mix(0.45, 1.35, pow(h.z, 0.8)) * select(1.0, 0.6, carried);
  s.vel = dir * sp; s.radius = u.size * mix(0.7e-4, 2.0e-4, pow(q.y, 2.6)); s.pos = u.wheel + out * u.wheelRadius + vec3f(0.0, 0.0, (k.z - 0.5) * 0.004) + s.vel * sub; s.prev = s.pos - s.vel * sub;
  s.temp = mix(1650.0, 2150.0, k.z); s.fuel = mix(0.35, 1.0, q.z); s.age = 0.0; s.sinceHit = 0.0;
  let c = rand2(&g); s.fuse = select(-1.0, u.fuseMean * (0.35 - 0.9 * log(max(c.y, 0.02))), c.x < u.burst); return s;
}
fn shatter(p: Spark, slot: u32, n: u32, gen: u32) { // hand fragments to this spark's own slots
  for (var k = 0u; k < n; k++) {
    var g = pcg(p.seed + k * 7919u + gen * 131u); var s: Spark; let a = rand2(&g); let b = rand3(&g); s.pos = p.pos; s.prev = p.pos; s.seed = pcg(g);
    s.vel = p.vel * mix(0.55, 0.95, b.x) + sphereDir(a) * u.fragSpeed * mix(0.35, 1.25, b.y) * select(1.0, 0.7, gen == 1u);
    s.radius = p.radius * mix(0.34, 0.62, b.z); s.temp = mix(2350.0, 2600.0, b.x); s.fuel = 0.7; s.age = 0.0; s.sinceHit = 0.0; let c = rand2(&g); s.fuse = select(-1.0, mix(0.0015, 0.009, c.y), gen == 0u && c.x < 0.55); S[slot + k] = s;
  }
}
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= u.count) { return; } let i = u.first + id.x; var s = S[i];
  if (u.gen == 0u) { let k = (i + u.parents - u.cursor) % u.parents; if (k < u.born) { let f = (f32(k) + 0.5) / f32(u.born); s = launch(u.serial + k, u.dt * (1.0 - f)); S[i] = s; return; } }
  if (s.radius <= 0.0) { return; }
  s.prev = s.pos; s.age += u.dt; s.sinceHit += u.dt;
  // drag of a small sphere, Schiller-Naumann
  let d = 2.0 * s.radius; let air = 0.35 * vec3f(gnoise(s.pos * 9.0 + u.time), gnoise(s.pos * 9.0 + 31.0), gnoise(s.pos * 9.0 - 17.0 - u.time)); let w = s.vel - air; let re = length(w) * d / 1.8e-5;
  let k = 18.0 * 2.2e-5 / (7200.0 * d * d) * (1.0 + 0.15 * pow(re, 0.687)); s.vel = air + w * exp(-k * u.dt) + vec3f(0.0, -9.81 * u.dt, 0.0);
  // heat: oxidation in, convection and radiation out
  let tau = 0.10 * pow(d / 2e-4, 2.0); let burn = s.fuel * (1.0 - exp(-u.dt / 0.055)); s.fuel -= burn; s.temp += burn * 1350.0 - (s.temp - 300.0) * (1.0 - exp(-u.dt / (tau * 5.0))) - 1.1e-11 * pow(s.temp, 4.0) * u.dt * (2e-4 / d);
  s.pos += s.vel * u.dt;
  // solids
  var hit = vec3f(0.0); if (s.pos.y < s.radius) { hit.y = 1.0; s.pos.y = s.radius + max(0.0, s.radius - s.pos.y) * 0.3; }
  else { for (var b = 0u; b < u.boxes; b++) { let lo = u.boxMin[b].xyz; let hi = u.boxMax[b].xyz; if (all(s.pos > lo) && all(s.pos < hi)) { let a = s.pos - lo; let c = hi - s.pos; let m = min(a, c); if (m.x < m.y && m.x < m.z) { hit.x = select(1.0, -1.0, a.x < c.x); s.pos.x = select(hi.x, lo.x, a.x < c.x); } else if (m.y < m.z) { hit.y = select(1.0, -1.0, a.y < c.y); s.pos.y = select(hi.y, lo.y, a.y < c.y); } else { hit.z = select(1.0, -1.0, a.z < c.z); s.pos.z = select(hi.z, lo.z, a.z < c.z); } break; } } }
  let vn = dot(s.vel, hit);
  if (dot(hit, hit) > 0.0 && vn < 0.0) {
    var g = pcg(s.seed ^ bitcast<u32>(s.age)); let r = rand3(&g); let sp = -vn; let vt = s.vel - hit * vn;
    if (sp > 0.25) { s.vel = vt * mix(0.45, 0.85, r.x) + hit * sp * u.bounce * mix(0.35, 1.3, r.y) + (sphereDir(rand2(&g)) + hit * 0.35) * length(s.vel) * 0.16; if (hit.y > 0.5) { s.vel.y = abs(s.vel.y); } s.sinceHit = 0.0; s.prev = s.pos;
      if (r.z < 0.16 * u.burst && s.fuse < 0.0 && s.temp > 1500.0) { s.fuse = 0.004 * rand(&g); } }
    else { s.vel = vt * exp(-u.dt * 5.0) + hit * 0.08 * (1.0 - hit.y); s.temp -= (s.temp - 300.0) * (1.0 - exp(-u.dt * 25.0)); } // resting contact: friction, and the steel or wet floor takes the heat
  }
  if (s.fuse > 0.0) { s.fuse -= u.dt; if (s.fuse <= 0.0) { s.fuse = -1.0;
    if (s.temp > 1350.0 && u.gen < 2u) { if (u.gen == 0u) { shatter(s, u.parents + (i * ${K1}u), ${K1}u, 0u); } else { shatter(s, u.parents * ${1 + K1}u + (i - u.parents) * ${K2}u, ${K2}u, 1u); }
      if (hash11(s.seed) < 0.5) { s.radius = 0.0; } else { s.radius *= 0.72; s.temp = max(s.temp, 2250.0); s.fuel = 0.5; s.vel *= 0.9; } } } }
  if (s.temp < 900.0 || s.age > 1.6) { s.radius = 0.0; }
  S[i] = s;
}` });
    const common = /* wgsl */`
#include <color>
${this.D.wgsl}${SPARK}
@group(0) @binding(0) var<uniform> u: DrawU;
@group(0) @binding(1) var<storage, read> S: array<Spark>;
// Wien radiance relative to 2200 K at 610 / 545 / 465 nm, with the exponent softened (glow) so cooling sparks stay visible the way film sees them.
fn heat(T: f32) -> vec3f { let x = 14388.0 * (1.0 / 2200.0 - 1.0 / max(T, 600.0)) * u.glow; return vec3f(1.0, 0.40, 0.085) * exp(x / vec3f(0.610, 0.545, 0.465)); }
struct VO { @builtin(position) pos: vec4f, @location(0) p: vec2f, @location(1) @interpolate(flat) ab: vec4f, @location(2) @interpolate(flat) col: vec4f, @location(3) @interpolate(flat) z: vec2f, @location(4) @interpolate(flat) w: f32 }
fn corner(i: u32) -> vec2f { let k = array<vec2f, 6>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0), vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0)); return k[i]; }
fn none() -> VO { var o: VO; o.pos = vec4f(0.0, 0.0, -9.0, 1.0); return o; }
`;
    const streak = /* wgsl */`${common}
fn px(c: vec4f) -> vec2f { return (c.xy / c.w * vec2f(0.5, -0.5) + 0.5) * u.res; }
fn vertexAt(vi: u32, i: u32, flip: f32) -> VO {
  let s = S[i]; if (s.radius <= 0.0) { return none(); } let F = vec3f(1.0, flip, 1.0);
  // the wake: droplets shed glowing oxide, seen as a short fading tail that never crosses the last bounce
  let tail = s.prev - s.vel * min(u.tail, max(min(s.sinceHit, s.age) * 0.98, 0.0)); let a4 = u.vp * vec4f(tail * F, 1.0); let b4 = u.vp * vec4f(s.pos * F, 1.0); if (a4.w < u.near || b4.w < u.near) { return none(); }
  let a = px(a4); let b = px(b4); let d = 0.5 * (a4.w + b4.w); let ppm = u.pxPerRad / d; let coc = min(u.aperture * abs(d / u.focus - 1.0) * ppm, u.maxCoc); let rp = s.radius * ppm; let R = sqrt(max(rp, u.minPx) * max(rp, u.minPx) + coc * coc);
  let c = 0.5 * (a + b); let ab = b - a; let L = length(ab); let e = select(vec2f(1.0, 0.0), ab / max(L, 1e-4), L > 1e-3); let q = corner(vi); let m = R + 1.0; let P = c + e * q.x * (0.5 * L + m) + vec2f(-e.y, e.x) * q.y * m;
  if (any(max(a, b) < vec2f(-m)) || any(min(a, b) > u.res + m)) { return none(); }
  let E = heat(s.temp) * u.gain * rp * rp / (R * R) * smoothstep(900.0, 1250.0, s.temp) * (1.0 - smoothstep(0.45 * u.maxCoc, u.maxCoc, coc)); if (max(E.r, E.g) < 2e-5) { return none(); }
  var o: VO; o.pos = vec4f(P / u.res * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), clamp(b4.z / b4.w, 0.0, 1.0), 1.0); o.p = P; o.ab = vec4f(a, b); o.col = vec4f(E, s.pos.y); o.z = vec2f(R, coc / R); o.w = smoothstep(0.0, 1.0, distance(tail, s.prev) / max(distance(tail, s.pos), 1e-6)); return o;
}
// Exposure at a pixel from a disc of radius R sweeping a..b at constant speed: the fraction of the sweep during which it covers the pixel. Consecutive sub-steps join without beads.
fn cover(v: VO) -> f32 { let ab = v.ab.zw - v.ab.xy; let L = max(length(ab), 1e-3); let e = ab / L; let q = v.p - v.ab.xy; let x = dot(q, e); let y = dot(q, vec2f(-e.y, e.x)); let R = v.z.x; let c2 = R * R - y * y; if (c2 <= 0.0) { return 0.0; }
  let c = sqrt(c2); let lo = max(x - c, 0.0); let hi = min(x + c, L); if (hi <= lo) { return 0.0; } let q2 = (y * y + pow(x - clamp(x, 0.0, L), 2.0)) / (R * R);
  let rim = mix(1.0, 1.0 + 0.45 * (2.0 * q2 - 1.0), smoothstep(0.8, 1.0, v.z.y)); return (hi - lo) / L * rim * mix(1.5 * (1.0 - q2 * q2), 1.0, smoothstep(0.6, 0.95, v.z.y)) * mix(1.0, (lo + hi) / L * (0.35 + 0.65 * (lo + hi) / L), v.w); }
`;
    this.direct = gpu.raster({ label: 'spark-streaks', targets: [{ format: 'rgba16float', blend: 'add' }], depth: { write: false, compare: 'less-equal' }, code: streak + /* wgsl */`
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) i: u32) -> VO { return vertexAt(vi, i, 1.0); }
@fragment fn fs(v: VO) -> @location(0) vec4f { return vec4f(v.col.rgb * cover(v), 0.0); }` });
    this.mirror = gpu.raster({ label: 'spark-mirror', targets: [{ format: 'rgba16float', blend: 'add' }], code: streak + /* wgsl */`
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) i: u32) -> VO { return vertexAt(vi, i, -1.0); }
@fragment fn fs(v: VO) -> @location(0) vec4f { let c = v.col.rgb * cover(v); return vec4f(c, luma(c) * v.col.a); }` });
    this.light = gpu.raster({ label: 'spark-floor-light', targets: [{ format: 'rgba16float', blend: 'add' }], code: common + /* wgsl */`
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) i: u32) -> VO { let s = S[i]; if (s.radius <= 0.0 || s.pos.y > 0.22) { return none(); }
  let h = max(s.pos.y, 0.004); let R = 3.5 * h + 0.012; let q = corner(vi); let w = (s.pos.xz + q * R - u.map.xy) / u.map.z * 2.0; var o: VO; o.pos = vec4f(w.x, -w.y, 0.0, 1.0); o.p = q * R; o.ab = vec4f(h, R, 0.0, 0.0);
  o.col = vec4f(heat(s.temp) * u.gain * 3.14159 * s.radius * s.radius * smoothstep(900.0, 1250.0, s.temp), 1.0); return o; }
@fragment fn fs(v: VO) -> @location(0) vec4f { let r2 = dot(v.p, v.p); let h = v.ab.x; let R2 = v.ab.y * v.ab.y; if (r2 > R2) { discard; } let w = 1.0 - r2 / R2; return vec4f(v.col.rgb * h * pow(h * h + r2, -1.5) * w * w, 1.0); }` });
  }
  /** Advance by dt seconds. `rate`: sparks per second; other options are remembered: speed, spread, burst, fuseMean, fragSpeed, wrap, bounce, size. */
  update({ dt, time, rate, maxStep = 1 / 800, ...opts }) {
    const n = Math.max(1, Math.ceil(dt / maxStep - 1e-6)), h = dt / n; this.span = dt - h; // flown before the last sub-step: drawn as part of the streak
    for (let k = 0; k < n; k++) {
      this.acc += rate * h; const born = Math.min(this.parents, Math.floor(this.acc)); this.acc -= born; const base = { ...opts, dt: h, time: time + k * h, born, cursor: this.cursor, serial: this.serial }, P = this.parents, binds = { u: this.U, S: this.buf };
      for (const [gen, first, count] of [[2, P * (1 + K1), P * K1 * K2], [1, P, P * K1], [0, 0, P]]) { const groups = Math.ceil(count / 64); if (groups > 65535) throw new Error('Sparks: too many slots'); this.step.run({ ...binds, u: this.U.set({ ...base, gen, first, count }) }, groups); }
      this.cursor = (this.cursor + born) % P; this.serial += born;
    }
  }
  _set(view, vp, res, o) { return this.D.set({ vp, res, pxPerRad: res[1] / 2 / view.values.tanHalfFov, aperture: o.aperture || 0, focus: o.focus || view.values.focus, gain: o.gain ?? 1, tail: (o.tail ?? 0) + this.span, near: view.values.near, minPx: o.minPx ?? 0.75, maxCoc: 0.05 * res[1], glow: o.glow ?? 0.6, map: [...this.map, 0] }); }
  /** Light arriving on the floor from nearby sparks, into `this.irradiance` (x, z map, see `irradianceMap`). Sparks above 0.22 m are left to the scene's lights. */
  renderFloorLight(view, o) { this._set(view, view.values.viewProj, [1, 1], o); const p = this.gpu.pass(this.irradiance); this.light.draw(p, { u: this.D, S: this.buf }, 6, this.total); p.end(); }
  /** The sparks as seen in the floor y = 0, into `out` (any size, with mips). Alpha holds luminance x height, so a rough reflector knows how far to blur. */
  renderMirror(view, out, o) { this._set(view, view.values.viewProj, [out.width, out.height], { ...o, aperture: 0 }); const p = this.gpu.pass(out); this.mirror.draw(p, { u: this.D, S: this.buf }, 6, this.total); p.end(); this.gpu.mips(out); }
  /** Add the sparks to `target`, tested against `depth`. `camera` (as given by the host) centres the lens, so blur comes from the analytic disc rather than from lens samples. */
  render(view, target, depth, camera, o) {
    const v = view.values, W = target.width, H = target.height, P = M.perspective(2 * Math.atan(v.tanHalfFov), W / H, v.near, v.far); P[8] = -v.jitter[0]; P[9] = -v.jitter[1];
    this._set(view, M.mul(P, M.basis(camera.eye, v.right, v.up, v.fwd)), [W, H], { ...o, aperture: camera.aperture, focus: v.focus }); const p = this.gpu.pass(target, { load: true, depth, depthLoad: true }); this.direct.draw(p, { u: this.D, S: this.buf }, 6, this.total); p.end();
  }
  destroy() { for (const x of [this.buf, this.U, this.D, this.irradiance]) x.destroy(); }
}
