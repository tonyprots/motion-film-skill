import { StrandRenderer, LightRig, strandBuffer } from '../index.js';
import { V, sstep } from '../../../core/math.js';
import { createHank } from './hank.js';
import { createTable } from './table.js';

/** Soft overcast room: dim cool dome, warmer toward one wall. */
export const room = (d) => { const up = sstep(-0.2, 1, d[1]), warm = sstep(0.2, 1, V.dot(d, [-0.7, 0.35, 0.62])); return [0.018 + 0.05 * up + 0.1 * warm, 0.021 + 0.06 * up + 0.08 * warm, 0.026 + 0.085 * up + 0.05 * warm]; };

export async function silkScene({ gpu, params, q, width, height, shot }) {
  const hank = createHank(gpu, { strands: q.threads, points: q.threadPoints }), rig = new LightRig(gpu, { size: q.shadow, layers: 8, lights: 4 });
  const M = gpu.uniforms('SilkU', { rough: 'f32', scatter: 'f32', ply: 'f32', sheen: 'f32', hair: 'f32' });
  const strands = new StrandRenderer(gpu, { width, height, points: hank.points, rig, subdivide: shot.subdivide ?? 2, shadowSubdivide: shot.subdivide ? 2 : 1, code: strandBuffer(hank.points) + /* wgsl */`
${M.wgsl}
@group(1) @binding(1) var<uniform> silk: SilkU;
fn strandMaterial(s: u32, u: f32, p: vec3f) -> Fibre {
  let h = vec3f(hash11(s + 11u), hash11(s + 5000011u), hash11(s + 9000011u)); let cord = s % 7u;
  var c = mix(vec3f(0.50, 0.018, 0.016), vec3f(0.72, 0.055, 0.028), h.x); if (cord == 2u || cord == 5u) { c = mix(vec3f(0.80, 0.50, 0.19), vec3f(0.92, 0.66, 0.33), h.x); } if (cord == 0u && h.y > 0.6) { c = vec3f(0.30, 0.012, 0.03); }
  if (silk.hair > 0.5) { return Fibre(mix(vec3f(0.30, 0.135, 0.055), vec3f(0.46, 0.25, 0.115), h.x * h.x) * (0.7 + 0.5 * h.z), 0.26 + 0.1 * h.y, 1.0, 0.0, 0.7, 0.0, vec3f(0.0)); }
  return Fibre(c * (0.45 + 0.35 * h.z), silk.rough * (0.85 + 0.4 * h.y), silk.sheen * (0.7 + 0.6 * h.z), 1.0, silk.scatter, silk.ply, vec3f(0.0)); }` });
  const depth = gpu.texture({ size: [width, height], format: 'depth32float' });
  const table = createTable(gpu, { rig, floor: hank.floor, albedo: [0.030, 0.028, 0.027], rough: 0.55 });
  const setup = () => rig.set({ center: [0, 0, 0], radius: 1.95, span: 1.6, contact: 0.006, lights: [
    { position: [-4.4, 3.5, 0.6], color: V.mul([1.0, 0.82, 0.62], 13 * params.key), size: 0.5 },
    { position: [3.6, 2.4, -4.0], color: V.mul([0.55, 0.74, 1.0], 5 * params.key), size: 0.4 },
    { dome: room }, { dome: room }] });
  // two dome slots each carry the full sphere, so halve them
  const half = (d) => V.mul(room(d), 0.85 * params.fill); let time0 = 0;
  return {
    lens: 'global',
    update({ dt }) { time0 += dt; },
    render({ target, view, camera }) {
      setup(); rig.lights[2] = { dome: half }; rig.lights[3] = { dome: half };
      hank.step({ time: time0, radius: (shot.hair ? 0.0008 : 0.0011) * params.thread * Math.sqrt(40000 / hank.strands), fray: 1, loosen: params.loosen }); M.set({ rough: params.rough, scatter: 0.8, sheen: params.sheen, hair: shot.hair ? 1 : 0, ply: camera.ply ?? 0 });
      strands.set({ strands: hank.strands, binds: { pts: hank.pts, silk: M } }); rig.update({ view, casters: [strands] });
      const p = gpu.pass(target, { depth }); table.draw(p, { view, ...rig.binds }, 3); p.end();
      strands.render({ target, view, depth });
    },
    dispose() { for (const x of [hank, rig, strands, depth, M]) x.destroy(); },
  };
}
