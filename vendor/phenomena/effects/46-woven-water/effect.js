import { orbit, ease } from '../../core/math.js';
import { Model, Solver } from '../../lib/xpbd/index.js';
import { LiquidThreads } from './liquid-threads.js';
import { ShedDrops } from './shed-drops.js';
import { CurveTracer, tracerWGSL } from './curve-tracer.js';

const norm = (a) => { const l = Math.hypot(...a); return a.map((x) => x / l); };

/** The studio and the optical path through the water. */
const cameraWGSL = (S, T) => /* wgsl */`#include <view>
${S.wgsl}
@group(0) @binding(1) var<uniform> S: Studio;
${tracerWGSL(T, 1)}
const IOR = 1.333;
fn panel(d: vec3f, c: vec3f, half: vec2f, soft: f32) -> f32 { let z = normalize(c); let x = normalize(cross(vec3f(0.0, 1.0, 0.0), z)); let y = cross(z, x); let w = dot(d, z); if (w < 0.02) { return 0.0; } let q = abs(vec2f(dot(d, x), dot(d, y)) / w) - half; return (1.0 - smoothstep(-soft, soft, q.x)) * (1.0 - smoothstep(-soft, soft, q.y)); }
fn studio(d: vec3f, blur: f32) -> vec3f { // blur 0..1 stands for the footprint a ray has gathered after several curved interfaces
  // a dark teal room, daylight glowing through one wall, a mullioned window and two strip lights
  let deep = vec3f(0.0008, 0.0045, 0.0052); let sea = vec3f(0.005, 0.030, 0.029); let pale = vec3f(0.74, 0.93, 0.90);
  let g = max(dot(d, S.glowDir), 0.0); var c = mix(deep, sea, smoothstep(-0.6, 0.9, d.y + 0.4 * dot(d, S.glowDir))); c += mix(vec3f(0.16, 0.62, 0.56), pale, pow(g, S.glowPower)) * S.glow * (0.8 * pow(g, S.glowPower) + 0.10 * pow(g, S.glowPower * 0.25));
  let z = normalize(S.windowDir); let x = normalize(cross(vec3f(0.0, 1.0, 0.0), z)); let y = cross(z, x); let w = max(dot(d, z), 0.02); let b = abs(fract(vec2f(dot(d, x) / w / S.windowSize.x, dot(d, y) / w / S.windowSize.y) * vec2f(1.0, 1.5)) - 0.5);
  c += vec3f(1.0, 0.985, 0.95) * S.window * panel(d, S.windowDir, S.windowSize, 0.04 + 0.5 * blur) * mix(smoothstep(0.03, 0.06, min(b.x, b.y)), 0.55, blur); c += vec3f(0.86, 0.96, 1.0) * S.rim * panel(d, S.rimDir, S.rimSize, 0.03 + 0.4 * blur) * (1.0 - 0.5 * blur); c += vec3f(0.9, 1.0, 0.98) * S.top * smoothstep(0.80, 0.97, d.y);
  return c;
}
fn fresnel(c: f32, eta: f32) -> f32 { let k = eta * eta * (1.0 - c * c); if (k >= 1.0) { return 1.0; } let ct = sqrt(1.0 - k); let a = (eta * c - ct) / (eta * c + ct); let b = (c - eta * ct) / (c + eta * ct); return 0.5 * (a * a + b * b); }
@group(0) @binding(0) var<uniform> view: View;
@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  var sum = vec3f(0.0); let N = i32(S.spp);
  for (var k = 0; k < N; k++) { let e = fract(0.5 + f32(view.seed * u32(N) + u32(k)) * vec2f(0.7548776662, 0.5698402910)); let px = select(vec2f(0.0), (e.yx - 0.5) / view.resolution, N > 1); let ray = cameraRay(view, in.uv + px, e);
    var o = ray.o; var d = ray.d; var thr = vec3f(1.0); var L = vec3f(0.0); var side = 1.0; var done = false;
    for (var i = 0; i < i32(S.bounces); i++) { let h = waterHit(o, d, 20.0, side);
      if (side < 0.0) { thr *= exp(-S.absorb.rgb * h.t); }
      if (!h.hit) { L += thr * studio(d, smoothstep(1.5, 6.0, f32(i))); done = true; break; }
      let nn = h.n * side; let c = clamp(-dot(d, nn), 0.0, 1.0); let eta = select(IOR, 1.0 / IOR, side > 0.0); let F = fresnel(c, eta); let x = o + d * h.t;
      if (side > 0.0) { L += thr * F * studio(reflect(d, nn), 0.0); }
      if (F >= 1.0) { d = reflect(d, nn); o = x + nn * W.r0 * 0.02; } else { thr *= 1.0 - F; d = normalize(refract(d, nn, eta)); o = x - nn * W.r0 * 0.02; side = -side; } }
    if (!done) { L += thr * studio(d, 1.0) * 0.7; }
    sum += min(L, vec3f(12.0)); }
  return vec4f(sum / f32(N), 1.0);
}`;

