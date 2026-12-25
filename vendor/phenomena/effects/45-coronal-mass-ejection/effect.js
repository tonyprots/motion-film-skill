import { track, ease, sstep } from '../../core/math.js';
import { makeMagnetogram, onSphere, FieldLines } from './solar-field.js';
import { FluxRope } from './flux-rope.js';
import { FieldBeads } from './field-beads.js';
import { SheathGas } from './sheath-gas.js';
import { DrapedFront, seedFront } from './draped-front.js';
import { SunSurface } from './sun-surface.js';
import { CoronaRenderer } from './corona-renderer.js';

/** Strand seeds: bundles rooted in the strong flux, each a cluster of fine strands. props = amplitude, scale height, width, kind. */
function seedLines(rng, charges, main, n) {
  const seeds = [], props = [], S = 34, total = charges.length / 4, wMain = 0.62;
  while (seeds.length < n * 4) {
    const inMain = rng() < wMain; let i; do { i = inMain ? rng.int(main) : main + rng.int(total - main); } while (rng() > Math.min(1, Math.abs(charges[i * 4 + 3]) * 2.2 + 0.15));
    const q = [charges[i * 4], charges[i * 4 + 1], charges[i * 4 + 2]], l = Math.hypot(...q), nrm = q.map((c) => c / l), d = (1 - l) * 1.25, cx = rng.gauss() * d, cz = rng.gauss() * d, w = 0.0012 + 0.0035 * rng() ** 2;
    const amp = Math.exp(rng.gauss() * 0.85) * (inMain ? 0.05 : 0.14), H = 0.09 + 0.3 * rng() ** 1.6, m = Math.round(S * (0.4 + 1.2 * rng()));
    for (let k = 0; k < m && seeds.length < n * 4; k++) { seeds.push(...onSphere(nrm, cx + rng.gauss() * w, cz + rng.gauss() * w), rng()); props.push(amp * Math.exp(rng.gauss() * 0.7), H * rng.range(0.85, 1.15), rng.range(0.00035, 0.0008), 0); }
  }
  // sheared arcade: strands rooted in rows on one side of the inversion line, so their partners form the opposite ribbon
  const arcade = Math.round(n * 0.3), first = n; while (seeds.length < (n + arcade) * 4) {
    const x = -0.2 + 0.4 * rng(), z = 0.012 + 0.085 * rng() ** 1.3, amp = Math.exp(rng.gauss() * 1.0) * 0.045, m = 10 + rng.int(40), w = 0.0006 + 0.002 * rng() ** 2;
    for (let k = 0; k < m && seeds.length < (n + arcade) * 4; k++) { seeds.push(...onSphere([0, 1, 0], x + rng.gauss() * w, z + rng.gauss() * w), rng()); props.push(amp * Math.exp(rng.gauss() * 0.6), 0.2, rng.range(0.0003, 0.0006), 0.25); }
  }
  return { seeds: new Float32Array(seeds), props, arcade: first };
}
/** Rope strands (material radius, angle) and the prominence matter that rests in their dips. */
function seedRope(rng, n, beads, twist) {
  const s = [], props = [], b = [], cords = Array.from({ length: 46 }, () => [0.28 + 0.7 * Math.sqrt(rng()), rng() * 6.2832, Math.exp(rng.gauss() * 0.8), rng()]);
  for (let i = 0; i < n; i++) { const c = cords[rng.int(cords.length)]; s.push(Math.max(0.2, c[0] + rng.gauss() * 0.035), c[1] + rng.gauss() * 0.06, 0, c[3] + rng() * 0.03); props.push(0.016 * c[2] * Math.exp(rng.gauss() * 0.6), 1, rng.range(0.0005, 0.0010), 1); }
  while (b.length < beads * 8) {
    const c = rng.int(n), x = 0.06 + 0.88 * rng(), len = 0.006 + 0.028 * rng() ** 2, dip = Math.cos(s[c * 4 + 1] + 6.2831853 * twist * (x - 0.5)); if (dip > -0.25 + 0.5 * rng() ** 2 || rng() > 1.15 - s[c * 4]) continue; const heavy = Math.sin(x * 31 + s[c * 4 + 1] * 3) + Math.sin(x * 57 + s[c * 4 + 1] * 7 + 1); if (rng() > 0.45 + 0.4 * heavy) continue; // mass sits in clumps
    const m = 1 + rng.int(14); for (let k = 0; k < m && b.length < beads * 8; k++) b.push(c, x + rng.gauss() * 0.02, 0, 1, 0.2 * Math.exp(rng.gauss() * 0.9), len * rng.range(0.5, 1.8), rng(), 0);
  }
  return { strands: new Float32Array(s), props, beads: new Float32Array(b) };
}
const mixv = (a, b, t) => a.map((x, i) => x + (b[i] - x) * t);

