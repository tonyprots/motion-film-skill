/** Position-based granular flow built on NeighborGrid: Jacobi contacts with friction (Macklin et al. 2014). A cylindrical column is released and collapses into a heap (Lube et al. 2004). Units: 1 = 10 cm, real gravity, meant to be filmed in slow motion. */
import { NeighborGrid } from '../index.js';
import { over1D, LINEAR } from '../util.js';
export class GrainSim {
  /** Column of radius r0 and height h0 filled with `count` jittered grains; walls stay up until release(). */
  constructor(gpu, { count, r0 = 0.45, h0 = 1.1, seed = 1 }) {
    const radius = Math.cbrt(Math.PI * r0 * r0 * h0 / count) / 2.04; this.gpu = gpu; this.count = count; this.radius = radius; this.pos = gpu.buffer(count * 16); this.prev = gpu.buffer(count * 16); this.next = gpu.buffer(count * 16); this.rot = gpu.buffer(count * 16);
    this.grid = new NeighborGrid(gpu, { capacity: count, radius: radius * 2.02, min: [-1.7, -0.05, -1.7], max: [1.7, h0 + 0.1, 1.7] });
    this.U = gpu.uniforms('SimU', { n: 'u32', r: 'f32', dt: 'f32', seed: 'u32', wall: 'f32' }, { n: count, r: radius, seed, wall: r0 }); this.fresh = true;
    const init = new Float32Array(count * 4); let k = 0; const s = 2.04 * radius; for (let y = 0; k < count; y++) for (let x = -Math.ceil(r0 / s); x <= r0 / s && k < count; x++) for (let z = -Math.ceil(r0 / s); z <= r0 / s && k < count; z++) { const X = (x + 0.5 * (y & 1)) * s, Z = (z + 0.5 * (y & 1)) * s; if (Math.hypot(X, Z) < r0 - radius) init.set([X, (y + 0.5) * s, Z, 0], k++ * 4); }
    gpu.write(this.pos, init);
    const H = /* wgsl */`${this.U.wgsl}${LINEAR}
#include <hash>
@group(0) @binding(0) var<uniform> u: SimU; @group(0) @binding(1) var<storage, read_write> pos: array<vec4f>; @group(0) @binding(2) var<storage, read_write> prev: array<vec4f>; @group(0) @binding(3) var<storage, read_write> next: array<vec4f>; @group(0) @binding(4) var<storage, read_write> rot: array<vec4f>;

`;
    const M = (b) => `@compute @workgroup_size(256) fn main(@builtin(local_invocation_index) l: u32, @builtin(workgroup_id) w: vec3u, @builtin(num_workgroups) nw: vec3u) { let i = linGroup(w, nw) * 256u + l; if (i >= u.n) { return; } ${b} }`;
    this.kSpawn = gpu.kernel({ label: 'grain-init', code: H + M(/* wgsl */`let h = vec3f(hash11(i * 3u + u.seed), hash11(i * 3u + 1u + u.seed), hash11(i * 3u + 2u + u.seed)); pos[i] = vec4f(pos[i].xyz + (h - 0.5) * 0.2 * u.r, u.r * mix(0.82, 1.0, hash11(i + 99u))); prev[i] = pos[i]; rot[i] = normalize(vec4f(h * 2.0 - 1.0, hash11(i + 5u) - 0.5));`) });
    this.kPredict = gpu.kernel({ label: 'grain-predict', code: H + M(/* wgsl */`let p = pos[i]; var v = (p.xyz - prev[i].xyz) / u.dt; v.y -= 98.0 * u.dt; let s = length(v); v *= min(1.0, 0.9 * u.r / u.dt / max(s, 1e-6)); prev[i] = vec4f(p.xyz, prev[i].w); pos[i] = vec4f(p.xyz + v * u.dt, p.w);`) });
    this.kSolve = gpu.kernel({ label: 'grain-solve', code: H + this.grid.wgsl(1) + M(/* wgsl */`let p = pos[i]; var dp = vec3f(0.0); var c = 0.0; let mine = p.xyz - prev[i].xyz;
      ${this.grid.loop('p.xyz', /* wgsl */`if (j == i || r2 < 1e-14) { continue; } let R = p.w + q.w; if (r2 < R * R) { let dist = sqrt(r2); let n = d / dist; let pen = R - dist; let h = 1.0 - clamp((q.y - p.y) / u.r, -1.0, 1.0) * 0.15; /* the lower grain of a pair acts heavier: stiffer stacks */ dp += n * pen * 0.5 * h; c += 1.0; let rel = mine - (pos[j].xyz - prev[j].xyz); let tv = rel - n * dot(rel, n); let tl = length(tv); dp -= tv * 0.5 * min(1.0, 0.4 * pen / max(tl, 1e-9)); }`)}
      var x = p.xyz + dp / max(c, 1.0) * 1.35; let rr = length(x.xz); if (u.wall > 0.0 && rr > u.wall - p.w) { x = vec3f(x.x / rr * (u.wall - p.w), x.y, x.z / rr * (u.wall - p.w)); } if (x.y < p.w) { let push = p.w - x.y; x.y = p.w; let t = x.xz - prev[i].xz; let tl = length(t); x = vec3f(x.x, x.y, x.z) - vec3f(t.x, 0.0, t.y) * min(1.0, 0.45 * push / max(tl, 1e-9)); }
      next[i] = vec4f(x, p.w);`) });
    this.kSleep = gpu.kernel({ label: 'grain-finish', code: H + M(/* wgsl */`let q = pos[i]; let d = q.xyz - prev[i].xyz; let L = length(d); if (L < 98.0 * u.dt * u.dt * 0.25) { pos[i] = vec4f(prev[i].xyz, q.w); } else { let ax = cross(vec3f(0.0, 1.0, 0.0), d) / q.w * 0.5; let r = rot[i]; let w = vec4f(ax * 0.5, 0.0); rot[i] = normalize(r + vec4f(w.xyz * r.w + cross(w.xyz, r.xyz), -dot(w.xyz, r.xyz))); }`) });
  }
  get B() { return { u: this.U, pos: this.pos, prev: this.prev, next: this.next, rot: this.rot }; }
  release() { this.U.set({ wall: 0 }); }
  step(dt, iterations = 3) {
    this.U.set({ dt }); const n = this.count; if (this.fresh) { this.fresh = false; this.gpu.flush(); over1D(this.kSpawn, this.B, n); } over1D(this.kPredict, this.B, n);
    for (let k = 0; k < iterations; k++) { this.grid.build(this.pos, n); over1D(this.kSolve, { ...this.B, ...this.grid.binds }, n); this.gpu.copy(this.next, this.pos, n * 16); }
    over1D(this.kSleep, this.B, n);
  }
  destroy() { for (const x of [this.pos, this.prev, this.next, this.rot, this.grid, this.U]) x.destroy(); }
}
