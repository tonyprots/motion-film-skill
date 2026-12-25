import { orbit, track, ease } from '../../core/math.js';
import { FixedStep } from '../../core/runner.js';
import { kerr, isco } from './kerr.js';
import { DiskSim } from './disk-sim.js';
import { bakeSky, skyWgsl } from './sky.js';

const shader = (U) => /* wgsl */`
#include <view>
#include <noise>
#include <color>
${U.wgsl}
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<uniform> p: Disk;
@group(0) @binding(2) var gas: texture_3d<f32>;
@group(0) @binding(3) var glow: texture_3d<f32>;
@group(0) @binding(4) var smp: sampler;
@group(0) @binding(5) var sky: texture_2d<f32>;
@group(0) @binding(6) var skySmp: sampler;
${DiskSim.wgsl}
fn kerrMaxStep(x: vec3f, r: f32) -> f32 {
  if (r > p.outer * 1.05) { return max((r - p.outer) * 0.6, 0.3); }
  let h = diskHalfHeight(r, p.opening); let d = abs(x.y) - h; if (d > 0.0) { return max(d * 0.7, h * 0.12); }
  return -max(h * p.stride, 0.012);
}
// Detail below the simulation grid for gas close to the camera: noise carried and wound by the same orbital shear.
fn microDetail(phi: f32, r: f32, z: f32, om: f32, gas: vec2f) -> f32 {
  let life = 44.0; var n = 0.0; let u = log(r);
  for (var k = 0; k < 2; k++) {
    let ph = p.time / life + f32(k) * 0.5; let gen = floor(ph); let f = ph - gen; let w = sin(3.14159265 * f); let a = phi - om * (f - 0.5) * life;
    let q = vec3f(cos(a) * (9.0 + 4.0 * z) + gen * 3.7 + gas.x * 2.2, u * 52.0 + z * 9.0 + gas.y * 3.0, sin(a) * (9.0 + 4.0 * z) + f32(k) * 61.0); let b = gnoise(q); n += w * (b + 0.5 * gnoise(q.zxy * 2.3 + b) + 0.25 * gnoise(q.yzx * 5.1 + b));
  }
  return n * 1.1;
}
fn kerrMedium(x: vec3f, r: f32, lambda: f32, ds: f32, delay: f32) -> vec4f {
  // the gas is seen where it was when the light left it: rotate back by the light-travel time
  let om = kerrOmega(max(r, p.isco * 0.8), p.spin); let phi = atan2(x.x, x.z) - om * (p.lead - delay); let c = diskCoord(phi, r, x.y, p.rIn, p.outer, p.opening);
  if (c.y < 0.0 || c.y > 1.0 || abs(c.z - 0.5) > 0.5) { return vec4f(0.0); }
  var s = textureSampleLevel(gas, smp, c, 0.0); if (s.x < 0.01) { return vec4f(0.0); }
  let near = smoothstep(12.0, 3.5, distance(x, view.eye) * view.tanHalfFov) * p.detail;
  if (near > 0.0) { let n = microDetail(phi, r, c.z, om, s.xy); s.x = max(s.x + near * (0.34 * n - 0.04) * min(s.x * 2.0, 1.0), 0.0); s.y *= max(1.0 + 0.32 * near * n, 0.0); }
  let light = textureSampleLevel(glow, smp, c, 0.0).x;
  let rho = s.x * s.x * sqrt(s.x); if (rho < 1e-4) { return vec4f(0.0); }
  let g = pow(kerrShift(max(r, p.isco * 1.02), p.spin, lambda), p.doppler);
  // Shakura–Sunyaev temperature with a softened inner boundary, modulated by turbulent heating
  let prof = pow(p.isco / r, 0.75) * pow(max(1.0 - 0.82 * sqrt(p.isco / max(r, p.isco)), 0.05), 0.25) * 1.5;
  let T = p.temperature * prof * (0.43 + 0.76 * s.y); let hot = T * g;
  // T^4 radiance, normalised to the chosen temperature so that slider changes colour and not exposure
  let own = blackbody(hot) * pow(hot / (0.68 * p.temperature), 4.0);
  // light of the inner disk scattered by the outer clouds, shadowed by the gas in between
  let lit = (0.1 + 0.9 * light) * blackbody(mix(1900.0, p.temperature * 0.75, light) * g) * p.scatter * pow(p.isco / r, 1.6) * pow(g, 3.0);
  let spark = blackbody(6800.0 * g) * s.z * (0.4 + 1.6 * s.x * s.y) * 2.2 * pow(g, 4.0);
  return vec4f((own + lit + spark) * p.brightness, rho * p.density * (0.7 + 0.09 * r) * ds / g);
}
${kerr}
${skyWgsl}
@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  var s = seedPixel(vec2u(in.pos.xy), view.seed); // extra sub-pixel offset shared by each 2x2 quad: decorrelates the hair-thin photon rings between pixels and keeps derivatives valid
  let quad = hash33(vec3i(vec2i(in.pos.xy) / 2, i32(view.seed))).xy - 0.5; let ray = cameraRay(view, in.uv + quad / view.resolution, rand2(&s));
  let t = kerrTrace(ray.o, ray.d, p.spin, 0.05 + 0.95 * fract(u2f(seedPixel(vec2u(in.pos.xy), view.frame)) + 0.618034 * f32(view.sub)), p.steps, 3000.0);
  let turn = mat2x2f(vec2f(cos(p.skyTurn), sin(p.skyTurn)), vec2f(-sin(p.skyTurn), cos(p.skyTurn))) * t.dir.xz; let d = vec3f(turn.x, t.dir.y, turn.y); let px = 2.0 * view.tanHalfFov / view.resolution.y;
  let b = bundle(d, dpdx(d), dpdy(d), px); let lod = clamp(log2(b.size * f32(textureDimensions(sky).x) / 6.2832), 0.0, 9.0);
  let far = textureSampleLevel(sky, skySmp, skyUV(d), lod);
  var bg = far.rgb * 1.8; let dens = 0.05 + 0.6 * far.a;
  bg += (starLayer(d, b, 42.0, 1, 0.16) * 0.6 + starLayer(d, b, 120.0, 2, dens * 0.7) * 0.09 + starLayer(d, b, 300.0, 3, dens) * 0.045);
  return vec4f(t.color + t.transmittance * bg * p.starlight, 1.0);
}`;

