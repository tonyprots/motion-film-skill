import { PointRenderer, LightRig } from '../index.js';
import { createTable } from './table.js';

/** Grinder sparks: closed-form ballistics with drag and one bounce, drawn as shutter-swept, depth-tested, defocused points. No simulation state. */
export async function sparkScene({ gpu, params, q, width, height }) {
  const n = q.sparks, U = gpu.uniforms('SparkU', { time: 'f32', bright: 'f32' }), rig = new LightRig(gpu, { size: 64, layers: 4, lights: 2 }), depth = gpu.texture({ size: [width, height], format: 'depth32float' });
  const points = new PointRenderer(gpu, { width, height, heroCapacity: 131072, code: /* wgsl */`
#include <color>
#include <noise>
${U.wgsl}
@group(1) @binding(0) var<uniform> sp: SparkU;
struct Fly { p: vec3f, v: vec3f }
fn fly(o: vec3f, v0: vec3f, k: f32, t: f32) -> Fly { let e = exp(-k * t); let g = vec3f(0.0, -9.8, 0.0); return Fly(o + (v0 - g / k) * (1.0 - e) / k + g / k * t, (v0 - g / k) * e + g / k); }
fn point(i: u32) -> Point {
  let life = 0.35 + 0.85 * pow(hash11(i * 7u + 1u), 2.0); let ph = sp.time / life + hash11(i * 7u + 2u); let gen = u32(floor(ph)); let t = fract(ph) * life; let s = i * 7919u + gen * 104729u; let h = vec4f(hash11(s), hash11(s + 1u), hash11(s + 2u), hash11(s + 3u));
  let burst = 0.35 + 0.65 * smoothstep(-0.2, 0.7, gnoise(vec3f((sp.time - t) * 5.0, 1.0, 2.0))); var P: Point; if (h.w > burst) { return P; }
  let a = 6.2831853 * h.x; let sprd = 0.30 * pow(h.y, 1.6); let sp0 = mix(2.2, 7.5, h.z); let dir = normalize(vec3f(0.92, 0.42, 0.10) + sprd * vec3f(-0.4 * cos(a), cos(a), sin(a))); let k = mix(1.2, 3.5, h.w); let o = vec3f(-0.95, 0.42, 0.0);
  var f = fly(o, dir * sp0, k, t); if (f.p.y < 0.0) { var lo = 0.0; var hi = t; for (var j = 0; j < 14; j++) { let m = 0.5 * (lo + hi); if (fly(o, dir * sp0, k, m).p.y > 0.0) { lo = m; } else { hi = m; } } let b = fly(o, dir * sp0, k, lo); let jit = vec3f(hash11(s + 5u) - 0.5, 0.25 * hash11(s + 7u), hash11(s + 6u) - 0.5) * 1.1; f = fly(vec3f(b.p.x, 0.0005, b.p.z), b.v * vec3f(0.5, -0.38, 0.5) + jit * length(b.v) * 0.3, k, t - lo); }
  let x = t / life; let T = mix(2350.0, 1250.0, pow(x, 0.7)); P.pos = f.p; P.vel = f.v; P.color = blackbody(T) * pow(T / 2000.0, 7.0) * sp.bright * mix(0.3, 2.0, hash11(i + 31u)) * smoothstep(1.0, 0.8, x); return P;
}` });
  // A warm pool of light on the floor stands in for the illumination of the spray itself
  const table = createTable(gpu, { rig, floor: 0, albedo: [0.06, 0.058, 0.056], rough: 0.4 });
  return {
    render({ target, view, time, camera }) {
      rig.set({ center: [0.8, 0.2, 0], radius: 1.2, lights: [{ position: [-0.75, 0.62, 0.05], color: [2.4, 1.15, 0.42], size: 0.02, refDistance: 1 }, { dir: [0.5, 0.6, -0.7], color: [0.05, 0.07, 0.1] }] }); rig.update({ view, casters: [] });
      const p = gpu.pass(target, { depth }); table.draw(p, { view, ...rig.binds }, 3); p.end(); U.set({ time, bright: 26 * params.brightness / 0.09 });
      points.render({ target, view, depth, binds: { sp: U }, count: n, refDistance: 3, shutter: 1 / 60 / view.values.subCount, blades: 9, bladeRound: 0.35, rim: 0.3, catEye: 0.35, heroThreshold: 0.02 });
    },
    points, dispose() { for (const x of [U, rig, depth, points]) x.destroy(); },
  };
}
