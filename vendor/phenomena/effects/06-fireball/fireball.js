/**
 * fireball.js — a fuel-air explosion: burning gas, soot, ground dust and smoking fragments, on top of lib/fluid3d. Units: metres, seconds, kelvin.
 * No scene knowledge: give it a box, walls (oriented boxes) and a list of fuel pockets; draw it with .vol, light a scene with .lightWgsl.
 */
import { GasSolver, VolumeRenderer } from '../../lib/fluid3d/index.js';
import { V, rng } from '../../core/math.js';

const POCKETS = 10, STREAMERS = 10, WALLS = 8;

const emitter = /* wgsl */`
fn heatAt(i: vec3i) -> f32 { return textureLoad(phi, clamp(i, vec3i(0), sim.n - 1), 0).y; }
fn gasEmit(p: vec3f, g: ptr<function, Gas>, dt: f32) {
  // Radiation leaves from the skin of an optically thick cloud: gas whose surroundings are colder loses heat faster and turns to dark soot.
  let T = (*g).temperature;
  if (T > 60.0 && user.skin > 0.0) {
    let i = vec3i((p - sim.origin) / sim.h); let r = max(i32(round(user.skinDepth / sim.h)), 1);
    let m = (heatAt(i + vec3i(r,0,0)) + heatAt(i - vec3i(r,0,0)) + heatAt(i + vec3i(0,r,0)) + heatAt(i - vec3i(0,r,0)) + heatAt(i + vec3i(0,0,r)) + heatAt(i - vec3i(0,0,r))) / 6.0;
    (*g).temperature = T * exp(-user.skin * dt * clamp(1.15 - m / T, 0.0, 1.0) * smoothstep(0.05, 0.35, sim.time) * smoothstep(350.0, 1100.0, T));
  }
  if (sim.time < user.burst) {
    let s = user.grain; let big = gnoise(p * 0.9 * s + 3.7) * 0.75 + gnoise(p * 2.1 * s + 11.0) * 0.4; let fine = gnoise(p * 4.7 * s + 5.0) + 0.6 * gnoise(p * 10.3 * s + 1.0);
    let n = (big + 0.42 * fine) / s;
    for (var k = 0; k < i32(user.pockets); k++) {
      let a = user.pocket[k]; let b = user.jet[k]; let d = length(p - a.xyz) - a.w - 0.55 * n; if (d > 0.0 || sim.time < b.w) { continue; }
      let m = smoothstep(0.0, -0.4 / s, d); (*g).fuel = max((*g).fuel, m * (0.8 + 0.3 * fine)); (*g).temperature = max((*g).temperature, m * (1450.0 + 500.0 * fine));
      let sp = length(b.xyz); (*g).velocity = mix((*g).velocity, normalize(b.xyz / max(sp, 1e-3) + 0.5 * (p - a.xyz) / a.w) * sp * (1.0 + 0.35 * fine), m);
    }
  }
  // the shock scours the wet ground and throws up a skirt of spray and dust
  let q = length(p.xz); let front = 3.0 + 26.0 * sim.time; let age = exp(-sim.time * 5.5);
  if (user.dust > 0.0 && p.y < 1.6 && q < front && age > 0.02) {
    let n = gnoise(p * vec3f(0.8, 0.5, 0.8) + 2.0) + 0.6 * gnoise(p * 2.7); let s = smoothstep(4.5, 0.0, front - q - 2.0 * n) * smoothstep(1.5, 3.0, q) * smoothstep(0.75 + 0.7 * n, 0.1, p.y) * age * user.dust;
    (*g).extra = max((*g).extra, 0.9 * s * clamp(0.55 + n, 0.0, 1.2)); (*g).velocity += vec3f(p.x, 0.16 * q * (1.0 + n), p.z) / q * s * 190.0 * dt;
  }
  // burning fragments drag trails of soot and flame behind them
  for (var k = 0; k < i32(user.streamers); k++) {
    let a = user.sA[k]; let b = user.sB[k]; if (a.w <= 0.0) { continue; } let ab = b.xyz - a.xyz; let h = clamp(dot(p - a.xyz, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
    let R = max(a.w, 1.1 * sim.h); let d = length(p - a.xyz - ab * h) + 0.35 * a.w * gnoise(p * 3.0 + f32(k)); if (d > R) { continue; } let m = smoothstep(R, 0.35 * R, d) * b.w;
    (*g).density = max((*g).density, 2.2 * m); (*g).temperature = max((*g).temperature, 1250.0 * m * b.w); (*g).velocity = mix((*g).velocity, ab / dt * 0.22, m * 0.7);
  }
}`;
// Eddies between the solver's large curl noise and the grid scale: strongest where hot and cold gas meet.
const force = /* wgsl */`
fn gasForce(p: vec3f, g: Gas) -> vec3f {
  let m = smoothstep(80.0, 700.0, g.temperature); if (m <= 0.0 || user.eddies <= 0.0) { return vec3f(0.0); }
  let q = p / user.eddySize; let u = sim.time * 2.2; return user.eddies * m * (curl(q + vec3f(u, 3.0, -u)) + 0.8 * curl(q * 2.1 + vec3f(9.0, u * 1.7, 4.0))); }`;
