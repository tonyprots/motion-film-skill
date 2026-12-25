import { orbit, ease, track } from '../../../core/math.js';
import { attractorScene } from './scene-attractor.js';
import { silkScene } from './scene-silk.js';
import { grainScene } from './scene-grains.js';
import { smokeScene } from './scene-smoke.js';
import { sparkScene } from './scene-sparks.js';

const scenes = { attractor: attractorScene, silk: silkScene, grains: grainScene, smoke: smokeScene, sparks: sparkScene };
export default {
  id: 'lib-particles', number: 0, title: 'Particles and strands', category: 'Library', summary: 'Eight million grains of dust on a chaotic attractor, and thirty thousand silk threads.', seed: 5,
  params: {
    system: { label: 'Attractor', value: 'halvorsen', options: ['halvorsen', 'aizawa', 'thomas'], restart: true },
    brightness: { label: 'Dust brightness', value: 0.09, min: 0.01, max: 3 },
    glint: { label: 'Mica glints', value: 2500, min: 0, max: 10000 },
    flow: { label: 'Flow speed', value: 0.12, min: 0, max: 1 },
    hero: { label: 'Analytic disc threshold', value: 0.02, min: 0.001, max: 0.2 },
    key: { label: 'Silk key light', value: 1, min: 0, max: 4 },
    fill: { label: 'Silk fill', value: 1, min: 0, max: 4 },
    thread: { label: 'Thread thickness', value: 1, min: 0.4, max: 3 },
    sheen: { label: 'Silk sheen', value: 5, min: 0, max: 10 },
    rough: { label: 'Silk roughness', value: 0.3, min: 0.12, max: 0.8 },
    loosen: { label: 'Loose threads', value: 1, min: 0.1, max: 4 },
  },
  quality: { preview: { points: 2, taps: 6, threads: 14000, threadPoints: 64, shadow: 1024, grains: 60000, puffs: 15000, sparks: 30000 }, high: { points: 8, taps: 10, threads: 40000, threadPoints: 96, shadow: 2048, grains: 160000, puffs: 90000, sparks: 32000, subframes: 4 }, cinematic: { points: 8, taps: 12, threads: 40000, threadPoints: 96, shadow: 2048, grains: 160000, puffs: 90000, sparks: 32000, subframes: 10 } },
  post: { exposure: 0, bloom: 0.03, vignette: 0.3, contrast: 1.1 },
  film: ['attractor', 'bokeh', 'silk', 'thread', 'hair', 'grains', 'sparks', 'smoke'],
  shots: {
    attractor: { scene: 'attractor', duration: 6, start: 0.5, camera: (t, { u }) => { const eye = orbit([0, 0, 0], 5.4 - 0.7 * ease.inOut(u), 20 + 26 * u, 14 - 6 * u); return { eye, target: [0, 0, 0], fov: 34, aperture: 0.035, focus: 5.0 - 0.7 * ease.inOut(u) }; } },
    bokeh: { scene: 'attractor', duration: 6, start: 0.5, camera: (t, { u }) => { const eye = orbit([0.1, 0.1, 0], 2.35, 60 + 22 * u, 10); return { eye, target: [0.1, 0.1, 0], fov: 30, aperture: 0.09, focus: track([[0, 1.3], [0.3, 1.35], [0.8, 2.3], [1, 2.35]])(u), ref: 3 }; } },
    silk: { scene: 'silk', duration: 6, camera: (t, { u }) => ({ eye: orbit([0, -0.12, 0], 4.5 - 0.4 * ease.inOut(u), 28 + 22 * u, 34 - 6 * u), target: [0, -0.14, 0], fov: 34, aperture: 0.02, focus: 3.7 }) },
    thread: { scene: 'silk', subdivide: 3, duration: 6, camera: (t, { u }) => ({ eye: orbit([-1.0, 0.45, 0.0], 1.25 - 0.25 * ease.inOut(u), -28 - 26 * u, 34 - 6 * u), target: [-1.0, 0.45, 0.08 - 0.12 * u], fov: 28, aperture: 0.0045, focus: 1.06 - 0.25 * ease.inOut(u), near: 0.02, ply: 60 }), params: { key: 0.42, fill: 0.55, sheen: 4 }, post: { contrast: 1.2 } },
    hair: { scene: 'silk', hair: true, duration: 6, params: { key: 1.6, fill: 1.2 }, camera: (t, { u }) => ({ eye: orbit([0, -0.1, 0], 3.6 - 0.3 * ease.inOut(u), -30 + 26 * u, 30 - 6 * u), target: [0, -0.12, 0], fov: 34, aperture: 0.012, focus: 2.9 }) },
    grains: { scene: 'grains', duration: 6, start: 0.15, timeScale: (t) => 0.02 + 0.11 * ease.inOut((t - 0.4) / 1.2), camera: (t, { u }) => ({ eye: orbit([0, 0.3, 0], 3.7 - 0.5 * ease.inOut(u), 14 + 24 * u, 17 + 5 * u), target: [0, 0.42 - 0.2 * ease.inOut(u), 0], fov: 34, aperture: 0.018, focus: 3.1 - 0.7 * ease.inOut(u) }) },
    sparks: { scene: 'sparks', duration: 6, start: 1, camera: (t, { u }) => ({ eye: orbit([0.2, 0.55, 0], 3.4 - 0.4 * ease.inOut(u), 12 + 18 * u, 7), target: [0.35, 0.55, 0], fov: 36, aperture: 0.045, focus: 3.25 - 0.4 * ease.inOut(u) }) },
    smoke: { scene: 'smoke', duration: 6, start: 6, camera: (t, { u }) => ({ eye: orbit([0.4, 1.1, 0], 8.6, 10 + 16 * u, 4), target: [0.55, 1.55, 0], fov: 32 }) },
  },
  async create(ctx) { return scenes[ctx.shot.scene](ctx); },
};
