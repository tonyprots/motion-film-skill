import { orbit, ease, lerp } from '../../../core/math.js';
import { Liquid, LiquidSurface, Whitewater, LiquidRenderer } from '../index.js';
import * as hall from './hall.js';
import * as glass from './glass.js';

const SETUPS = {
  dam: (q) => ({ liquid: { min: [0, 0, 0], max: [6, 2.4, 3], cell: q.damCell, capacity: q.damCap, dt: 1 / 120, open: { yMax: true, xMax: true }, solid: { wgsl: hall.solid }, params: { flip: 0.55, friction: 0.03 } }, fill: { box: [[0, 0, 0], [1.6, 1.62, 3]] }, scene: hall.scene, water: true,
    look: { sunDir: [-0.62, 0.62, -0.34], sunColor: [25, 20, 14.5], ambient: [0.24, 0.30, 0.41], absorption: [0.46, 0.15, 0.13], scattering: [0.022, 0.038, 0.036], roughness: 0.04, dropletSize: 0.05, foamDensity: 0.22 } }),
  pour: (q) => ({ liquid: { min: [-0.11, 0, -0.11], max: [0.11, 0.3, 0.11], cell: q.pourCell, capacity: q.pourCap, dt: 1 / 300, open: { yMax: true, xMin: true, xMax: true, zMin: true, zMax: true }, solid: { wgsl: glass.solid }, maxSpeed: 5, params: { flip: 0.4, friction: 0.01, surfaceTension: 0.072, volumeStrength: 0.4 } }, emitter: { shape: 'disc', position: [-0.012, 0.285, 0], velocity: [0.03, -1.0, 0], radius: 0.0085, jitter: 0 }, scene: glass.scene, clip: glass.clip, water: true,
    white: { radius: 0.00022, trapped: [2, 8], energy: [0.08, 1], crest: [0.3, 1], rateTrapped: 500, rateCrest: 0, life: [0.25, 1.2], buoyancy: 1.2 }, look: { sunDir: [-0.42, 0.72, -0.5], sunColor: [26, 24, 21], ambient: [0.05, 0.065, 0.085], absorption: [2.2, 0.5, 0.25], scattering: [0.05, 0.07, 0.08], roughness: 0.03, causticBlur: 0.8, dropletSize: 0.12, foamDensity: 0.25 }, lightScale: 1.2 }),
};
export default {
  id: 'liquid-demo', title: 'Liquid: dam break and pour', category: 'Library', summary: 'APIC/FLIP water with whitewater, refraction and caustics.', techniques: ['APIC/FLIP', 'MGPCG', 'Whitewater', 'Level-set raymarching'], seed: 3,
  params: { flip: { label: 'FLIP blend', value: -1, min: -1, max: 1 }, foamDensity: { label: 'Aeration', value: 1, min: 0, max: 4 }, foamSize: { label: 'Foam size', value: 1, min: 0, max: 3 }, caustics: { label: 'Caustics', value: 1, min: 0, max: 1 }, smoothing: { label: 'Surface smoothing', value: 1.3, min: 0.3, max: 3 }, detail: { label: 'Thin-sheet detail', value: 0.2, min: 0, max: 1 } },
  quality: { preview: { damCell: 0.05, damCap: 6e5, pourCell: 0.004, pourCap: 5e5, surf: 1.5, foam: 3e5, subframes: 1 }, high: { damCell: 0.03, damCap: 2.6e6, pourCell: 0.003, pourCap: 1.2e6, surf: 2, foam: 1e6, subframes: 2 }, cinematic: { damCell: 0.025, damCap: 4.2e6, pourCell: 0.0025, pourCap: 1.8e6, surf: 2, foam: 1.5e6, subframes: 16 } },
  post: { exposure: -0.15, bloom: 0.03, vignette: 0.25, contrast: 1.22, saturation: 1.05 },
  film: ['dam', 'pour'],
  shots: {
    dam: { duration: 6, start: 0, timeScale: 0.7, camera: (t, { u }) => { const e = ease.inOut(u); return { eye: [lerp(8.0, 7.5, e), lerp(1.45, 1.7, e), lerp(2.45, 2.1, e)], target: [3.0, lerp(0.68, 0.5, e), 1.38], fov: 33, near: 0.05, far: 60 }; } },
    pour: { duration: 8, start: 0.1, prerollDt: 1 / 60, timeScale: 0.75, post: { exposure: 0.1 }, camera: (t, { u }) => ({ eye: orbit([0, 0.078, 0], 0.56, 15 - 13 * u, 13 - 2 * u), target: [0, 0.078, 0], fov: 25, near: 0.02, far: 20 }) },
  },
  async create({ gpu, params, q, shotName, view }) {
    const S = SETUPS[shotName](q), liquid = new Liquid(gpu, S.liquid); if (S.fill) liquid.fill(S.fill); if (S.emitter) liquid.addEmitter(S.emitter);
    const surface = new LiquidSurface(gpu, liquid, { scale: q.surf, clip: S.clip }), white = new Whitewater(gpu, liquid, { capacity: q.foam, params: S.white }), rend = new LiquidRenderer(gpu, { liquid, surface, whitewater: white, scene: S.scene, lightScale: S.lightScale }); rend.set(S.look); if (params.flip >= 0) liquid.params.flip = params.flip; let n = 0;
    return { lens: 'global', async update({ dt }) { liquid.advance(dt, () => white.step()); if (q.log && liquid.steps % 60 < 2) console.log('[phx] ' + JSON.stringify({ ...(await liquid.stats()), white: (await white.stats()).count })); },
      render({ target }) { Object.assign(surface.params, { smoothing: params.smoothing, detail: params.detail }); rend.set({ foamDensity: (S.look.foamDensity ?? 1) * params.foamDensity, foamSize: params.foamSize, caustics: params.caustics }); if (q.log) return timed(); surface.build(); rend.prepare({ seed: n++ % 64 }); rend.render({ target, view });
        async function timed() { await gpu.sync(); const T = [performance.now()], lap = async () => { await gpu.sync(); T.push(performance.now()); }; surface.build(); await lap(); rend.prepare({ seed: n++ % 64 }); await lap(); rend.render({ target, view }); await lap(); liquid.step(); white.step(); await lap(); console.log('[phx] ms: surface, prepare, render, step ' + T.slice(1).map((t, i) => (t - T[i]).toFixed(1)).join(', ')); } },
      dispose() { rend.destroy(); surface.destroy(); white.destroy(); liquid.destroy(); } };
  },
};