const SCENES = {
  macro: { spacing: 0.012, warp: 44, weft: 44, cloth: 89, tension: 1, axis: [0.15, 0.97, 0.18], drops: 256, min: [-0.32, -0.14, -0.32], max: [0.32, 0.12, 0.32],
    place: (W, H) => (u, v) => [(u - 0.5) * W * 0.985, 0.012 * Math.sin(u * 7 + 1) * Math.sin(v * 5), (v - 0.5) * H * 0.985], pins: (n) => (i, j) => i === 0 || j === 0 || i === n - 1 || j === n - 1 },
  veil: { spacing: 0.055, warp: 32, weft: 19, cloth: 161, tension: 40, axis: [0.1, 0.12, 0.98], drops: 2000, min: [-1.1, -0.7, -0.7], max: [1.1, 1.4, 0.9], // hung from three points, so it falls in swags
    place: (W, H) => (u, v) => { const s = Math.abs(Math.sin(u * 2 * Math.PI)); return [(u - 0.5) * W * 0.8, 1.15 - v * H - 0.24 * s * (1 - 0.3 * v), 0.09 * Math.sin(u * 13) * (0.3 + 0.7 * v) - 0.06 * s]; }, pins: (n) => (i, j) => j < 2 && [0, 0.5, 1].some((c) => Math.abs(i / (n - 1) - c) < 0.012) },
  hang: { spacing: 0.045, warp: 40, weft: 26, cloth: 161, tension: 70, axis: [0.1, 0.12, 0.98], drops: 3000, min: [-1.1, -0.6, -0.6], max: [1.1, 1.3, 1.0],
    place: (W, H) => (u, v) => [(u - 0.5) * W * 0.93, 1.12 - v * H, 0.05 * Math.sin(u * 16) * (0.4 + 0.6 * v)], pins: () => (i, j) => j === 0 },
};
const ramp = (t, a, b, x, y) => x + (y - x) * Math.min(1, Math.max(0, (t - a) / (b - a)));