const obstacle = /* wgsl */`
fn gasObstacle(p: vec3f) -> Solid { var d = 1e9; for (var i = 0; i < i32(user.walls); i++) { let e = abs(p - user.wallC[i].xyz) - user.wallB[i].xyz; d = min(d, length(max(e, vec3f(0.0))) + min(max(e.x, max(e.y, e.z)), 0.0)); } return Solid(d, vec3f(0.0)); }`;
const material = /* wgsl */`
// Soot absorbs; it glows where it is hot. The extra channel is pale spray and dust.
fn volMaterial(p: vec3f, s: vec4f) -> Medium {
  var m: Medium; let k = max(s.x, 0.0) * vol.extinction; let d = max(s.w, 0.0) * volUser.dust; let K = s.y + vol.ambientK;
  let hot = smoothstep(vol.fireStart, vol.fireFull, s.y); let flame = vol.fireOpacity * hot; let br = K / vol.fireRef; let b2 = br * br;
  m.extinction = k + d + flame; m.scatter = k * vol.albedo * (1.0 - 0.7 * hot) + d * vec3f(0.62, 0.56, 0.5);
  m.emission = blackbody(K * vol.fireChroma) * b2 * b2 * vol.fire * hot * (flame + k * vol.fireSoot); return m; }`;

export const FIRE_DEFAULTS = { buoyancy: 1.5, weight: 0.02, vorticity: 5, turbulence: 14, turbulenceScale: 1.6, turbulenceSpeed: 1.3, turbulenceMask: 2.5, burnRate: 2.8, ignition: 420, heat: 1500, soot: 15, expansion: 7.5, cooling: 0.15, radiativeCooling: 0.16, radiativeRef: 1500, dissipation: 0.03, extraDissipation: 0.35, cycles: 3, wind: [0.8, 0, 0.3], drag: 0.03 };

/** Default charge: unequal pockets thrown outwards around a middle one. */
export function charge(seed, power = 1, n = 7) {
  const r = rng(seed), out = [];
  for (let k = 0; k < n; k++) { const a = (k + 0.8 * r()) * 6.2832 / Math.max(n - 1, 1), q = k ? 1.3 + 1.0 * r() : 0, c = [Math.cos(a) * q, 0.9 + 1.5 * r(), Math.sin(a) * q], sp = (12 + 15 * r()) * power; out.push({ pos: c, radius: (0.75 + 0.75 * r()) * power, vel: V.mul(V.norm([c[0], 1.3 + 1.8 * r(), c[2]]), sp), delay: k ? 0.1 * r() * r() : 0 }); }
  return out;
}
/** Smoking fragments on ballistic paths with drag: position(t). */
function fragments(seed, n, power) {
  const r = rng(seed + 77), out = [];
  for (let k = 0; k < n; k++) { const a = (k + r() * 0.9) * 6.2832 / n, el = 0.5 + 0.75 * r(), v = (20 + 14 * r()) * power, d = [Math.cos(a) * Math.cos(el), Math.sin(el), Math.sin(a) * Math.cos(el)], drag = 1.1 + 0.8 * r(), size = 0.13 + 0.13 * r();
    out.push({ size, at: (t) => { const e = (1 - Math.exp(-drag * t)) / drag, g = -9.81 / drag * (t - e); return [d[0] * v * e, 1.2 + d[1] * v * e + g, d[2] * v * e]; } }); }
  return out;
}

