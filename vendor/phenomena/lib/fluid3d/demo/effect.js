import { orbit, ease, drift } from '../../../core/math.js';
import { FixedStep } from '../../../core/runner.js';
import * as blast from './blast.js';
import * as plume from './plume.js';
import * as sweep from './sweep.js';
const SCENES = { blast, plume, sweep };
export default {
  id: 'lib-fluid3d', number: 0, title: 'Gas solver and volume renderer', category: 'Library demo', summary: 'A 3D combustion solver with a multigrid pressure projection, seen through a multiple-scattering volume renderer.',
  techniques: ['MacCormack advection', 'Multigrid projection', 'Combustion', 'Voxel cone traced multiple scattering'],
  params: { power: { label: 'Charge size', value: 1, min: 0.6, max: 1.4, restart: true }, smoke: { label: 'Smoke opacity', value: 1, min: 0.1, max: 3 }, fire: { label: 'Fire brightness', value: 9, min: 0, max: 30 } },
  quality: { preview: { cubic: false, stepScale: 1.2, shadowDetail: 0 }, high: { subframes: 4 }, cinematic: { subframes: 12 } },
  post: { exposure: 0, bloom: 0.03, vignette: 0.25 }, film: ['blast', 'plume', 'sweep'],
  shots: {
    blast: { scene: 'blast', duration: 5, start: 0, timeScale: 0.72, camera: (t, { u }) => { const k = 0.3 * Math.exp(-Math.max(t - 0.25, 0) * 2.2) * (t > 0.2 ? 1 : 0), d = drift(t * 14); return { eye: [5 - 3 * u + d[0] * k * 0.3, 3.4 + 0.8 * ease.inOut(u), 37 + d[2] * k * 0.2], target: [0.5 + d[0] * k, 6.4 + 6.4 * ease.inOut(Math.min(1, t / 4.6)) + d[1] * k, 0], fov: 38 + 5 * ease.inOut(u) }; }, post: { exposure: 0.55, contrast: 1.12, bloom: 0.045, halation: 0.01 } },
    sweep: { scene: 'sweep', duration: 4, camera: (t, { u }) => ({ eye: [-0.3 + 0.6 * ease.inOut(u), 1.5 - 0.35 * ease.inOut(u), 2.9 - 0.4 * ease.inOut(u)], target: [-0.3 + 0.55 * ease.inOut(u), 0.2, 0], fov: 40 }), post: { exposure: 0.25, contrast: 1.2, grain: 0.025 } },
    plume: { scene: 'plume', duration: 5, start: 8, prerollDt: 1 / 60, camera: (t, { u }) => ({ eye: orbit([0, 0.42, 0], 1.3 - 0.12 * ease.inOut(u), 4 + 14 * ease.inOut(u), 1), target: [0, 0.45, 0], fov: 26, focus: 1.22, aperture: 0.004 }), post: { exposure: 0.95, contrast: 1.18, saturation: 1.12, grain: 0.03 } },
  },
  async create(ctx) {
    const S = SCENES[ctx.shot.scene].create(ctx), { gpu } = ctx, step = new FixedStep(S.h), dist = gpu.texture({ label: 'distance', size: [ctx.width, ctx.height], format: 'rgba16float' });
    return {
      update({ dt }) { for (let n = step.steps(dt); n--;) S.sim.step(S.h); },
      render({ target, view, time }) { S.vol.update(S.sim.volume, { advance: step.alpha * S.h }); const occ = S.scene(target, dist, time) || { distance: dist }; S.vol.draw({ view, target, ...occ }); },
      dispose() { S.dispose(); dist.destroy(); },
    };
  },
};
