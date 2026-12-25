import { SceneRenderer } from '../../lib/raster/index.js';
import { ease, track, orbit, lerp, sstep } from '../../core/math.js';
import { VaseProfile } from './vase.js';
import { paintVase } from './porcelain-paint.js';
import { fractureShell } from './shell-fracture.js';
import { recordShatter, recordAssembly, flowTimes } from './assembly.js';
import { PorcelainVase } from './porcelain.js';
import { Motes } from './motes.js';
import { buildStage, hazeWGSL } from './stage.js';

const HEAD = 0.425; // where the dragon's face sits on the unrolled painting; turned to the front of the vase (+Z)

/** Running integral of a speed curve: film time against shot time. */
function clock(keys, end = 10, h = 1 / 240) {
  const speed = track(keys), T = [0]; for (let t = 0; t < end; t += h) T.push(T.at(-1) + h * speed(t));
  return (t) => { const x = Math.max(0, t) / h, i = Math.min(T.length - 2, Math.floor(x)); return lerp(T[i], T[i + 1], Math.min(1, x - i)); };
}
/** The reversed shatter: real time while the floor shivers, then time thickens until the sherds hang in the air. */
const SHIVER = 1.5, rewind = clock([[0, 1], [1.45, 1], [1.9, 0.62], [2.5, 0.3], [3.1, 0.07], [6, 0.03]]);

/** Sherd whose centre is closest to angle a (degrees from +Z) and height y. */
function sherdAt({ sherds }, a, y, r = 0.16) {
  const p = [r * Math.sin(a * Math.PI / 180), y, r * Math.cos(a * Math.PI / 180)], d = sherds.map((s) => Math.hypot(...s.center.map((c, k) => c - p[k]))); return d.indexOf(Math.min(...d));
}

