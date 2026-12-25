import { ease, orbit } from '../../core/math.js';
import { FixedStep } from '../../core/runner.js';
import { CapillaryFlow } from './capillary.js';
import { Cabin, cabinLookup } from './cabin.js';
import { waterTracer } from './water.js';

const shader = (U) => /* wgsl */`
#include <view>
#include <hash>
${U.wgsl}
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<uniform> p: Shade;
@group(0) @binding(2) var vol: texture_3d<f32>;
@group(0) @binding(3) var smp: sampler;
@group(0) @binding(4) var env: texture_2d<f32>;
@group(0) @binding(5) var soft: texture_2d<f32>;
@group(0) @binding(6) var wrap: sampler;
${cabinLookup}
fn surroundings(o: vec3f, d: vec3f, blur: f32) -> vec3f { return textureSampleLevel(env, wrap, envUV(cabinDir(o, d)), blur + p.lod).rgb; }
${waterTracer()}
@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  var s = seedPixel(vec2u(in.pos.xy), view.seed); let r = cameraRay(view, in.uv, rand2(&s));
  let W = Water(p.n, p.dx, p.ior, 0.003);
  let h = traceWater(vol, smp, W, r.o, r.d);
  if (h.hit) { // dispersion: red and blue follow their own paths
    var L = h.color; let k = smoothstep(2.6, 1.0, h.blur); // unresolvable paths would only give coloured noise
    if (p.dispersion * k > 0.0) { L.r = mix(L.r, traceWater(vol, smp, Water(p.n, p.dx, p.ior - p.dispersion, 0.003), r.o, r.d).color.r, k); L.b = mix(L.b, traceWater(vol, smp, Water(p.n, p.dx, p.ior + p.dispersion, 0.003), r.o, r.d).color.b, k); }
    return vec4f(L, 1.0);
  }
  let c = cameraRay(view, in.uv, vec2f(0.5)); return vec4f(envSmooth(soft, wrap, cabinDir(c.o, c.d)), 1.0);
}`;

const mm = (...v) => v.map((x) => x / 1000);
/** Initial water, in millimetres and m/s. `impact` scales the approach speed. */
const SETUPS = {
  dry: { size: [16, 16, 16], dx: 1, c: 1.6, blobs: () => [{ center: mm(0, 0, 0), radius: 0.00001 }] },
  hero: { size: [160, 100, 100], dx: 0.55, c: 1.6, blobs: (k) => [
    { center: mm(17, -4, 0), radius: 0.035, l2: 0.03, l3: 0.02, axis: [0.4, 1, 0.3] },
    { center: mm(-55, 10, 6.4), radius: 0.0115, velocity: [0.2 * k, -0.03 * k, -0.015 * k], l2: -0.06, axis: [1, 0.6, 0] },
    { center: mm(26, 6, 6), radius: -0.0035 }, { center: mm(8, -14, -5), radius: -0.002 }] },
  macro: { size: [48, 52, 48], dx: 0.2, c: 2.6, blobs: (k) => [
    { center: mm(0, -7, 0), radius: 0.0165, l2: -0.02, axis: [0.3, 1, 0.2] }, { center: mm(-8.9, 15.3, 17.8), radius: 0.0032, velocity: [0.15 * k, -0.375 * k, -0.3 * k], l2: 0.05 }, { center: mm(5, -9, 3), radius: -0.0012 }] },
  neck: { size: [190, 86, 56], dx: 0.42, c: 1.7, blobs: (k) => [
    { center: mm(-20, 9.3, 0), radius: 0.014, velocity: [0.26 * k, 0, 0] }, { center: mm(20, -9.3, 0), radius: 0.014, velocity: [-0.26 * k, 0, 0] }, { center: mm(-20, 11, 2), radius: -0.0025 }] },
};

const GOLDEN = { gold: 1, down: [0.1, -0.66, -0.74], glint: [0.13, 0.17, -1] };
/** Slow motion that eases from scale `a` to `b` between shot times t0 and t1: the impact is the slowest part. */
const ramp = (a, b, t0, t1) => (t) => a + (b - a) * ease.inOut((t - t0) / (t1 - t0));