export class Fireball {
  /**
   * @param {object} o size [nx,ny,nz], voxel, min (low corner); walls [{center, half}] axis-aligned; pockets (see charge()); streamers count;
   *   burst seconds, grain noise scale, eddies m/s^2 and eddySize m (small-scale stirring), detailPeriod s (life of the sub-grid noise), power, sim (solver overrides), look (renderer overrides), seed
   */
  constructor(gpu, { size, voxel, min, walls = [], pockets, streamers = STREAMERS, burst = 0.16, grain = 1, dust = 1, skin = 4, skinDepth = 0.28, eddies = 42, eddySize = 0.75, detailPeriod = 0.35, power = 1, sim = {}, look = {}, seed = 1, open = { '-y': false } }) {
    this.gpu = gpu; this.frags = fragments(seed, Math.min(streamers, STREAMERS), power); pockets = (pockets || charge(seed, power)).slice(0, POCKETS);
    this.sim = new GasSolver(gpu, { size, voxel, min, open, detail: true, detailPeriod, label: 'fireball', params: { ...FIRE_DEFAULTS, ...sim },
      hooks: { emitter, force, obstacle, uniforms: { eddies: 'f32', eddySize: 'f32', burst: 'f32', grain: 'f32', pockets: 'f32', dust: 'f32', skin: 'f32', skinDepth: 'f32', streamers: 'f32', walls: 'f32', pocket: `vec4f[${POCKETS}]`, jet: `vec4f[${POCKETS}]`, sA: `vec4f[${STREAMERS}]`, sB: `vec4f[${STREAMERS}]`, wallC: `vec4f[${WALLS}]`, wallB: `vec4f[${WALLS}]` } } });
    const pad = (a, n) => [...a, ...Array.from({ length: n - a.length }, () => [0, 0, 0, 0])], w = walls.slice(0, WALLS);
    this.sim.user.set({ eddies, eddySize, burst, grain, dust, skin, skinDepth, pockets: pockets.length, streamers: this.frags.length, walls: w.length, pocket: pad(pockets.map((k) => [...k.pos, k.radius]), POCKETS), jet: pad(pockets.map((k) => [...k.vel, k.delay || 0]), POCKETS), wallC: pad(w.map((x) => [...x.center, 0]), WALLS), wallB: pad(w.map((x) => [...x.half, 0]), WALLS) });
    this.sim.updateObstacle();
    this.vol = new VolumeRenderer(gpu, { size: this.sim.size, label: 'fireballVol', hooks: { material, uniforms: { dust: 'f32' } }, params: { extinction: 2.6, albedo: [0.34, 0.31, 0.29], g1: 0.55, g2: -0.25, lobe: 0.4, octaves: 3, bounces: 3, shadowDetail: 2, fire: 9, fireRef: 1750, fireOpacity: 3, fireSoot: 0.7, fireChroma: 1.4, fireStart: 520, fireFull: 1150, stepScale: 0.8, detailErode: 0.8, detailWarp: 0.18, detailScale: 0.32, detailContrast: 0.35, ...look } });
    this.vol.user.set({ dust: 1 });
    // {centre, radius} of the light-giving gas and its mean radiant intensity, measured on the GPU every frame
    this.info = gpu.buffer(new Float32Array(12)); this.measure = gpu.kernel({ label: 'fireball.measure', code: Fireball.coneWgsl(0, 0) + /* wgsl */`
      #include <sampling>
      @group(0) @binding(3) var<storage, read_write> fireInfo: FireInfo;
      @compute @workgroup_size(1) fn main() { let L = 3; let n = textureDimensions(fireSrc, L); var c = vec3f(0.0); var w = 0.0; var v = 0.0;
        for (var k = 0u; k < 2u; k++) { for (var z = 0u; z < n.z; z++) { for (var y = 0u; y < n.y; y++) { for (var x = 0u; x < n.x; x++) { let s = textureLoad(fireSrc, vec3u(x, y, z), L); let e = s.r + s.g; let p = mix(fireBox.lo.xyz, fireBox.hi.xyz, (vec3f(f32(x), f32(y), f32(z)) + 0.5) / vec3f(n)); if (k == 0u) { c += p * e; w += e; } else { let d = p - c; v += dot(d, d) * e; } } } }
          if (k == 0u) { c = c / max(w, 1e-6); } }
        let R = clamp(2.1 * sqrt(v / max(w, 1e-6)), 0.5, 14.0); var I = vec3f(0.0); for (var i = 0; i < 24; i++) { let d = fib(f32(i), 24.0); for (var j = 0; j < 4; j++) { let o = onb(d) * vec3f(diskSample(vec2f((f32(j) + 0.5) / 4.0, f32(j) * 0.618)) * R, 0.0); I += fireCone(c + o + d * 40.0, -d, 0.015, 1e9).rgb; } }
        fireInfo.centre = c; fireInfo.radius = R; fireInfo.intensity = I / 96.0 * PI * R * R; }` });
    this.box = gpu.uniforms('FireBox', { lo: 'vec4f', hi: 'vec4f' }, { lo: [...this.sim.min, 0], hi: [...this.sim.max, 0] });
  }
  /** Coarse radiance of the fire along a cone, for soft lighting and rough reflections. Uses 3 bindings from `first`. */
  static coneWgsl(group, first) { return /* wgsl */`
    struct FireInfo { centre: vec3f, radius: f32, intensity: vec3f, pad: f32 }
    struct FireBox { lo: vec4f, hi: vec4f }
    @group(${group}) @binding(${first}) var<uniform> fireBox: FireBox; @group(${group}) @binding(${first + 1}) var fireSrc: texture_3d<f32>; @group(${group}) @binding(${first + 2}) var fireSmp: sampler;
    // rgb = radiance, a = transmittance. tanHalf = cone half-angle tangent; stops at tMax.
    fn fireCone(o: vec3f, d: vec3f, tanHalf: f32, tMax: f32) -> vec4f { let q = select(d, vec3f(1e-6), abs(d) < vec3f(1e-6)); let a = (fireBox.lo.xyz - o) / q; let b = (fireBox.hi.xyz - o) / q; let lo = min(a, b); let hi = max(a, b); var t = max(max(lo.x, max(lo.y, lo.z)), 0.0); let t1 = min(min(hi.x, min(hi.y, hi.z)), tMax); var c = vec3f(0.0); var T = 1.0; let sz = fireBox.hi.xyz - fireBox.lo.xyz; let h = sz.x / f32(textureDimensions(fireSrc).x);
      for (var i = 0; i < 40; i++) { if (t >= t1 || T < 0.01) { break; } let w = max(2.0 * tanHalf * t, h); let ds = min(w * 0.9, t1 - t); let s = textureSampleLevel(fireSrc, fireSmp, (o + d * (t + 0.5 * ds) - fireBox.lo.xyz) / sz, clamp(log2(w / h), 0.0, 4.0)); let k = exp(-s.a * ds); c += T * s.rgb * select((1.0 - k) / max(s.a, 1e-6), ds, s.a * ds < 1e-4); T *= k; t += ds; }
      return vec4f(c, T); }
`; }
  get coneBinds() { return { fireBox: this.box, fireSrc: this.vol.src, fireSmp: this.gpu.samplers.linear, fireInfo: this.info }; }
  step(h) {
    const t = this.sim.time, sA = [], sB = [];
    for (let k = 0; k < STREAMERS; k++) { const f = this.frags[k]; if (!f || t < 0.03) { sA.push([0, 0, 0, 0]); sB.push([0, 0, 0, 0]); continue; } const p = f.at(t - 0.03), q = f.at(t - 0.03 + h), live = q[1] > 0.1 ? Math.exp(-t * 1.1) : 0; sA.push([...p, live ? f.size * 1.6 : 0]); sB.push([...q, live]); }
    this.sim.user.set({ sA, sB }); this.sim.step(h);
  }
  /** Prepare for drawing. advance = seconds since the last solver step. */
  update(advance, relight = true) { this.vol.update(this.sim.volume, { advance, relight }); if (relight) this.measure.run({ ...this.coneBinds }); }
  destroy() { this.sim.destroy(); this.vol.destroy(); this.box.destroy(); this.info.destroy(); }
}
