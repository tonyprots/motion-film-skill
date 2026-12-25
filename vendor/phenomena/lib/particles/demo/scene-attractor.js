import { PointRenderer } from '../index.js';
import { createAttractor } from './attractor.js';

export async function attractorScene({ gpu, params, q, width, height, seed }) {
  const att = createAttractor(gpu, { count: Math.round(q.points * 1e6), system: params.system, seed }); await att.init();
  const U = gpu.uniforms('LookU', { warm: 'vec3f', bright: 'f32', cool: 'vec3f', glint: 'f32', time: 'f32', speed: 'f32' });
  const points = new PointRenderer(gpu, { width, height, code: /* wgsl */`
${U.wgsl}
@group(1) @binding(0) var<storage, read> pos: array<vec4f>; @group(1) @binding(1) var<uniform> look: LookU;
${att.flow}
fn point(i: u32) -> Point {
  let q = pos[i]; let v = flow(q.xyz); let sp = length(v) / ${att.vRef.toFixed(2)}; let p = toWorld(q.xyz);
  // slow grains are cold ash, fast grains glow like heated brass; filaments are finer and brighter
  let k = smoothstep(0.1, 0.95, sp); var c = mix(look.cool, look.warm, k) * (0.35 + 1.5 * k * k);
  if (q.w >= 1.0) { c *= 0.5 + 2.6 * (q.w - 1.0); }
  // one grain in 400 is a mica flake: it tumbles and flashes when its facet lines up with the key light
  let h = pcg(i); if (h % 400u == 0u) { let a = look.time * (0.5 + 1.6 * u2f(pcg(h + 1u))) + 6.2831853 * u2f(pcg(h + 2u)); let f = pow(abs(cos(a)), 24.0); c = mix(c, look.warm * 1.4, 0.7) * (3.0 + look.glint * f * pow(u2f(pcg(h + 3u)), 3.0)); }
  return Point(p, 0.0, c * look.bright, v.xzy * ${att.scale} * look.speed);
}` });
  const back = gpu.screen({ label: 'att-back', code: /* wgsl */`
@fragment fn fs(in: FsIn) -> @location(0) vec4f { let d = (in.uv - vec2f(0.42, 0.5)) * vec2f(1.5, 1.0); return vec4f(vec3f(0.0035, 0.0042, 0.0058) * exp(-dot(d, d) * 3.0) + 0.0006, 1.0); }` });
  return {
    update({ dt }) { att.step(dt * params.flow); },
    render({ target, view, time, camera }) {
      back.full({}, target); U.set({ warm: [1.0, 0.36, 0.1], cool: [0.13, 0.22, 0.34], bright: params.brightness * 11.5e6 / att.count, glint: params.glint, time, speed: att.speed * params.flow });
      points.render({ target, view, binds: { pos: att.pos, look: U }, count: att.count, refDistance: camera.ref ?? 4.5, taps: q.taps, blades: 9, bladeRound: 0.35, rim: 0.35, catEye: 0.45, detail: 5, heroThreshold: params.hero });
    },
    points, dispose() { points.destroy(); att.destroy(); U.destroy(); },
  };
}
