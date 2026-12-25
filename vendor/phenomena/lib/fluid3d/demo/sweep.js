/** A steel ball ploughs through a low bank of cold fog: moving obstacle, resource hook, point light, depth-buffer compositing. Units: metres. */
import { GasSolver, VolumeRenderer } from '../index.js';

const R = 0.24, Y = 0.25;
const pos = (t) => { const u = Math.min(Math.max(t / 1.7, 0), 1), s = u * u * (3 - 2 * u); return { x: -1.55 + 3.1 * s, v: t > 0 && t < 1.7 ? 3.1 * 6 * u * (1 - u) / 1.7 : 0 }; };
export const SIZES = { preview: [128, 48, 80], high: [256, 96, 160], cinematic: [352, 128, 224] };
export function create({ gpu, params, q, quality, view }) {
  const size = q.grid || SIZES[quality] || SIZES.high, voxel = 4 / size[0];
  // the initial fog bank comes from a caller-owned 3D texture, bound through hooks.resources
  const bank = gpu.texture({ label: 'bank', size: [64, 24, 40], format: 'rgba16float', dim: '3d' });
  gpu.kernel({ label: 'bank', code: `#include <noise>
    @group(0) @binding(0) var o: texture_storage_3d<rgba16float, write>; @compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) g: vec3u) { let u = (vec3f(g) + 0.5) / vec3f(64.0, 24.0, 40.0); let p = (u - vec3f(0.5, 0.0, 0.5)) * vec3f(4.0, 1.5, 2.5); let n = fbm(p * 2.6 + 3.0, 4);
      let e = smoothstep(1.0, 0.55, length(p.xz * vec2f(0.56, 0.85))); textureStore(o, g, vec4f(e * smoothstep(0.4 + 0.3 * n, 0.08 + 0.2 * n, p.y) * (0.75 + 0.6 * n), 0.0, 0.0, 0.0)); }` }).over({ o: bank }, 64, 24, 40);
  const sim = new GasSolver(gpu, { size, voxel, min: [-2, 0, -size[2] * voxel / 2], open: { '-y': false }, dynamicObstacle: true, detail: true, detailPeriod: 2, label: 'sweep',
    params: { weight: 0.01, vorticity: 3, cooling: 0, cycles: 3 },
    hooks: { uniforms: { ball: 'vec4f', vel: 'vec4f' }, resources: '@group(1) @binding(0) var bank: texture_3d<f32>;', binds: { bank },
      obstacle: 'fn gasObstacle(p: vec3f) -> Solid { return Solid(length(p - user.ball.xyz) - user.ball.w, user.vel.xyz); }',
      emitter: 'fn gasEmit(p: vec3f, g: ptr<function, Gas>, dt: f32) { if (sim.step == 0u) { (*g).density = textureSampleLevel(bank, smp, (p - sim.origin) / (vec3f(sim.n) * sim.h), 0.0).x; } }' } });
  const step = sim.step.bind(sim); sim.step = (dt) => { const b = pos(sim.time + dt); sim.user.set({ ball: [b.x, Y, 0, R], vel: [b.v, 0, 0, 0] }); return step(dt); };
  const lamp = [-0.9, 0.55, -1.25], moon = [0.85, 0.5, -0.45];
  const vol = new VolumeRenderer(gpu, { size: sim.size, label: 'sweepVol', params: { extinction: 3.6, albedo: [0.97, 0.97, 0.97], g1: 0.6, g2: -0.15, lobe: 0.3, bounces: 3, shadowDetail: 1, edgeFade: 10, skyTop: [0.02, 0.03, 0.05], skyHorizon: [0.012, 0.016, 0.025], skyBottom: [0.004, 0.004, 0.005], cubic: q.cubic ?? true, stepScale: q.stepScale ?? 0.8, detailErode: 0.45, detailWarp: 0.02, detailScale: 0.09, detailContrast: 0.4 } })
    .setLights([{ dir: moon, color: [1.6, 2.5, 4.2] }, { pos: lamp, color: [9, 4.6, 1.8], radius: 0.12 }]);
  const SU = gpu.uniforms('SU', { ball: 'vec4f', moon: 'vec3f', lamp: 'vec3f' }); let depth = null;
  const scene = gpu.raster({ label: 'sweep.scene', targets: ['rgba16float'], depth: { compare: 'always' }, code: /* wgsl */`
    #include <view>
    #include <pbr>
    ${vol.wgsl({ group: 1 })}
    ${SU.wgsl}
    @group(0) @binding(0) var<uniform> view: View; @group(0) @binding(1) var<uniform> su: SU;
    struct V { @builtin(position) pos: vec4f, @location(0) uv: vec2f } struct Out { @location(0) c: vec4f, @builtin(frag_depth) z: f32 }
    @vertex fn vs(@builtin(vertex_index) i: u32) -> V { let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u)); return V(vec4f(p * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0), p); }
    fn env(d: vec3f) -> vec3f { return mix(vec3f(0.004, 0.005, 0.008), vec3f(0.02, 0.03, 0.05), smoothstep(-0.1, 0.9, d.y)) + vec3f(1.6, 2.5, 4.2) * 1.6 * smoothstep(0.94, 0.97, dot(d, su.moon)); }
    fn lit(p: vec3f, n: vec3f, v: vec3f, alb: vec3f, m: f32, r: f32) -> vec3f { let l = su.lamp - p; let d2 = dot(l, l); return vec3f(1.6, 2.5, 4.2) * volumeShadow(p + n * 0.01, 0u) * 0.6 * brdf(n, v, su.moon, alb, m, r) + vec3f(9.0, 4.6, 1.8) / d2 * volumeShadow(p + n * 0.01, 1u) * brdf(n, v, normalize(l), alb, m, r) + alb * (1.0 - m) * volumeAmbient(p + n * 0.05); }
    @fragment fn fs(in: V) -> Out { var s = seedPixel(vec2u(in.pos.xy), view.seed); let r = cameraRay(view, in.uv, rand2(&s)); var c = env(r.d) * 0.4; var t = 1e6;
      if (r.d.y < 0.0) { t = -r.o.y / r.d.y; let p = r.o + r.d * t; let sh = length(p.xz - su.ball.xz); c = lit(p, vec3f(0.0, 1.0, 0.0), -r.d, vec3f(0.022) * (1.0 + 0.5 * fbm(p * 4.0, 4)), 0.0, 0.62 + 0.1 * fbm(p * 2.0, 3)) * smoothstep(0.0, 0.3, sh); }
      let oc = r.o - su.ball.xyz; let b = dot(oc, r.d); let D = b * b - dot(oc, oc) + su.ball.w * su.ball.w; if (D > 0.0) { t = -b - sqrt(D); let p = r.o + r.d * t; let n = normalize(p - su.ball.xyz); let ru = 0.2 + 0.1 * fbm(p * 9.0 - su.ball.xyz * 9.0, 4); c = lit(p, n, -r.d, vec3f(0.55, 0.54, 0.52), 1.0, ru); let rd = normalize(reflect(r.d, n) + (rand3(&s) - 0.5) * 0.12); let h = volumeMarch(p + n * 0.02, rd, 0.0, 1e9, rand(&s)); c += vec3f(0.55, 0.54, 0.52) * (h.radiance + h.transmittance * env(rd)); }
      var o: Out; o.c = vec4f(c, 1.0); let q = view.viewProj * vec4f(r.o + r.d * min(t, 400.0), 1.0); o.z = select(clamp(q.z / q.w, 0.0, 1.0), 1.0, t > 400.0); return o; }` });
  return { sim, vol, h: 1 / 60, scene(target, dist, time) { depth ||= gpu.texture({ label: 'sweep.depth', size: [target.width, target.height], format: 'depth32float' }); vol.params.extinction = params.smoke * 3.6; const n = Math.hypot(...moon); SU.set({ ball: [pos(time).x, Y, 0, R], moon: moon.map((x) => x / n), lamp }); const p = gpu.pass(target, { depth }); scene.draw(p, { view, su: SU, ...vol.binds }, 3); p.end(); return { depth }; }, dispose() { sim.destroy(); vol.destroy(); SU.destroy(); bank.destroy(); depth?.destroy(); } };
}
