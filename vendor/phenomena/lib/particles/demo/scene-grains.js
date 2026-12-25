import { SphereRenderer, LightRig } from '../index.js';
import { V } from '../../../core/math.js';
import { FixedStep } from '../../../core/runner.js';
import { GrainSim } from './grains.js';
import { createTable } from './table.js';
import { room } from './scene-silk.js';

export async function grainScene({ gpu, params, q, width, height, seed }) {
  const n = q.grains, sim = new GrainSim(gpu, { count: n, seed }), radius = sim.radius, step = new FixedStep(1 / 3000), rig = new LightRig(gpu, { size: q.shadow, layers: 8, lights: 4 });
  const spheres = new SphereRenderer(gpu, { width, height, rig, code: /* wgsl */`
#include <hash>
@group(1) @binding(0) var<storage, read> gpos: array<vec4f>; @group(1) @binding(1) var<storage, read> grot: array<vec4f>;
fn grain(i: u32) -> Grain { let p = gpos[i]; let h = vec3f(hash11(i + 3u), hash11(i + 700003u), hash11(i + 1700003u)); return Grain(p.xyz, p.w, vec3f(1.0, 0.72 + 0.2 * h.x, 0.62 + 0.22 * h.y), grot[i]); }
fn grainMaterial(i: u32, p: vec3f, n: vec3f, l: vec3f) -> Surface { let h = vec3f(hash11(i + 13u), hash11(i + 500013u), hash11(i + 900013u));
  // strata: the column was filled in layers, so the bands record how the heap sheared
  let y = f32(i) / ${n}.0 + 0.012 * (h.x - 0.5); let k = i32(floor(y * 7.0)) % 3; var r = 0.42;
  var c = mix(vec3f(0.60, 0.43, 0.24), vec3f(0.80, 0.66, 0.44), h.y); if (k == 1) { c = mix(vec3f(0.30, 0.055, 0.018), vec3f(0.46, 0.13, 0.036), h.y); } if (k == 2) { c = mix(vec3f(0.028, 0.03, 0.034), vec3f(0.06, 0.06, 0.062), h.y); r = 0.32; }
  let band = smoothstep(0.10, 0.02, abs(l.z)); c *= 1.0 - 0.45 * band; c *= 0.85 + 0.3 * h.z; return Surface(c, r + 0.15 * h.z, 0.0, normalize(n - 0.18 * band * sign(l.z) * n.zxy), vec3f(0.0)); }
fn box1(x: f32, a: f32) -> f32 { return smoothstep(a, a - 0.25, abs(x)); }
fn grainEnv(d: vec3f, rough: f32) -> vec3f { let up = smoothstep(-0.2, 1.0, d.y); return vec3f(0.03, 0.036, 0.046) * (0.4 + 1.6 * up) + vec3f(0.42, 0.36, 0.28) * box1(d.x + 0.45, 0.55) * box1(d.z + 0.1, 0.7) * step(0.0, d.y); }` });
  const depth = gpu.texture({ size: [width, height], format: 'depth32float' }), table = createTable(gpu, { rig, floor: 0, albedo: [0.035, 0.038, 0.042], rough: 0.5 });
  return {
    lens: 'global',
    update({ dt, time }) { if (time >= 0.1499) sim.release(); for (let k = step.steps(dt); k--;) sim.step(step.h, 4); },
    render({ target, view }) {
      const half = (d) => V.mul(room(d), 0.9 * params.fill);
      rig.set({ center: [0, 0.35, 0], radius: 1.75, span: 1.6, contact: radius * 0.5, lights: [{ position: [-4.2, 3.0, 0.9], color: V.mul([1, 0.84, 0.66], 10 * params.key), size: 0.35 }, { position: [4.2, 1.6, -3.4], color: V.mul([0.6, 0.76, 1], 2.4 * params.key), size: 0.4 }, { dome: half }, { dome: half }] });
      spheres.set({ count: n, binds: { gpos: sim.pos, grot: sim.rot }, ao: 0.9, aoSamples: 8 }); rig.update({ view, casters: [spheres] });
      const p = gpu.pass(target, { depth }); table.draw(p, { view, ...rig.binds }, 3); p.end(); spheres.render({ target, view, depth });
    },
    dispose() { for (const x of [sim, rig, spheres, depth]) x.destroy(); },
  };
}