export default {
  id: '48-reconstruction', number: 48, title: 'Matter Reconstructing Itself', category: 'Surreal and impossible', seed: 5,
  summary: 'A shattered blue-and-white dragon vase remembers its shape: sherds leave the floor, whirl, find their neighbours and are soldered together by running gold.',
  techniques: ['Hierarchical shell fracture', 'Rigid-body shatter played backwards', 'Spring-guided rigid assembly', 'Shortest-path molten metal flow', 'Molten metal as a moving shadowed light', 'Procedural brush painting'],
  params: {
    sherds: { label: 'Sherds', value: 125, min: 30, max: 260, step: 1, restart: true }, spread: { label: 'Cloud size', value: 1, min: 0.4, max: 1.5, restart: true }, flow: { label: 'Gold speed (m/s)', value: 0.42, min: 0.05, max: 1.5, restart: true },
    width: { label: 'Seam half width (mm)', value: 2, min: 0.5, max: 4 }, glow: { label: 'Molten glow', value: 14, min: 0, max: 80 }, core: { label: 'Light of the metal', value: 1, min: 0, max: 4 }, cooling: { label: 'Cooling time (s)', value: 0.9, min: 0.1, max: 4 }, cobalt: { label: 'Cobalt strength', value: 1.45, min: 0, max: 4 },
    key: { label: 'Cold shaft', value: 1, min: 0, max: 3 }, haze: { label: 'Haze', value: 1, min: 0, max: 4 }, crumbs: { label: 'Crumbs', value: 1100, min: 0, max: 4000, step: 50, restart: true }, beads: { label: 'Gold beads', value: 340, min: 0, max: 2000, step: 20, restart: true },
  },
  quality: { preview: { scale: 0.75, shadowSize: 512, lattice: 320, paint: 4096 }, high: { subframes: 4, lattice: 512, paint: 8192 }, cinematic: { subframes: 28, lattice: 512, paint: 8192 } },
  post: { exposure: 0, tonemap: 'aces', bloom: 0.05, bloomRadius: 0.5, halation: 0.012, vignette: 0.25, contrast: 1.04, grain: 0.014 },
  film: ['tremble', 'hero', 'seam'],
  shots: {
    tremble: { duration: 3.6, mode: 'shatter', camera: (t, { u }) => ({ eye: orbit([0, 0, 0], lerp(1.0, 0.86, u), lerp(-24, -8, ease.inOut(u)), 5), target: [0, lerp(0.07, 0.24, ease.inOut(u)), 0], fov: 32, focus: 0.62, aperture: 0.006, near: 0.03, far: 20 }) },
    hero: { duration: 7, mode: 'assemble', shutter: 0.4, assembly: { first: 1.2, span: 3.0, lastGap: 0.5 }, camera: (t, { u }) => { const k = ease.inOut(u); return { eye: orbit([0.05, lerp(0.42, 0.4, k), 0], lerp(2.0, 1.16, k), lerp(-46, 10, k), lerp(-5, 2, k)), target: [0.05, lerp(0.46, 0.4, k), 0], fov: 28, aperture: 0.007, near: 0.1, far: 30 }; } },
    seam: { duration: 3.6, mode: 'last', fill: { position: [-1.9, 1.5, 0.75], gain: 0.8 }, turn: 0.615, flow: 0.13, lands: 0.9, params: { cooling: 0.75, width: 2.3, glow: 5.5, crumbs: 500, beads: 160 }, camera: (t, { u }) => ({ eye: orbit([0, 0.33, 0], lerp(0.42, 0.37, u), lerp(-26, -4, ease.inOut(u)), 9), target: [0.005, 0.335, 0.13], fov: 24, focus: 0.27, aperture: 0.0035, near: 0.02, far: 20 }) },
  },

  async create({ gpu, params, q, view, width, height, shot, rng, seed }) {
    const profile = new VaseProfile(), art = paintVase(profile, { width: q.paint }), size = [art.width, art.height], paint = gpu.texture({ label: 'cobalt', size, format: 'r8unorm', mips: true });
    { // one channel is enough for a one-colour painting
      const full = gpu.texture({ size, format: 'rgba8unorm' }); gpu.device.queue.copyExternalImageToTexture({ source: art.canvas }, { texture: full.handle }, size);
      gpu.screen({ label: 'cobalt', targets: ['r8unorm'], code: '@group(0) @binding(0) var t: texture_2d<f32>; @fragment fn fs(in: FsIn) -> @location(0) vec4f { return textureLoad(t, vec2i(in.pos.xy), 0); }' }).full({ t: full }, paint.view({ mip: 0 })); gpu.mips(paint); await gpu.sync(); full.destroy();
    }
    const broken = fractureShell(profile, { count: params.sherds, seed: seed + 2, nA: q.lattice, nS: Math.round(q.lattice * 0.75), density: (p) => 1 + 1.5 * Math.exp(-p[1] / 0.12) }), { sherds, nodes } = broken;
    const r = new SceneRenderer(gpu, { width, height, shadowSize: q.shadowSize || 1024, aoRadius: 0.09, ssrDistance: 0.7, ssrThickness: 0.02, reflectionSamples: 1, reflectionClamp: 20, planar: { height: 0, tolerance: 0.004, scale: 1 } });
    const stage = buildStage(gpu, r), vase = new PorcelainVase(gpu, r, broken, paint, { turn: shot.turn ?? HEAD });

    if (shot.fill) stage.fill.position = shot.fill.position;

    // choreography: every pose and every arrival of the metal is known before the first frame
    const { mode } = shot, falling = mode === 'shatter', last = sherdAt(broken, 0, mode === 'last' ? 0.33 : 0.345), poses = new Float32Array(sherds.length * 8), whirl = (t) => 0.05 * t + 1.8 * sstep(0.2, 4.6, t), speed = shot.flow || params.flow;
    let film, lock = sherds.map(() => 1e5), flow = new Float32Array(nodes.length).fill(1e5);
    if (falling) film = recordShatter(sherds, { seed, settle: 1, shiverTime: SHIVER });
    else {
      const plan = mode === 'last' ? { first: 0, span: 0, lastGap: shot.lands, travel: 1.4, locked: (i) => i !== last } : shot.assembly;
      ({ track: film, lock } = recordAssembly(sherds, { seed, duration: shot.duration + 1.5, spread: params.spread, last, whirl, ...plan })); flow = flowTimes(broken, lock, { speed });
    }
    vase.setSchedule(lock, flow, speed);
    const motes = new Motes(r, { nodes, rnd: rng(9), crumbs: params.crumbs, beads: params.beads, scale: mode === 'last' ? 0.45 : 1, spread: params.spread, whirl, arrive: (k, rnd) => (mode === 'last' ? lock[last] + 4 * (rnd() - 0.6) : flow[k] - 0.12) });
    const lift = (m, t) => (m.gold ? 0.5 * Math.max(0, rewind(t) - 0.75 - 0.5 * m.wait) : Math.max(0, rewind(t) - SHIVER + 0.1 - 0.25 * m.hop));

    /** The molten metal seen as one lamp: hot fraction of the crack network and its centre of heat. */
    const heatAt = (t) => { let w = 0, y = 0; for (let i = 0; i < nodes.length; i++) { const a = t - flow[i]; if (a <= 0 || a > 8) continue; const h = 1 / (1 + (a / params.cooling) ** 2.4); w += h; y += h * nodes[i].p[1]; } return { hot: w / nodes.length, y: w ? y / w : 0.05 }; };
    const light = (t) => {
      if (falling) return { I: 0.3 * sstep(0.3, 2.2, t), p: [0, 0.05 + 0.25 * sstep(1.2, 3.4, t), 0] };
      const { hot, y } = heatAt(t), dt = t - lock[last]; if (mode === 'last') return { I: lerp(0.03, 0.006, sstep(0.1, 1.2, dt)), p: [0.05, 0.25, -0.04] };
      return { I: 0.5 * Math.sqrt(hot) * sstep(0, 0.12, hot) + 0.5 * Math.exp(-(((dt - 0.25) / 0.4) ** 2)), p: [0, Math.min(0.42, y + 0.05), 0] };
    };
    /** Close up, the metal must light the glaze beside it: a chain of small lamps, each at the centre of heat of its stretch of the two seams. */
    const seat = sherds[last].center, ROWS = 5, lamps = mode === 'last' ? Array.from({ length: 2 * ROWS }, () => ({ type: 'point', position: [0, 0, 0], color: [1, 0.42, 0.09], intensity: 0, radius: 0.028, range: 0.25, shadow: false, volumetric: 0 })) : []; r.lights.push(...lamps);
    const trimLamps = (t) => {
      const sum = lamps.map(() => [0, 0, 0, 0]); if (!lamps.length) return;
      nodes.forEach((n, i) => { const a = t - flow[i], row = Math.floor((n.p[1] - 0.255) / 0.032); if (a <= 0 || a > 6 || row < 0 || row >= ROWS || n.p[2] < 0) return; const h = 1 / (1 + (a / params.cooling) ** 2.4), s = sum[2 * row + (n.p[0] > seat[0] ? 1 : 0)]; for (let k = 0; k < 3; k++) s[k] += h * (n.p[k] + 0.022 * n.n[k]); s[3] += h; });
      lamps.forEach((l, i) => { const s = sum[i]; if (s[3] > 0) l.position = [s[0] / s[3], s[1] / s[3], s[2] / s[3]]; l.intensity = 0.00009 * s[3] * params.core; });
    };
    return {
      lens: 'global',
      render({ target, time, sub, camera }) {
        film.sample(falling ? film.duration - rewind(time) : time, poses); vase.setPoses(poses); const shake = falling ? sstep(0.1, 1.4, time) : 0, { glow, cooling, cobalt } = params;
        motes.place(time, (m, t) => (falling ? motes.lying(m, t, shake, (n) => lift(n, t)) : motes.flying(m, t))); motes.bead.set({ glow });
        vase.set({ width: params.width * 0.001, glow, cooling, cobalt, translucence: 1, yearn: 0.5 });
        trimLamps(time); const lamp = light(time); stage.core.position = lamp.p; stage.core.intensity = lamp.I * params.core; stage.key.intensity = 190 * params.key; stage.fill.intensity = 8 * params.key * (shot.fill?.gain ?? 1); stage.scrape.intensity = 14 * params.key;
        r.fog = params.haze > 0 ? { density: 0.045 * params.haze, falloff: 0.5, g: 0.5, ambient: 0.1, maxDistance: 6, steps: 24, maxLight: 40, wgsl: hazeWGSL } : null;
        r.render({ view, target, time, sub, camera });
      },
      dispose() { r.destroy(); vase.destroy(); stage.destroy(); paint.destroy(); },
    };
  },
};
