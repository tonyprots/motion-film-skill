import { PuffRenderer, LightRig } from '../index.js';
import { over1D, LINEAR } from '../util.js';
import { V } from '../../../core/math.js';
import { createTable } from './table.js';

/** A rolling ground-hugging plume: puffs are advected by analytic updraft + curl noise, evaluated in closed form per age (no simulation state). */
export async function smokeScene({ gpu, params, q, width, height }) {
  const n = q.puffs, st = gpu.buffer(n * 32), U = gpu.uniforms('PlumeU', { n: 'u32', time: 'f32', dt: 'f32', first: 'u32' }, { n, first: 1 }), rig = new LightRig(gpu, { size: q.shadow, layers: 8, lights: 4 });
  const LIFE = 7;
  const k = gpu.kernel({ label: 'plume', code: /* wgsl */`
#include <noise>
${U.wgsl}${LINEAR}
struct S { p: vec3f, age: f32, v: vec3f, gen: f32 }
@group(0) @binding(0) var<uniform> u: PlumeU; @group(0) @binding(1) var<storage, read_write> st: array<S>;
@compute @workgroup_size(256) fn main(@builtin(local_invocation_index) l: u32, @builtin(workgroup_id) w: vec3u, @builtin(num_workgroups) nw: vec3u) { let i = linGroup(w, nw) * 256u + l; if (i >= u.n) { return; } var s = st[i];
  if (u.first != 0u) { s.age = -f32(i) / f32(u.n) * ${LIFE}.0; s.gen = 0.0; } else { s.age += u.dt; }
  if (s.age > ${LIFE}.0) { s.age -= ${LIFE}.0; s.gen += 1.0; s.p = vec3f(0.0); }
  if (s.age >= 0.0 && s.age < u.dt * 1.001 + 1e-5) { let h = hash33(vec3i(i32(i), i32(s.gen), 5)); let a = 6.2831853 * h.x; let r = 0.12 * pow(h.y, 0.75); s.p = vec3f(r * cos(a) - 0.25, 0.02 + 0.10 * h.z * h.z, r * sin(a)); s.v = vec3f(0.0, 1.35, 0.0); }
  if (s.age > 0.0) { let q = s.p; let rise = 1.25 * exp(-s.age * 0.42) + 0.04; let turb = curlFbm(q * 1.7 + vec3f(0.0, -u.time * 0.45, 3.0), 3) * 0.27 + curl(q * 6.5 - vec3f(0.0, u.time * 0.9, 0.0)) * 0.07; let wind = vec3f(0.24, 0.0, 0.05) * smoothstep(0.1, 1.8, q.y); let tgt = vec3f(0.0, rise, 0.0) + turb * (0.55 + 0.8 * smoothstep(0.0, 1.0, s.age)) + wind; s.v += (tgt - s.v) * (1.0 - exp(-u.dt * 5.0)); s.p += s.v * u.dt; s.p.y = max(s.p.y, 0.02); } st[i] = s; }` });
  const puffs = new PuffRenderer(gpu, { capacity: n, rig, code: /* wgsl */`
#include <hash>
struct S { p: vec3f, age: f32, v: vec3f, gen: f32 }
@group(1) @binding(0) var<storage, read> st: array<S>;
fn puff(i: u32) -> Puff { let s = st[i]; var p: Puff; if (s.age <= 0.0) { return p; } let h = vec2f(hash11(i + 1u), hash11(i + 800001u)); let x = s.age / ${LIFE}.0; p.pos = s.p; p.radius = (0.026 + 0.19 * pow(x, 0.8)) * (0.6 + 0.8 * h.x); p.seed = pcg(i); p.angle = 6.28 * h.y + (h.x - 0.5) * s.age * 0.5;
  p.density = ${(26000 / n * 1.0).toFixed(5)} * 0.8 * smoothstep(0.0, 0.2, x) * pow(1.0 - x, 1.6) * 0.0105 / (p.radius * p.radius + 0.004); p.albedo = vec3f(0.93, 0.92, 0.90); return p; }` });
  const depth = gpu.texture({ size: [width, height], format: 'depth32float' }), table = createTable(gpu, { rig, floor: 0, albedo: [0.05, 0.048, 0.046], rough: 0.7 }); let time = 0, first = 1;
  return {
    lens: 'global',
    update({ dt }) { U.set({ dt, time, first }); first = 0; over1D(k, { u: U, st }, n); time += dt; },
    render({ target, view }) {
      const dome = (d) => { const up = Math.max(0, d[1]); return V.mul([0.03 + 0.03 * up, 0.04 + 0.045 * up, 0.055 + 0.075 * up], 0.5 * params.fill); };
      rig.set({ center: [0.3, 1.3, 0], radius: 2.3, span: 2.4, contact: 0.03, soft: 2.5, lights: [{ position: [-4.8, 2.7, -2.7], color: V.mul([1, 0.72, 0.46], 13 * params.key), size: 0.25 }, { position: [4.5, 3.2, -2.4], color: V.mul([0.42, 0.62, 1], 3.2 * params.key), size: 0.4 }, { dome }, { dome }] });
      puffs.set({ count: n, binds: { st } }); rig.update({ view, casters: [puffs] });
      const p = gpu.pass(target, { depth }); table.draw(p, { view, ...rig.binds }, 3); p.end(); puffs.render({ target, view, depth });
    },
    dispose() { for (const x of [st, U, rig, puffs, depth]) x.destroy(); },
  };
}
