/**
 * tunnel.js: a wind tunnel that remembers where every parcel of air came in.
 * Instead of smoke density, the solver carries each parcel's inlet position (y0, z0) and entry time t0. A renderer can then draw any smoke
 * pattern as a function of those labels, so sheets stay thinner than a grid cell however far they are stretched and folded.
 * Needs lib/fluid3d. No scene knowledge: the obstacle is a WGSL signed distance.
 */
import { GasSolver } from '../../lib/fluid3d/index.js';

/** Offset that keeps the labels positive (the solver clamps scalars at zero). Labels are stored multiplied by coverage. */
export const LABEL_BIAS = 0.16;
/** WGSL: recover (y0, z0, t0) from a sampled field value. */
export const labelWgsl = /* wgsl */`fn tunnelLabel(s: vec4f) -> vec3f { return s.yzw / max(s.x, 1e-3) - vec3f(${LABEL_BIAS}, ${LABEL_BIAS}, 0.0); }`;

export class Tunnel {
  /** size: cells. voxel: metres. inlet: x of the upstream face. speed: m/s. seedRadius: radius of the marked stream tube. obstacle: WGSL body of `fn(p: vec3f) -> f32`. force: optional WGSL body returning an acceleration; it can read `uniforms` as user.*, set through sim.user.set(). */
  constructor(gpu, { size, voxel, inlet, floor, speed = 1, seedRadius = 0.12, obstacle, gust = 0.03, force, uniforms = {}, params = {} }) {
    this.speed = speed;
    this.sim = new GasSolver(gpu, {
      size, voxel, min: [inlet, floor, -size[2] * voxel / 2], open: { '-x': true, '+x': true, '-y': false, '+y': false, '-z': false, '+z': false }, label: 'tunnel',
      params: { gravity: [0, 0, 0], buoyancy: 0, weight: 0, cooling: 0, ignition: 1e9, vorticity: 0, turbulence: 0, dissipation: 0, cycles: 3, ...params },
      hooks: {
        uniforms: { speed: 'f32', seedRadius: 'f32', gust: 'f32', ...uniforms },
        ...(force ? { force: `fn gasForce(p: vec3f, g: Gas) -> vec3f { ${force} }` } : {}),
        obstacle: /* wgsl */`fn gasObstacle(p: vec3f) -> Solid { ${obstacle.replace(/return\s+([^;]+);/, 'return Solid($1, vec3f(0.0));')} }`,
        emitter: /* wgsl */`fn gasEmit(p: vec3f, g: ptr<function, Gas>, dt: f32) {
          let start = sim.step == 0u; let x = p.x - sim.origin.x; if (!start && x > 4.0 * sim.h) { return; }
          let c = smoothstep(user.seedRadius + 2.0 * sim.h, user.seedRadius, length(p.yz)); let t0 = max(sim.time + 2.0 - x / user.speed, 0.0);
          (*g).density = c; (*g).temperature = c * (p.y + ${LABEL_BIAS}); (*g).fuel = c * (p.z + ${LABEL_BIAS}); (*g).extra = c * t0;
          let q = vec3f(p.yz * 5.0, sim.time * 1.7); (*g).velocity = user.speed * vec3f(1.0, user.gust * gnoise(q), user.gust * gnoise(q + 17.0)); }`,
      },
    });
    this.sim.user.set({ speed, seedRadius, gust }); this.sim.updateObstacle();
  }
  step(dt) { this.sim.step(dt); }
  get volume() { return this.sim.volume; }
  get size() { return this.sim.size; }
  destroy() { this.sim.destroy(); }
}