export default {
  id: '41-black-hole', number: 41, title: 'Black Hole Accretion Disk', category: 'Cosmic and astronomical',
  summary: 'A spinning Kerr black hole bends the light of a simulated accretion disk. Every pixel integrates a photon geodesic; every filament is gas wound up by orbital shear.',
  techniques: ['Kerr null geodesics (Hamiltonian, Kerr–Schild)', 'Sheared 3D gas transport simulation', 'Relativistic Doppler beaming and light delay', 'Ray-bundle star lensing'],
  params: {
    temperature: { label: 'Disk temperature (K)', value: 6600, min: 2500, max: 16000, step: 50 },
    brightness: { label: 'Brightness', value: 3.6, min: 0.1, max: 12 },
    density: { label: 'Optical density', value: 45, min: 0.5, max: 90 },
    spin: { label: 'Black hole spin', value: 0.7, min: 0, max: 0.98, restart: true, help: 'a/M. Flattens one side of the shadow and pulls the inner edge of the disk inwards.' },
    opening: { label: 'Disk thickness (H/r)', value: 0.06, min: 0.03, max: 0.25 },
    turbulence: { label: 'Turbulence', value: 0.038, min: 0, max: 0.2 },
    clumping: { label: 'Clumping', value: 1.0, min: 0, max: 2 },
    rate: { label: 'Time rate (GM/c³ per s)', value: 8, min: 0, max: 30 },
    doppler: { label: 'Doppler beaming', value: 0.6, min: 0, max: 1, help: '1 is physical; film versions soften it.' },
    scatter: { label: 'Scattered inner light', value: 0.35, min: 0, max: 4 },
    flare: { label: 'Hot-spot flare', value: 2, min: 0, max: 4, help: 'Reconnection flare on the inner disk; shears into an arc as it orbits.' },
    starlight: { label: 'Sky brightness', value: 1, min: 0, max: 4 },
  },
  quality: { preview: { steps: 220, stride: 0.34, phi: 1024, radial: 256, layers: 16, sky: 2048 }, high: { steps: 380, stride: 0.22, phi: 2048, radial: 512, layers: 24, sky: 4096, subframes: 4 }, cinematic: { steps: 560, stride: 0.17, phi: 2048, radial: 1024, layers: 32, sky: 4096, subframes: 20 } },
  post: { exposure: 0.0, bloom: 0.035, bloomRadius: 0.55, streak: 0.0, halation: 0.012, vignette: 0.3, contrast: 1.25, saturation: 1.1 },
  film: ['hero', 'limb', 'descent'],
  shots: {
    hero: { duration: 5, flare: { at: 0.4, r: 5.4, phi: 170 }, camera: (t, { u }) => ({ eye: orbit([0, 0, 0], 54 - 17 * ease.inOutCubic(u), -14 + 12 * u, 7 + 6 * ease.inOut(u)), target: [5 - 1.5 * u, 1, 0], fov: 33, roll: -10 + 5 * u }) },
    limb: { duration: 4, skyTurn: 60, camera: (t, { u }) => ({ eye: orbit([0, 0, 0], 27 - 2 * u, 40 + 16 * u, 3 + 7 * ease.inOut(u)), target: orbit([0, 0.9 - 1.1 * ease.inOut(u), 0], 4.6 + 0.4 * u, 40 + 16 * u - 90, 0), fov: 19, roll: 12 - 14 * ease.inOut(u) }), post: { exposure: -0.6 } },
    descent: { duration: 5, skyTurn: 100, camera: (t, { u }) => ({ eye: orbit([0, 0, 0], track([[0, 46], [0.55, 28], [1, 12.5]])(u), 80 + 60 * u, track([[0, 70], [0.6, 48], [1, 40]])(u)), target: [2.5 * (1 - u), 0, 2 * (1 - u)], fov: 42, roll: 25 * u }), post: (t) => ({ exposure: 0.1 - 0.9 * ease.inOut(t / 5) }) },
  },
  async create({ gpu, params, q, view, shot }) {
    const OUTER = 28, h = 0.5, rin = isco(params.spin), rIn = 1 + Math.sqrt(1 - params.spin ** 2) + 0.05;
    const U = gpu.uniforms('Disk', { temperature: 'f32', brightness: 'f32', density: 'f32', spin: 'f32', opening: 'f32', doppler: 'f32', scatter: 'f32', starlight: 'f32', skyTurn: 'f32', detail: 'f32', isco: 'f32', rIn: 'f32', outer: 'f32', lead: 'f32', time: 'f32', stride: 'f32', steps: 'i32' });
    const sim = new DiskSim(gpu, { phi: q.phi, radial: q.radial, layers: q.layers, rIn, rOut: OUTER }), sky = bakeSky(gpu, { width: q.sky });
    const draw = gpu.screen({ label: 'black-hole', code: shader(U) }), clock = new FixedStep(h, 12); let age = 0, spot = 0;
    const gas = () => ({ spin: params.spin, isco: rin, turbulence: params.turbulence, clumping: params.clumping, opening: params.opening });
    await sim.warmup(gas(), q.warmup || 1600);
    return {
      update({ dt }) { const F = shot.flare; for (let n = clock.steps(dt * params.rate); n--;) { const on = F && age >= F.at && age < F.at + 0.5 ? 1 : 0; if (on) spot += h / (F.r ** 1.5 + params.spin); sim.step(h, { ...gas(), flare: on * params.flare, flareR: F?.r || 6, flarePhi: (F?.phi || 0) * Math.PI / 180 + spot }); } age += dt; },
      render({ target }) {
        sim.relight(); U.set({ ...params, skyTurn: (shot.skyTurn || 0) * Math.PI / 180, detail: q.detail ?? 0.55, isco: rin, rIn, outer: OUTER, lead: clock.acc, time: sim.time + clock.acc, stride: q.stride, steps: q.steps });
        draw.full({ view, p: U, gas: sim.gas, glow: sim.light, smp: sim.smp, sky, skySmp: gpu.samplers.env }, target);
      },
      dispose() { sim.destroy(); sky.destroy(); U.destroy(); },
    };
  },
};
