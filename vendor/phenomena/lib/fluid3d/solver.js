/** lib/fluid3d/solver.js — 3D gas on a staggered grid. API and algorithm: README.md. */
import { Multigrid } from './multigrid.js';
import * as W from './solver.wgsl.js';

export const GAS_DEFAULTS = {
  gravity: [0, -9.81, 0], buoyancy: 1, weight: 0.05, ambientK: 293, wind: [0, 0, 0], drag: 0,
  vorticity: 2, turbulence: 0, turbulenceScale: 1, turbulenceSpeed: 0.5, turbulenceMask: 1,
  dissipation: 0, extraDissipation: 0, cooling: 0.1, radiativeCooling: 0, radiativeRef: 1500,
  ignition: 600, burnRate: 4, heat: 1800, soot: 1, expansion: 3,
  maccormack: 1, maccormackVel: 1, cycles: 2, smoothing: 2,
};
const FACES = ['-x', '+x', '-y', '+y', '-z', '+z'];

export class GasSolver {
  constructor(gpu, { size = [128, 192, 128], voxel = 0.05, min, open = { '-y': false }, params = {}, hooks = {}, dynamicObstacle = false, detail = false, detailPeriod = 2.5, label = 'gas' } = {}) {
    this.gpu = gpu; const q = Math.min(...size) >= 64 ? 16 : 8; this.size = size = size.map((s) => Math.max(q, Math.ceil(s / q) * q)); this.h = voxel;
    this.min = min || [-size[0] * voxel / 2, 0, -size[2] * voxel / 2]; this.max = this.min.map((m, a) => m + size[a] * voxel);
    this.params = { ...GAS_DEFAULTS, ...params }; this.hooks = hooks; this.dynamicObstacle = dynamicObstacle; this.label = label; this.time = 0; this.steps = 0;
    this.open = Object.fromEntries(FACES.map((f) => [f, typeof open === 'boolean' ? open : open[f] ?? true])); this.closedBox = !Object.values(this.open).some(Boolean);
    this.sim = gpu.uniforms('Sim', W.SIM_FIELDS); this.user = gpu.uniforms('User', { ...(hooks.uniforms || {}), _pad: 'f32' });
    const f = 'rgba16float', T = (n, s) => gpu.texture({ label: `${label}.${n}`, size: s, format: f, dim: '3d' }), P = (n, s) => { const a = T(n + '0', s), b = T(n + '1', s); return { read: a, write: b, swap() { [this.read, this.write] = [this.write, this.read]; }, destroy() { a.destroy(); b.destroy(); } }; };
    const s1 = size.map((s) => s + 1); this.vel = P('vel', s1); this.phi = P('phi', size); this.tmpV = T('tmpV', s1); this.tmpS = T('tmpS', size); this.mg = new Multigrid(gpu, { size, label: label + '.mg' });
    this.detailPeriod = detailPeriod; if (detail) { const d = size.map((s) => s / 2); this.dA = P('detailA', d); this.dB = P('detailB', d); }
    const src = { ...hooks, simStruct: this.sim.wgsl, userStruct: this.user.wgsl }, K = (name, code, entry = 'main') => gpu.kernel({ label: `${label}.${name}`, code: code(src), entry });
    this.k = { sf: K('advectS', W.advectScalar, 'forward'), sc: K('correctS', W.advectScalar, 'correct'), vf: K('advectV', W.advectVelocity, 'forward'), vc: K('correctV', W.advectVelocity, 'correct'), curl: K('curl', W.curl), src: K('sources', W.sources), force: K('force', W.applyForce), div: K('divergence', W.divergence), proj: K('project', W.project), w: K('weights', W.weights) };
    if (detail) this.k.detail = K('detail', W.detail); this.src = src; this.reset();
  }
  /** Uniform values, plus everything the hooks may need. */
  get binds() { return { sim: this.sim, user: this.user, smp: this.gpu.samplers.linear, ...(this.hooks.binds || {}) }; }
  setUniforms(dt) {
    const o = this.open, b = (f) => (o[f] ? 1 : 0), p = this.params; let detailReset = 0;
    if (this.dA) { const c = (t, k) => Math.floor(t / this.detailPeriod + k * 0.5), t1 = this.time + dt; for (let k = 0; k < 2; k++) if (this.steps === 0 || c(t1, k) !== c(this.time, k)) detailReset |= 1 << k; }
    this.sim.set({ ...p, origin: this.min, h: this.h, n: this.size, dt, time: this.time, step: this.steps, openLo: [b('-x'), b('-y'), b('-z')], openHi: [b('+x'), b('+y'), b('+z')], detailReset });
  }
  /** Zero every field and restart the clock. */
  reset() {
    this.time = 0; this.steps = 0; const z = (this.kz ||= this.gpu.kernel({ label: 'gas.zero', code: `@group(0) @binding(0) var dst: texture_storage_3d<rgba16float, write>; @compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) g: vec3u) { if (all(g < textureDimensions(dst))) { textureStore(dst, g, vec4f(0.0)); } }` }));
    for (const t of [this.vel.read, this.vel.write, this.phi.read, this.phi.write, this.tmpV, this.tmpS, ...(this.dA ? [this.dA.read, this.dA.write, this.dB.read, this.dB.write] : [])]) z.over({ dst: t }, t.size);
    this.mg.clear(); this.setUniforms(1 / 60); this.updateObstacle(); return this;
  }
  /** Re-evaluate the obstacle hook. Automatic every step when dynamicObstacle is true. */
  updateObstacle() { this.k.w.over({ ...this.binds, dst: this.mg.weights }, this.mg.weights.size); this.mg.coarsen(); return this; }
  /** Record one time step of dt seconds. */
  step(dt) {
    const { k, vel, phi, tmpV, tmpS, mg, size: n } = this, n1 = n.map((s) => s + 1), p = this.params; this.setUniforms(dt); const B = this.binds;
    if (this.dynamicObstacle) this.updateObstacle();
    // transport everything through the old divergence-free velocity
    if (p.maccormack > 0) { k.sf.over({ ...B, vel: vel.read, phi: phi.read, dst: tmpS }, n); k.sc.over({ ...B, vel: vel.read, phi: phi.read, hat: tmpS, dst: phi.write }, n); } else k.sf.over({ ...B, vel: vel.read, phi: phi.read, dst: phi.write }, n);
    if (this.dA) { k.detail.over({ ...B, vel: vel.read, dA: this.dA.read, dB: this.dB.read, oA: this.dA.write, oB: this.dB.write }, this.dA.read.size); this.dA.swap(); this.dB.swap(); }
    if (p.maccormackVel > 0) { k.vf.over({ ...B, vel: vel.read, dst: tmpV }, n1); k.vc.over({ ...B, vel: vel.read, hat: tmpV, dst: vel.write }, n1); } else k.vf.over({ ...B, vel: vel.read, dst: vel.write }, n1);
    phi.swap(); vel.swap();
    // sources and forces
    if (p.vorticity > 0) k.curl.over({ ...B, vel: vel.read, dst: tmpV }, n);
    k.src.over({ ...B, vel: vel.read, phi: phi.read, curlTex: tmpV, dst: phi.write, dforce: tmpS }, n); phi.swap();
    k.force.over({ ...B, vel: vel.read, force: tmpS, wt: mg.weights, dst: vel.write }, n1); vel.swap();
    // pressure projection
    k.div.over({ ...B, vel: vel.read, force: tmpS, wt: mg.weights, rhs: mg.rhs }, n); if (this.closedBox) mg.removeMean();
    mg.solve({ cycles: p.cycles, pre: p.smoothing, post: p.smoothing });
    k.proj.over({ ...B, vel: vel.read, p: mg.p, wt: mg.weights, dst: vel.write }, n1); vel.swap();
    this.time += dt; this.steps++; return this;
  }
  /** Everything a VolumeRenderer needs. Textures swap every step, so read this getter each time. */
  get volume() {
    const v = { field: this.phi.read, velocity: this.vel.read, min: this.min, max: this.max, size: this.size, open: this.open, detail: null };
    if (this.dA) { const w = [], cycle = []; for (let k = 0; k < 2; k++) { const x = this.time / this.detailPeriod + k * 0.5; cycle.push(Math.floor(x)); w.push(1 - Math.abs(2 * (x - Math.floor(x)) - 1)); } v.detail = { a: this.dA.read, b: this.dB.read, weights: w, cycle }; }
    return v;
  }
  /** Async diagnostics of the current state: total mass, remaining divergence, energy, extremes, NaN flag. */
  async stats() {
    const n = this.size, nb = [Math.ceil(n[0] / 8), Math.ceil(n[1] / 8), Math.ceil(n[2] / 4)], N = nb[0] * nb[1] * nb[2], g = this.gpu; this.k.stats ||= g.kernel({ label: 'gas.stats', code: W.stats(this.src) }); this.stat ||= g.buffer(48 * N);
    this.k.div.over({ ...this.binds, vel: this.vel.read, force: this.tmpS, wt: this.mg.weights, rhs: this.mg.rhs }, n); // div u - expansion after projection
    this.k.stats.run({ ...this.binds, vel: this.vel.read, phi: this.phi.read, wt: this.mg.weights, rhs: this.mg.rhs, stat: this.stat }, ...nb);
    const a = await g.read(this.stat), s = new Float64Array(12); for (let i = 0; i < a.length; i++) { const c = i % 12; if (c < 7) s[c] += a[i]; else s[c] = Math.max(s[c], a[i]); } const V = this.h ** 3;
    return { time: this.time, mass: s[0] * V, heat: s[1] * V, fuel: s[2] * V, extra: s[3] * V, divRms: Math.sqrt(s[4] / Math.max(s[5], 1)), divMax: s[7], kinetic: s[6] * V, maxSpeed: s[8], maxDensity: s[9], maxTemperature: s[10], bad: s[11] > 0 };
  }
  /** Approximate GPU memory in bytes. */
  get bytes() { const c = this.size[0] * this.size[1] * this.size[2]; return c * (8 * 6 + 12 * 8 / 7) + (this.dA ? c / 8 * 32 : 0); }
  destroy() { this.vel.destroy(); this.phi.destroy(); this.tmpV.destroy(); this.tmpS.destroy(); this.dA?.destroy(); this.dB?.destroy(); this.mg.destroy(); this.sim.destroy(); this.user.destroy(); this.stat?.destroy(); }
  dispose() { this.destroy(); }
}