export default {
  id: '45-coronal-mass-ejection', number: 45, title: 'Solar Coronal Mass Ejection', category: 'Cosmic and astronomical',
  summary: 'A filament channel on the Sun loses its balance: the twisted rope tears upward, drives a shock through the corona and leaves an arcade of reconnected loops raining plasma.',
  techniques: ['GPU field-line tracing in a line-tied magnetic field', 'Torus-instability flux rope', '3D isothermal Euler shock solver', 'Field-aligned condensations', 'Line-integral-convolution chromosphere'],
  params: {
    speed: { label: 'Eruption speed', value: 1, min: 0.3, max: 2, restart: true }, twist: { label: 'Rope twist (turns)', value: 1.75, min: 0.3, max: 3.5, restart: true }, writhe: { label: 'Kink writhe (rad)', value: 1.6, min: 0, max: 2.2, restart: true },
    loops: { label: 'Coronal loops', value: 1, min: 0, max: 3 }, core: { label: 'Prominence and rain', value: 1, min: 0, max: 3 }, front: { label: 'Shock front', value: 1, min: 0, max: 4 }, flare: { label: 'Flare heating', value: 1, min: 0, max: 3 },
    surface: { label: 'Surface', value: 1, min: 0, max: 3 }, corona: { label: 'Diffuse corona', value: 1, min: 0, max: 3 }, sway: { label: 'Alfven wave sway', value: 0.035, min: 0, max: 0.15 }, rain: { label: 'Rain rate', value: 0.5, min: 0, max: 1 },
  },
  quality: {
    preview: { lines: 7000, rope: 700, beads: 22000, rain: 9000, gas: 72, front: 500, carpet: 30000, cube: 768, patch: 1280, volumeSteps: 28, volumeScale: 0.35 },
    high: { lines: 16000, rope: 1500, beads: 70000, rain: 24000, gas: 112, front: 1600, carpet: 120000, cube: 1536, patch: 2560, volumeSteps: 40, subframes: 4 },
    cinematic: { lines: 26000, rope: 2200, beads: 110000, rain: 36000, gas: 176, front: 2600, carpet: 240000, cube: 1536, patch: 3072, volumeSteps: 48, subframes: 12 },
  },
  post: { exposure: 0, bloom: 0.05, bloomRadius: 0.5, halation: 0.02, vignette: 0.3, contrast: 1.15, saturation: 1.18, grain: 0.015 },
  film: ['hero', 'arcade', 'disc'],
  shots: {
    hero: { duration: 5.5, start: 0, setup: { gasSize: 3.8 }, camera: (t, { u }) => ({ eye: mixv([0.85, 1.22, 1.5], [2.5, 1.8, 5.5], ease.inOut(u ** 0.85)), target: track([[0, [0.09, 1.10, 0]], [0.35, [0.18, 1.26, 0]], [1, [0.5, 2.32, 0]]])(u), fov: 31, roll: -12 + 3 * u, near: 0.02, far: 40 }) },
    arcade: { duration: 4.5, start: 5, setup: { gas: false, rope: 0, tone: 0.5 }, post: { contrast: 1.35, exposure: -0.35 }, params: { surface: 0.4, loops: 0.06, flare: 1, corona: 0.08 }, camera: (t, { u }) => ({ eye: mixv([0.46, 1.055, 0.13], [0.36, 1.04, 0.17], u), target: [-0.02, 1.052, 0.0], fov: 26, roll: 4 - 3 * u, aperture: 0.0012, focus: 0.36, near: 0.01, far: 20 }) },
    disc: { duration: 4, start: 1.9, timeScale: 1.5, setup: { gasSize: 5.2, streamers: 0.9 }, post: { exposure: 0.35 }, params: { core: 1.4 }, camera: (t, { u }) => ({ eye: mixv([1.6, 1.8, 4.2], [2.8, 2.1, 9.0], ease.inOut(u)), target: mixv([-0.1, 1.25, 0], [0.0, 2.0, 0], u), fov: 34, roll: -34 + 6 * u, near: 0.05, far: 60 }) },
  },
  async create({ gpu, params, q, rng, width, height, shot }) {
    const setup = { gas: true, gasSize: 2.6, ...shot.setup }, { charges, mainCount } = makeMagnetogram(rng(11)), ropeSeed = seedRope(rng(2), q.rope, q.beads, params.twist), tied = seedLines(rng(3), charges, mainCount, q.lines);
    const lines = new FieldLines(gpu, { charges, seeds: tied.seeds, first: q.rope }), rope = new FluxRope(gpu, { charges, strands: ropeSeed.strands, twist: params.twist, writhe: params.writhe, speed: params.speed });
    const props = gpu.buffer(new Float32Array([...ropeSeed.props, ...tied.props])), prominence = new FieldBeads(gpu, { data: ropeSeed.beads, lines });
    // rain may only condense on loops rooted in the main region
    const loops = []; for (let i = tied.arcade; i < tied.seeds.length / 4; i++) loops.push(q.rope + i); const r = rng(4), drops = new Float32Array(q.rain * 8); for (let i = 0; i < q.rain; i++) drops.set([loops[0], -1, 0, 0, 0.5 * Math.exp(r.gauss() * 0.7), r.range(0.002, 0.007), r(), 1], i * 8);
    const rain = new FieldBeads(gpu, { data: drops, lines, loops: new Uint32Array(loops) }), gas = new SheathGas(gpu, { n: setup.gas ? q.gas : 8, size: setup.gasSize, sound: 0.29, center: [0, 0.75 + setup.gasSize * 0.36, 0] });
    const front = setup.gas ? new DrapedFront(gpu, { seeds: seedFront(rng(5), q.front), gas }) : null;
    const surface = await new SunSurface(gpu, q).bake(lines.charges), draw = new CoronaRenderer(gpu, { ...q, width, height });
    const step = (dt, time) => { rope.step(dt); lines.step(dt, time, rope.segments(), { sway: params.sway }); rope.write(lines); prominence.step(dt, { release: 0.2 }); rain.step(dt, { rain: params.rain * 0.05, wait: 1.2 }); if (front) { gas.step(dt, (x) => rope.axis(x)); front.step(); } };
    step(1e-4, 0);
    return {
      lens: 'global',
      update({ dt, time }) { step(dt, time); },
      render({ target, view, time }) {
        draw.render(target, view, { lines, props, beads: [prominence, rain], surface, gas, front, look: { time, tone: setup.tone ?? 0.9, streamers: setup.streamers ?? 0.3, loops: params.loops, hot: params.flare, surface: params.surface, core: params.core, front: setup.gas ? params.front * (0.25 + 0.75 * sstep(0.25, 0.9, rope.h)) : 0, corona: params.corona, carpet: 0.35 * params.surface, width: 1, gasOn: setup.gas, ropeLines: (setup.rope ?? 1) * (1.1 + 1.1 / (1 + (rope.h / 0.35) ** 2)), prominence: (setup.rope ?? 1) / (1 + (rope.h / 3) ** 2) } });
      },
      dispose() { for (const x of [lines, rope, prominence, rain, gas, front, surface, draw, props]) x?.destroy(); },
    };
  },
};
