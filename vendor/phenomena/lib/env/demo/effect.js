import { Atmosphere, CloudLayer, EnvMap, bakeSky, createEnvironment, skyExposure, PRESETS, MATERIALS } from '../index.js';
import { orbit, ease, track } from '../../../core/math.js';
import * as gal from './gallery.js';
import * as vis from './vista.js';
import * as mac from './macro.js';
import { validate, panelShader } from './validate.js';

const NAMES = Object.keys(PRESETS);
// Presentation of each material: knob, key light (azimuth, elevation, colour, strength), environment, camera distance, world offset
const LOOK = {
  asphalt: { knob: 0.62, env: 'blue', key: [152, 24, [1.0, 0.72, 0.45], 5.5], dist: 0.62, el: 24, off: [1.3, 0, 0.4], h: 0.02, bg: 2 },
  concrete: { knob: 0.7, env: 'studio', key: [-70, 26, [1.0, 0.93, 0.84], 4.2], dist: 1.0, el: 36, off: [1.55, 0, 0.92], h: 0.014 },
  darkStone: { knob: 0.0, env: 'studio', key: [118, 24, [1.0, 0.92, 0.82], 9], dist: 0.6, el: 32, off: [3, 0, 7], h: 0.05 },
  sand: { knob: 1, env: 'day', key: [102, 17, [1.0, 0.80, 0.56], 5.6], dist: 0.72, el: 25, off: [0, 0, 0], h: 0.07 },
  brushedMetal: { knob: 0.25, env: 'studio', key: [160, 40, [1, 0.97, 0.92], 0.8], dist: 0.5, el: 32, off: [0, 0, 0], h: 0.001 },
  rustedSteel: { knob: 0.52, env: 'studio', key: [-62, 30, [1.0, 0.93, 0.84], 5.5], dist: 0.62, el: 36, off: [0.7, 0, 2.1], h: 0.01 },
  wood: { knob: 0.85, env: 'studio', key: [148, 34, [1.0, 0.88, 0.72], 3.6], dist: 0.72, el: 34, off: [0.2, 0, 0.07], h: 0.006 },
  marble: { knob: 1, env: 'studio', key: [-50, 45, [1, 0.96, 0.9], 2.2], dist: 0.95, el: 34, off: [2.2, 0, 1.1], h: 0.001 },
  plaster: { knob: 0.62, env: 'studio', key: [-80, 17, [1.0, 0.88, 0.70], 4.6], dist: 1.0, el: 42, off: [4.4, 0, 0.3], h: 0.02 },
  soilMoss: { knob: 0.74, env: 'forest', key: [126, 34, [1.0, 0.90, 0.68], 7.5], dist: 0.55, el: 30, off: [0.5, 0, 1.2], h: 0.09 },
};
const FILL = { base: { zenith: [0.16, 0.165, 0.18], horizon: [0.10, 0.10, 0.105], nadir: [0.05, 0.045, 0.04] }, lights: [{ az: 165, el: 34, dist: 2.4, size: [2.4, 0.9], kelvin: 6200, intensity: 5, feather: 0.12, hot: 0.6 }, { az: -100, el: 30, dist: 2.4, size: [0.7, 2.0], kelvin: 5000, intensity: 2.4, feather: 0.1 }] };

