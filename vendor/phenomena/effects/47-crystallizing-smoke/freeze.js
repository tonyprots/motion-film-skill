/**
 * freeze.js — a gas simulation that can be frozen. Wraps lib/fluid3d's GasSolver with a crystallisation front:
 * an arrival-time (eikonal) solve on the same grid whose local speed depends on smoke density, so the front runs
 * along the smoke and cannot cross clear air. Each cell stores the density and velocity it had when the front reached it.
 */
import { GasSolver } from '../../lib/fluid3d/index.js';

const NEVER = 100; // arrival time of cells the front has not reached (seconds after ignition of the front)
const FRONT = (U) => /* wgsl */`
#include <noise>
${U.wgsl}
@group(0) @binding(0) var<uniform> f: Front;
@group(0) @binding(1) var phi: texture_3d<f32>; @group(0) @binding(2) var vel: texture_3d<f32>;
@group(0) @binding(3) var inA: texture_3d<f32>; @group(0) @binding(4) var inV: texture_3d<f32>;
@group(0) @binding(5) var outA: texture_storage_3d<rgba16float, write>; @group(0) @binding(6) var outV: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) g: vec3u) {
  let n = vec3i(f.n); let i = vec3i(g); if (any(i >= n)) { return; }
  var a = textureLoad(inA, i, 0); var v = textureLoad(inV, i, 0);
  if (f.reset > 0u) { a = vec4f(0.0, ${NEVER}.0, 0.0, 0.0); v = vec4f(0.0); }
  else if (a.y >= ${NEVER}.0) {
    let rho = textureLoad(phi, i, 0).x;
    if (rho > f.threshold) {
      let p = f.origin + (vec3f(g) + 0.5) * f.h; let q = p / f.grain;
      // grains of different orientation advance at different speeds: a ragged, fingered front
      let w = 0.75 + 0.55 * gnoise(q) + 0.35 * gnoise(q * 2.7 + 5.0); let speed = f.speed * clamp(w, 0.25, 1.5) * mix(0.4, 1.0, smoothstep(f.threshold, f.threshold * 5.0, rho));
      var T = ${NEVER}.0; if (distance(p, f.seed.xyz) < f.seed.w) { T = 0.0; }
      for (var z = -1; z <= 1; z++) { for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) { let o = vec3i(x, y, z); let j = i + o; if (any(j < vec3i(0)) || any(j >= n)) { continue; } T = min(T, textureLoad(inA, j, 0).y + length(vec3f(o)) * f.h / speed); } } }
      if (T <= f.now) { a = vec4f(rho, T, 0.0, 0.0); v = vec4f(0.5 * (textureLoad(vel, i, 0).xyz + vec3f(textureLoad(vel, i + vec3i(1,0,0), 0).x, textureLoad(vel, i + vec3i(0,1,0), 0).y, textureLoad(vel, i + vec3i(0,0,1), 0).z)), 0.0); } } }
  textureStore(outA, i, a); textureStore(outV, i, v);
}`;
const GATHER = (U) => /* wgsl */`
${U.wgsl}
// dir = direction in which the front was moving here (gradient of the arrival time)
struct Cell { index: u32, rho: f32, time: f32, dirX: f32, vel: vec3f, dirY: f32, grad: vec3f, dirZ: f32 }
@group(0) @binding(0) var<uniform> f: Front; @group(0) @binding(1) var inA: texture_3d<f32>; @group(0) @binding(2) var inV: texture_3d<f32>;
@group(0) @binding(3) var<storage, read_write> count: atomic<u32>; @group(0) @binding(4) var<storage, read_write> cells: array<Cell>;
fn R(i: vec3i) -> f32 { return textureLoad(inA, clamp(i, vec3i(0), vec3i(f.n) - 1), 0).x; }
@compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) g: vec3u) { let i = vec3i(g); if (any(i >= vec3i(f.n))) { return; } let a = textureLoad(inA, i, 0); if (a.x <= f.threshold) { return; }
  var d = vec3f(0.0); var e = vec3f(0.0); for (var z = -2; z <= 2; z++) { for (var y = -2; y <= 2; y++) { for (var x = -2; x <= 2; x++) { let o = vec3f(f32(x), f32(y), f32(z)); let b = textureLoad(inA, clamp(i + vec3i(x, y, z), vec3i(0), vec3i(f.n) - 1), 0); let w = exp(-0.35 * dot(o, o)); d += o * b.x * w; if (b.y < 99.0) { e += o * (b.y - a.y) * w; } } } }
  let k = atomicAdd(&count, 1u); if (k < arrayLength(&cells)) { cells[k] = Cell(g.x + f.n.x * (g.y + f.n.y * g.z), a.x, a.y, e.x, textureLoad(inV, i, 0).xyz, e.y, d, e.z); } }`;

