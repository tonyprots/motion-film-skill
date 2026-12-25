import { ease, lerp, drift, sstep } from '../../core/math.js';
import { SceneRenderer } from '../../lib/raster/index.js';
import { Sparks } from './sparks.js';
import { buildWorkshop, SAW, SOLIDS } from './workshop.js';

const fogWGSL = /* wgsl */`fn fogDensity(p: vec3f, time: f32) -> f32 { let q = p * vec3f(0.8, 1.1, 0.8) + vec3f(-time * 0.25, -time * 0.06, time * 0.05); return clamp(0.75 + 1.3 * fbm(q, 3), 0.05, 3.0); }`;

export default {
  id: '51-sparks', number: 51, title: 'Sparks', category: 'Fire & light', seed: 51,
  summary: 'An abrasive saw bites into a steel beam on the wet floor of a dark workshop. Burning iron droplets fly, burst, bounce and light the place.',
  techniques: ['GPU droplet simulation with drag, oxidation and carbon bursts', 'Sub-step path streaks with analytic lens blur', 'Rough wet reflections of the spray', 'PBR raster scene with volumetric light'],
  params: {
    rate: { label: 'Sparks per second', value: 9000, min: 500, max: 13000, step: 100 }, speed: { label: 'Ejection speed', value: 10.5, min: 3, max: 18, help: 'm/s' }, spread: { label: 'Jet spread', value: 1, min: 0.2, max: 3 },
    burst: { label: 'Carbon bursts', value: 0.6, min: 0, max: 1, help: 'Fraction of droplets that explode: low for iron, high for tool steel.' }, bounce: { label: 'Bounciness', value: 0.42, min: 0, max: 0.9 }, size: { label: 'Droplet size', value: 1, min: 0.6, max: 1.8 },
    brightness: { label: 'Spark brightness', value: 1, min: 0.1, max: 4 }, light: { label: 'Light on the room', value: 1, min: 0, max: 4 }, tail: { label: 'Glowing wake', value: 5, min: 0, max: 20, help: 'ms' }, water: { label: 'Standing water', value: 0.16, min: -0.6, max: 0.6 }, dusk: { label: 'Window light', value: 1, min: 0, max: 4 }, haze: { label: 'Haze', value: 1, min: 0, max: 4 },
  },
  quality: { preview: { parents: 8192, scale: 0.75, shadow: 512 }, high: { parents: 16384, subframes: 6 }, cinematic: { parents: 16384, subframes: 16 } },
  post: { exposure: 0, bloom: 0.05, bloomRadius: 0.5, halation: 0.02, vignette: 0.3, contrast: 1.1, grain: 0.012 },
  film: ['hero', 'bite'],
  shots: {
    hero: { duration: 5, start: 1, timeScale: (t) => lerp(0.6, 0.28, sstep(2.3, 3.0, t) * (1 - sstep(3.7, 4.3, t))), shutter: 0.9, camera: (t, { u }) => { const k = ease.inOut(u), d = drift(t * 0.4, 3); return { eye: [lerp(1.35, 0.95, k) + d[0] * 0.01, lerp(0.13, 0.21, k) + d[1] * 0.006, lerp(1.6, 1.35, k)], target: [lerp(0.62, 0.52, k), lerp(0.30, 0.31, k), 0], fov: 40, aperture: 0.005, focus: lerp(1.75, 1.45, k), near: 0.05, far: 60 }; } },
    bite: { duration: 5, start: 1, timeScale: 0.05, shutter: 0.9, params: { tail: 4, burst: 0.9, rate: 4200, brightness: 0.3, light: 0.6 }, camera: (t, { u }) => { const k = ease.inOut(u); return { eye: [lerp(0.46, 0.38, k), lerp(0.27, 0.19, k), lerp(0.36, 0.40, k)], target: [lerp(0.15, 0.17, k), lerp(0.17, 0.165, k), 0], fov: 30, aperture: 0.003, focus: 0.47, near: 0.02, far: 60 }; } },
  },
  async create({ gpu, params, q, view, width, height, shotName }) {
    const macro = shotName === 'bite', r = new SceneRenderer(gpu, { width, height, shadowSize: q.shadow || 1024, shadowUpdate: 'manual', aoRadius: 0.25, ssr: false, planar: { height: 0, tolerance: 0.03, scale: 0.5, steps: 16, fogSteps: 8 }, reflectionSamples: 1 });
    const sparks = new Sparks(gpu, { parents: q.parents, wheel: SAW.wheel, wheelRadius: SAW.radius, contact: SAW.contact, boxes: SOLIDS, irradianceMap: macro ? [0.6, 0, 1.6] : [1.3, 0, 4] }), mirror = gpu.texture({ label: 'spark mirror', size: [Math.ceil(width / 2), Math.ceil(height / 2)], format: 'rgba16float', mips: 6 });
    const shop = buildWorkshop(gpu, r, { sparks, mirror });
    const spray = (t) => (macro ? 0.45 + 0.55 * sstep(1.02, 1.12, t) : 0.7 + 0.6 * sstep(1.55, 2.0, t)) * (0.86 + 0.14 * Math.sin(t * 23) * Math.sin(t * 9.1 + 1)); // pressure on the cut
    return { lens: 'global',
      update({ dt, time }) { sparks.update({ dt, time, rate: params.rate * spray(time), speed: params.speed, spread: params.spread, burst: params.burst, bounce: params.bounce, size: params.size, wrap: 0.12, fuseMean: macro ? 0.02 : 0.075 }); },
      render({ target, time, sub, camera }) {
        const L = 0.9 * params.light, look = { gain: 3200 * params.brightness, tail: params.tail / 1000, glow: 0.85 };
        shop.cut.intensity = (macro ? 0.25 : 0.55) * L * spray(time); shop.floor.set({ cut: [...shop.cut.position, shop.cut.intensity] }); shop.glow.intensity = (macro ? 0.4 : 0.2) * L * spray(time - 0.03); shop.fill.intensity = 5 * params.dusk; shop.jet.forEach((l, i) => { const I = [0.55, 0.45, 0.2][i] * L * spray(time - [0.06, 0.15, 0.3][i]); l.intensity = I / 4000; shop.floor.set({ ['jet' + i]: [...l.position, I] }); }); shop.dusk.intensity = 260 * params.dusk; shop.glass.set({ sky: [0.05 * params.dusk, 0.085 * params.dusk, 0.135 * params.dusk] }); r.envIntensity = params.dusk;
        shop.floor.set({ water: params.water }); shop.setAngle(time * 6.2831853 * 65);
        r.fog = params.haze > 0 ? { density: 0.035 * params.haze, falloff: 0.25, g: 0.5, ambient: 0.4, maxDistance: 14, steps: 20, scale: 0.5, wgsl: fogWGSL } : null;
        sparks.renderFloorLight(view, look); sparks.renderMirror(view, mirror, look); r.render({ view, target, time, sub, camera }); sparks.render(view, target, r.depth, camera, look);
      },
      dispose() { sparks.destroy(); mirror.destroy(); shop.destroy(); r.destroy(); } };
  },
};