export default {
  id: '03-zero-g-water', number: 3, title: 'Zero-Gravity Water', category: 'Fluid dynamics',
  summary: 'Weightless water in an orbital module: drops collide, merge and ring under real surface tension, each one a lens holding an upside-down window.',
  techniques: ['Diffuse-interface two-phase flow', 'Capillary forces from a chemical potential', 'Sparse brick GPU solver', 'Deterministic refraction tree', 'Path-traced environment'],
  params: {
    sigma: { label: 'Surface tension (N/m)', value: 0.072, min: 0.01, max: 0.15, step: 0.001 },
    viscosity: { label: 'Viscosity (mm²/s)', value: 1, min: 0.5, max: 60 },
    impact: { label: 'Approach speed', value: 1, min: 0.4, max: 1.8, restart: true },
    speed: { label: 'Time scale', value: 1, min: 0, max: 3 },
    ior: { label: 'Refractive index', value: 1.333, min: 1.05, max: 1.8 },
    dispersion: { label: 'Dispersion (index step)', value: 0.003, min: 0, max: 0.03, step: 0.001, help: 'Water measures 0.003 from red to green and again to blue.' },
    window: { label: 'Window light', value: 1, min: 0, max: 3, restart: true },
    lamps: { label: 'Practical lamps', value: 1, min: 0, max: 3, restart: true },
    aperture: { label: 'Lens blur', value: 1, min: 0.2, max: 2, restart: true },
  },
  quality: { preview: { grid: 0.6, map: 1024, spp: 16 }, high: { grid: 0.8, map: 2048, spp: 32, subframes: 4 }, cinematic: { grid: 1.2, map: 4096, spp: 96, subframes: 24 } },
  post: { tonemap: 'aces', exposure: 0.7, temperature: 0, bloom: 0.03, bloomRadius: 0.5, vignette: 0.3, contrast: 1.38, saturation: 1.08, ca: 0.0008, grain: 0.014 },
  film: ['hero', 'macro', 'neck'],
  shots: {
    hero: { duration: 5.4, timeScale: ramp(0.12, 0.28, 1, 1.8), blur: 0.055, camera: (t, { u }) => ({ eye: orbit([0, 0, 0], 0.255 - 0.03 * u, -7 + 9 * u, -3), target: [0.012, 0, 0], fov: 26, focus: 0.22 - 0.03 * u, aperture: 0.002 }) },
    macro: { duration: 4.4, timeScale: ramp(0.02, 0.05, 1, 1.7), blur: 0.05, camera: (t, { u }) => ({ eye: orbit([0, 0, 0], 0.108 - 0.014 * u, -14 + 12 * u, 9 - 2 * u), target: [-0.0015, 0.001, 0], fov: 18, focus: 0.092 - 0.014 * u, aperture: 0.0008 }) },
    neck: { duration: 4, start: 0.033, timeScale: 0.14, blur: 0.045, post: { exposure: 0.45 }, cabin: GOLDEN, camera: (t, { u }) => ({ eye: orbit([0, 0, 0], 0.29 + 0.1 * ease.inOut(u), 4 - 6 * u, 0), target: [0, 0, 0], fov: 17, focus: 0.29 + 0.1 * ease.inOut(u), aperture: 0.003 }) },
    cabin: { duration: 1, setup: 'dry', blur: 0.0002, camera: () => ({ eye: [0, 0, 0.02], target: [0, 0, -1], fov: 80 }) },
    cabinGold: { duration: 1, setup: 'dry', blur: 0.0002, cabin: GOLDEN, camera: () => ({ eye: [0, 0, 0.02], target: [0, 0, -1], fov: 80 }) },
    cabinBack: { duration: 1, setup: 'dry', blur: 0.0002, camera: () => ({ eye: [0, 0, 0.02], target: [0.4, 0, 1], fov: 80 }) },
  },
  async create({ gpu, params, q, view, shot, shotName }) {
    const S = SETUPS[shot.setup || shotName], dx = S.dx / 1000 / q.grid;
    const flow = new CapillaryFlow(gpu, { n: S.size.map((s) => s / 1000 / dx), dx, c: S.c, sigma: params.sigma, blobs: S.blobs(params.impact) });
    const cabin = await new Cabin(gpu, { size: q.map, window: params.window, lamps: params.lamps, ...shot.cabin }).bake(q.spp), soft = cabin.soft(shot.blur * params.aperture, 2048);
    const U = gpu.uniforms('Shade', { n: 'vec3f', dx: 'f32', ior: 'f32', lod: 'f32', dispersion: 'f32' }, { n: flow.n, dx, lod: Math.log2(q.map / 2048) });
    const draw = gpu.screen({ label: 'zero-g-water', code: shader(U) }), clock = new FixedStep(flow.dt, 4000);
    return {
      async update({ dt }) { flow.set({ sigma: params.sigma, nu: params.viscosity * 1e-6 }); let k = 0; for (let n = clock.steps(dt * params.speed); n--;) { flow.step(); if (++k % 60 === 0) await gpu.sync(); } },
      render({ target }) { flow.updateVolume(); U.set({ ior: params.ior, dispersion: params.dispersion }); draw.full({ view, p: U, vol: flow.volume, smp: gpu.samplers.linear, env: cabin.sharp, soft, wrap: gpu.samplers.env }, target); },
      dispose() { flow.destroy(); cabin.destroy(); soft.destroy(); U.destroy(); },
    };
  },
};