export default {
  id: 'env-demo', number: 0, title: 'Lighting environments', category: 'Library', summary: 'Physical sky and clouds, studio rigs, image-based lighting and procedural materials.', techniques: ['Hillaire atmosphere LUTs', 'Volumetric clouds', 'GGX prefilter', 'SH9', 'Environment importance sampling', 'Footprint-filtered materials'], seed: 3,
  params: {
    preset: { label: 'Preset (turntable)', value: 'cycle', options: ['cycle', ...NAMES], restart: true }, material: { label: 'Material (macro)', value: 'cycle', options: ['cycle', ...MATERIALS], restart: true }, knob: { label: 'Material knob (-1 = default)', value: -1, min: -1, max: 1 },
    sunElevation: { label: 'Sun elevation (vista)', value: 2.3, min: -8, max: 60 }, sunAzimuth: { label: 'Sun azimuth (vista)', value: 199, min: 0, max: 360 }, turbidity: { label: 'Turbidity', value: 1.7, min: 0.2, max: 10 }, coverage: { label: 'Cloud coverage', value: 0.44, min: 0, max: 1 }, cirrus: { label: 'Cirrus', value: 0.62, min: 0, max: 1 }, snow: { label: 'Snow line (m)', value: 1150, min: 0, max: 3000 }, wind: { label: 'Water roughness', value: 0.8, min: 0, max: 2 },
  },
  quality: { preview: { spp: 1, steps: 130, cloudSteps: 48 }, high: { spp: 6, steps: 220, cloudSteps: 80, subframes: 4 }, cinematic: { spp: 6, steps: 260, cloudSteps: 96, subframes: 12 } },
  post: { exposure: 0, bloom: 0.03, vignette: 0.2, grain: 0.01, ca: 0 },
  film: ['vista', 'daycycle', 'turntable', 'macro'],
  shots: {
    presets: { duration: 4, camera: () => ({ eye: [0, 1, 4], target: [0, 0, 0], fov: 30 }), post: { bloom: 0.015, vignette: 0 } },
    turntable: { duration: 15, camera: () => ({ eye: [0, 1, 4], target: [0, 0, 0], fov: 30 }) },
    vista: { duration: 6, camera: (t, { u }) => ({ eye: [40 - 90 * u, 7 + 5 * ease.inOut(u), 0], target: [-500 - 60 * u, 640 + 40 * u, -6000], fov: 44, near: 1, far: 5e4 }), post: { exposure: 0.7, bloom: 0.05, bloomRadius: 0.7, contrast: 1.12, saturation: 1.06 } },
    daycycle: { duration: 8, camera: (t, { u }) => ({ eye: [0, 40, 0], target: [-700 + 300 * u, 1000, -6000], fov: 58, near: 1, far: 5e4 }), post: { bloom: 0.04, contrast: 1.1 } },
    materials: { duration: 4, camera: () => ({ eye: [0, 1, 4], target: [0, 0, 0], fov: 30 }), post: { bloom: 0.01, vignette: 0 } },
    macro: { duration: 20, camera: () => ({ eye: [0, 1, 4], target: [0, 0, 0], fov: 30 }), post: { bloom: 0.02, contrast: 1.08 } },
    validate: { duration: 1, camera: () => ({ eye: [0, 1, 4], target: [0, 0, 0], fov: 30 }), post: { bloom: 0, vignette: 0, grain: 0 } },
  },
  async create(ctx) {
    const { gpu, params, q, view, shotName: shot } = ctx, res = [ctx.width, ctx.height];
    if (shot === 'validate') { const v = await validate(gpu), S = gpu.screen({ code: panelShader, label: 'panels' }); return { render({ target }) { S.full({ view, refTex: v.ref, smp: gpu.samplers.env, ...v.env.binds }, target); } }; }
    if (shot === 'presets' || shot === 'turntable') {
      const grid = shot === 'presets', names = grid || params.preset === 'cycle' ? NAMES : [params.preset], U = gpu.uniforms('GalU', gal.FIELDS), P = gpu.screen({ code: gal.galleryShader(U), label: 'gallery' }), envs = []; for (const n of names) { envs.push(createEnvironment(gpu, n, { rotation: 0 })); await gpu.sync(); }
      const draw = (target, i, tile, load, t) => { const asp = tile[2] * res[0] / (tile[3] * res[1]), e = orbit([0, 0.40, 0.1], 5.4, 0, 4.5); U.set({ tile, eye: e, target_: [0, 0.42, 0.1], bgLod: grid ? 0.6 : 0, aspect: asp, tanH: Math.tan((grid ? 21 : 19) * Math.PI / 360) * (asp < 1.2 ? 1.2 / asp : 1), spp: q.spp }); envs[i].set({ rotation: grid ? 0 : 24 * ease.inOut(t) - 12 }); const p = gpu.pass(target, { load }); p.setScissorRect(Math.round(tile[0] * res[0]), Math.round(tile[1] * res[1]), Math.min(Math.ceil(tile[2] * res[0]), res[0] - Math.round(tile[0] * res[0])), Math.min(Math.ceil(tile[3] * res[1]), res[1] - Math.round(tile[1] * res[1]))); P.draw(p, { view, g: U, ...envs[i].binds }, 3); p.end(); };
      return { async render({ target, t }) { if (grid) { for (let i = 0; i < names.length; i++) draw(target, i, [(i % 5) / 5, Math.floor(i / 5) / 3, 1 / 5, 1 / 3], i > 0, 0); } else { const x = names.length > 1 ? t / 15 * names.length : 0; draw(target, Math.min(Math.floor(x), names.length - 1), [0, 0, 1, 1], false, names.length > 1 ? x % 1 : t / 15); } }, dispose() { envs.forEach((e) => e.destroy()); U.destroy(); } };
    }
    if (shot === 'materials' || shot === 'macro') {
      const grid = shot === 'materials', names = grid || params.material === 'cycle' ? MATERIALS : [params.material], U = gpu.uniforms('MacU', mac.FIELDS), P = {}, E = { studio: createEnvironment(gpu, FILL), forest: createEnvironment(gpu, 'forestGobo', { exposure: -1.2 }), day: createEnvironment(gpu, { ...PRESETS.goldenHour, sky: { sunElevation: 17, sunAzimuth: 102, turbidity: 1.4 }, clouds: { coverage: 0.3, cirrus: 0.5 }, gain: 0.8 }, { sun: false }), blue: createEnvironment(gpu, 'nightCity', { exposure: 0.9, rotation: 62 }) };
      for (const n of names) { P[n] = gpu.screen({ code: mac.macroShader(U, MATERIALS.indexOf(n)), label: 'macro-' + n }); }
      const draw = (target, n, tile, load, u) => { const L = LOOK[n], asp = tile[2] * res[0] / (tile[3] * res[1]), dist = grid ? 0.66 : L.dist * 0.8, tg = grid ? [0, 0.05, 0] : [0.02 + 0.10 * (u - 0.5), 0.0, 0.0], eye = orbit(tg, dist, grid ? 18 : 12 + 16 * u, grid ? Math.max(L.el - 6, 20) : L.el - 4 * u), k = L.key, a = k[0] * Math.PI / 180, e = k[1] * Math.PI / 180;
        U.set({ tile, eye, target_: tg, knob: params.knob < 0 ? L.knob : params.knob, aspect: asp, key: [Math.cos(e) * Math.sin(a), Math.sin(e), Math.cos(e) * Math.cos(a)], keyAngle: 0.022, keyE: k[2].map((c) => c * k[3]), tanH: Math.tan((grid ? 34 : 30) * Math.PI / 360) * (grid ? 1.05 : 1), offset: L.off, hmax: L.h, ball: grid ? [0, 0.092, 0, 0.09] : [0, 0, 0, 0], focus: dist, aperture: grid ? 0.0008 : 0.0032, scale: 1, bg: L.bg ?? 3 });
        const p = gpu.pass(target, { load }); p.setScissorRect(Math.round(tile[0] * res[0]), Math.round(tile[1] * res[1]), Math.min(Math.ceil(tile[2] * res[0]), res[0] - Math.round(tile[0] * res[0])), Math.min(Math.ceil(tile[3] * res[1]), res[1] - Math.round(tile[1] * res[1]))); P[n].draw(p, { view, g: U, ...E[L.env].binds }, 3); p.end(); };
      return { async render({ target, t }) { if (grid) { for (let i = 0; i < 10; i++) { draw(target, names[i], [(i % 5) / 5, Math.floor(i / 5) / 2, 1 / 5, 1 / 2], i > 0, 0.4); if (i % 3 === 2) await gpu.sync(); } } else { const x = names.length > 1 ? t / 2 : t / 20; draw(target, names[Math.min(Math.floor(x), names.length - 1)], [0, 0, 1, 1], false, x % 1); } }, dispose() { Object.values(E).forEach((e) => e.destroy()); U.destroy(); } };
    }
    // vista, daycycle
    const day = shot === 'daycycle', atm = new Atmosphere(gpu, { eyeHeight: 10, turbidity: params.turbidity, aerialDistance: 60000 }), clouds = new CloudLayer(gpu, { steps: q.cloudSteps, coverage: params.coverage, cirrus: params.cirrus, type: 0.45, scale: 0.75, bottom: 2400, top: 4100, offset: [3, 11] });
    const hf = gpu.buffer(vis.TERRAIN_BYTES); gpu.kernel({ code: vis.terrainKernel, label: 'terrain' }).over({ hf }, vis.TERRAIN_N, vis.TERRAIN_N); await gpu.sync();
    const U = gpu.uniforms('VistaU', vis.FIELDS), P = gpu.screen({ code: vis.vistaShader(U), label: 'vista' }), raw = gpu.texture({ size: [512, 256], format: 'rgba16float', mips: true }), env = new EnvMap(gpu, null, { width: 512, mips: 5, samples: 64, importance: 256 }); let last = null;
    const elev = (t) => day ? track([[0, 42], [0.45, 7], [0.72, 0.5], [1, -5.5]])(t / 8) : params.sunElevation - 0.05 * t;
    return {
      render({ target, time, t }) { const e = elev(t), key = e.toFixed(3); clouds.set({ coverage: params.coverage, cirrus: params.cirrus, windSpeed: day ? [160, 40] : [22, 6], evolveSpeed: day ? 40 : 3 }, time); if (key !== last) { atm.update({ sunElevation: e, sunAzimuth: params.sunAzimuth, turbidity: params.turbidity }); bakeSky(gpu, atm, null, { sun: false, samples: 1, tex: raw }); env.update(raw, { importance: false }); last = key; }
        U.set({ steps: q.steps, cloudsOn: 1, snow: params.snow, wind: params.wind, gain: day ? 2 ** skyExposure(e) : 1 }); P.full({ view, v_: U, hf, ...atm.binds, ...clouds.binds, ...env.binds }, target); },
      dispose() { atm.destroy(); clouds.destroy(); env.destroy(); raw.destroy(); hf.destroy(); U.destroy(); },
    };
  },
};