export class FreezingGas {
  /** gas: GasSolver options; its hooks may use everything except @binding(8), which holds the frozen field. */
  constructor(gpu, { gas, front = {} }) {
    this.gpu = gpu; this.front = { speed: 0.5, threshold: 0.04, grain: 0.05, seed: [0, 0, 0, 0.03], ...front }; this.start = Infinity; const self = this, H = gas.hooks || {};
    const size = gas.size.map((s) => Math.ceil(s / 16) * 16), tex = (l) => gpu.texture({ label: l, size, format: 'rgba16float', dim: '3d' }); this.a = [tex('frozenA0'), tex('frozenA1')]; this.v = [tex('frozenV0'), tex('frozenV1')];
    this.sim = new GasSolver(gpu, { ...gas, size, hooks: { ...H, uniforms: { ...(H.uniforms || {}), frozenNow: 'f32' }, get binds() { return { ...(H.binds || {}), frozen: self.a[0] }; },
      resources: `${H.resources || ''}\n@group(0) @binding(8) var frozen: texture_3d<f32>;\nfn frozenAge(p: vec3f) -> f32 { let i = vec3i((p - sim.origin) / sim.h); return user.frozenNow - textureLoad(frozen, clamp(i, vec3i(0), sim.n - 1), 0).y; }`,
      emitter: (H.emitter || 'fn emit0(p: vec3f, g: ptr<function, Gas>, dt: f32) {}').replace(/fn gasEmit\b/, 'fn emit0') + '\nfn gasEmit(p: vec3f, g: ptr<function, Gas>, dt: f32) { let age = frozenAge(p); if (age >= 0.0) { (*g).density *= exp(-9.0 * dt); (*g).temperature *= exp(-9.0 * dt); (*g).velocity *= exp(-14.0 * dt); return; } emit0(p, g, dt); }' } });
    this.U = gpu.uniforms('Front', { origin: 'vec3f', h: 'f32', n: 'vec3u', speed: 'f32', seed: 'vec4f', threshold: 'f32', grain: 'f32', now: 'f32', reset: 'u32' });
    this.kf = gpu.kernel({ label: 'freeze.front', code: FRONT(this.U) }); this.kg = gpu.kernel({ label: 'freeze.gather', code: GATHER(this.U) }); this.sim.user.set({ frozenNow: -1 }); this.recording = true; this.pass(0, 1);
  }
  get now() { return this.sim.time - this.start; }
  pass(now, reset = 0) {
    const { sim, a, v } = this; this.U.set({ ...this.front, origin: sim.min, h: sim.h, n: sim.size, now, reset }); this.kf.over({ f: this.U, phi: sim.phi.read, vel: sim.vel.read, inA: a[0], inV: v[0], outA: a[1], outV: v[1] }, sim.size); a.reverse(); v.reverse();
  }
  /** Remember the gas state so that replay() can return to it. */
  mark() { const s = this.sim; this.saved = [s.vel.read, s.phi.read].map((t) => { const c = this.gpu.texture({ label: 'saved', size: t.size, format: 'rgba16float', dim: '3d' }); this.gpu.copyTex(t, c); return c; }); this.savedAt = { time: s.time, steps: s.steps }; }
  /** Begin freezing now. */
  ignite() { this.start = this.sim.time; }
  /** One gas step. While recording, the front advances with it (several sub-iterations, at most one cell each). */
  step(dt) {
    const s = this.sim; s.user.set({ frozenNow: this.now > 0 ? this.now : -1 }); s.step(dt); if (!this.recording || !(this.now > 0)) return;
    const n = Math.min(12, Math.ceil(this.front.speed * 1.5 * dt / s.h) + 1); for (let i = 0; i < n; i++) this.pass(this.now - dt * (1 - (i + 1) / n));
  }
  /** Rewind the gas to mark(), keeping the complete frozen field: the freeze can now be shown while its result is known. */
  replay() { const s = this.sim; this.gpu.copyTex(this.saved[0], s.vel.read); this.gpu.copyTex(this.saved[1], s.phi.read); Object.assign(s, this.savedAt); this.recording = false; }
  /** Density, arrival time: rgba16f 3D texture. */
  get frozen() { return this.a[0]; }
  /** Frozen cells as a Float32Array of 12 floats [index(u32), density, time, Dx, velocity xyz, Dy, density gradient xyz, Dz] (D = front direction), sorted by cell. */
  async cells(max = 3e6) {
    const g = this.gpu, c = g.buffer(16), b = g.buffer(max * 48); this.kg.over({ f: this.U, inA: this.a[0], inV: this.v[0], count: c, cells: b }, this.sim.size); const n = Math.min(max, (await g.read(c, Uint32Array))[0]); if (!n) { b.destroy(); c.destroy(); return new Float32Array(0); }
    const raw = await g.read(b, Float32Array, n * 48), id = new Uint32Array(raw.buffer), ord = Uint32Array.from({ length: n }, (_, i) => i).sort((x, y) => id[x * 12] - id[y * 12]), out = new Float32Array(n * 12), oi = new Uint32Array(out.buffer);
    for (let i = 0; i < n; i++) { const s = ord[i] * 12; out.set(raw.subarray(s, s + 12), i * 12); oi[i * 12] = id[s]; } b.destroy(); c.destroy(); return out;
  }
  destroy() { this.sim.destroy(); [...this.a, ...this.v, ...(this.saved || [])].forEach((t) => t.destroy()); this.U.destroy(); }
}