export default {
  id: '46-woven-water', number: 46, title: 'Woven Water', category: 'Surreal and original',
  summary: 'Threads of flowing water interlace over and under into a living cloth that hangs, ripples in the wind, tears into drops and weaves itself again.',
  techniques: ['XPBD cloth', 'Slender-jet capillary hydrodynamics on every thread', 'Ray-traced B-spline liquid curves with multi-bounce refraction'],
  params: {
    radius: { label: 'Thread radius / spacing', value: 0.225, min: 0.15, max: 0.34, restart: true },
    weave: { label: 'Weave height / spacing', value: 0.3, min: 0.1, max: 0.5, restart: true },
    bead: { label: 'Beading', value: 0.6, min: 0, max: 1, restart: true },
    flow: { label: 'Flow (thread spacings / s)', value: 9, min: 0, max: 30 },
    uneven: { label: 'Thickness variation', value: 0.8, min: 0, max: 1.2 },
    relief: { label: 'Surface waves', value: 0.16, min: 0, max: 0.35, restart: true },
    shed: { label: 'Shed droplets', value: 1, min: 0, max: 3 },
    hold: { label: 'Spell strength', value: 1.1, min: 0.3, max: 4 },
    depth: { label: 'Sea-green depth', value: 0.22, min: 0, max: 4 },
    glow: { label: 'Backdrop daylight', value: 1, min: 0, max: 3 },
    wind: { label: 'Wind', value: 1, min: 0, max: 3 },
  },
  quality: { preview: { spp: 1, bounces: 6, substep: 1 / 2400, scale: 0.75 }, high: { spp: 1, bounces: 8, substep: 1 / 4000, subframes: 6 }, cinematic: { spp: 1, bounces: 5, substep: 1 / 4000, subframes: 14 } },
  post: { exposure: 0, bloom: 0.04, vignette: 0.45, contrast: 1.22, saturation: 1.08 },
  film: ['weave', 'veil', 'unweave'],
  shots: {
    weave: { scene: 'macro', duration: 3.5, start: 0.6, timeScale: 0.35, camera: (t, { u }) => ({ eye: [-0.045 + 0.05 * u, 0.094 - 0.008 * u, 0.056 - 0.014 * u], target: [-0.012 + 0.036 * u, 0.0, 0.002], fov: 32, aperture: 0.001, near: 0.005 }), shed: { rate: 60, radius: 0.0016 },
      light: { glowDir: norm([0.42, -1, -0.62]), glowPower: 60, glow: 0.95, windowDir: norm([-0.8, 0.5, 0.2]), window: 9, rim: 7 } },
    veil: { scene: 'veil', duration: 4, start: 1.5, timeScale: 0.3, camera: (t, { u }) => ({ eye: orbit([0.12, 0.40, 0], 1.95 - 0.2 * ease.inOut(u), 20 - 26 * u, -9 + 4 * u), target: [0.12 - 0.08 * u, 0.40, 0], fov: 30, aperture: 0.004 }), shed: { rate: 1600, radius: 0.008 }, wind: [0.4, 0, 1.3],
      light: { glowDir: norm([-0.36, 0.10, -1]), glow: 0.7, glowPower: 48, windowDir: norm([-1, 0.45, 0.25]), window: 9, rim: 8 } },
    unweave: { scene: 'hang', duration: 6.5, start: 0.8, timeScale: 0.25, camera: (t, { u }) => ({ eye: orbit([0, 0.5, 0], 2.15 - 0.3 * ease.inOut(u), -34 + 26 * u, -2 + 3 * u), target: [0.02, 0.53, 0], fov: 30, aperture: 0.004, focus: 2.05 - 0.3 * ease.inOut(u) }), shed: { rate: 700, radius: 0.008 }, wind: [0.3, 0, 0.9],
      light: { glowDir: norm([0.24, 0.03, -1]), glow: 0.72, glowPower: 48, window: 9, rim: 8 },
      spell: (t) => ({ origin: [0.72, 0.5], calm: 1 - 0.7 * ramp(t, 1.0, 1.4, 0, 1) * ramp(t, 1.85, 2.15, 1, 0), tear: ramp(t, 1.0, 1.46, -0.1, 1.45), knit: ramp(t, 1.70, 2.0, -0.1, 1.45), pop: 1.2, drift: 0.8, gravity: [0, -0.8, 0.2], recall: 24 }) },
  },
  async create({ gpu, params, q, view, shot }) {
    const C = SCENES[shot.scene], W = C.warp * C.spacing, H = C.weft * C.spacing, nu = C.cloth, nv = Math.round((C.cloth - 1) * H / W) + 1;
    const model = new Model(), sheet = model.cloth({ nu, nv, width: W, height: H, density: 0.35, bendStiffness: 6e-6, shearStiffness: 6, thickness: C.spacing * 0.62, selfThickness: 0, friction: 0.3, damping: 0.25, drag: 1.0, smooth: 0.4, place: C.place(W, H), pins: C.pins?.(nu) });
    const solver = new Solver(gpu, model, { substep: q.substep, wind: [0, 0, 0], hooks: { wind: 'let q = p * 2.1 + vec3f(0.0, time * 0.7, -time * 1.3); return S.wind * (0.35 + 1.3 * gnoise(q) + 0.5 * gnoise(q * 2.7 + 11.0)) + 0.25 * length(S.wind) * gnoised(q * 1.3).yzw;' } });
    const threads = new LiquidThreads(gpu, { warp: C.warp, weft: C.weft, spacing: C.spacing, radius: params.radius, amplitude: params.weave, grid: [nu, nv], perCell: q.perCell || 7, extra: C.drops });
    const shed = new ShedDrops(gpu, { nodes: threads.nodes, hosts: threads.count, first: threads.count, count: C.drops, chain: C.weft * (q.perCell || 7) });
    const tracer = new CurveTracer(gpu, { nodes: threads.nodes, count: threads.count + C.drops, drops: threads.count, capacity: threads.count * 60, perCell: q.perCell || 7, axis: C.axis, relief: params.relief, r0: threads.r0, cell: C.spacing * (q.cell || 0.5), min: C.min, max: C.max, blend: threads.r0 * 0.8, eps: q.eps });
    const S = gpu.uniforms('Studio', { glowDir: 'vec3f', glow: 'f32', windowDir: 'vec3f', window: 'f32', rimDir: 'vec3f', rim: 'f32', windowSize: 'vec2f', rimSize: 'vec2f', absorb: 'vec4f', glowPower: 'f32', top: 'f32', spp: 'f32', bounces: 'f32' }, { spp: q.spp, bounces: q.bounces });
    const draw = gpu.screen({ label: 'woven-water', code: cameraWGSL(S, tracer.U) });
    let time = 0, spell = {};
    const step = (dt) => {
      const w = (shot.wind || [0, 0, 0]).map((x) => x * params.wind); solver.set({ wind: w }); if (dt > 0) solver.advance(dt); time += dt; spell = shot.spell?.(time) || {};
      threads.update(dt, { position: solver.position, normal: solver.normal, first: sheet.first, flow: params.flow * C.spacing, uneven: params.uneven, tension: C.tension, hold: params.hold, bead: params.bead, ...spell }, time);
      if (dt > 0) shed.update(dt, { ...shot.shed, rate: Math.max(shot.shed.rate * params.shed, 1e-3), on: params.shed > 0, grow: 0.10 }, time);
    };
    step(1e-5);
    return {
      update({ dt }) { step(dt); },
      render({ target }) {
        const calm = spell.calm ?? 1; tracer.U.set({ phase: time * params.flow * 7 * 0.55, relief: params.relief * calm, capillary: 0.016 * calm }); tracer.build(); const L = { glowDir: norm([0.15, 0.12, -1]), glowPower: 5, windowDir: norm([-0.9, 0.55, -0.35]), window: 5, windowSize: [0.35, 0.6], rimDir: norm([1, 0.3, -0.4]), rim: 3.5, rimSize: [0.12, 0.9], top: 0.35, ...shot.light }; L.glow = shot.light.glow * params.glow;
        S.set({ ...L, absorb: [38, 8, 11, 0].map((x) => x * params.depth * (0.0165 / C.spacing)) });
        draw.full({ view, S, ...tracer.binds }, target);
      },
      dispose() { solver.dispose(); threads.destroy(); shed.destroy(); tracer.destroy(); S.destroy(); },
    };
  },
};
