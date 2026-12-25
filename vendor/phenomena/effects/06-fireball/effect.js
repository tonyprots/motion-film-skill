import { Q, ease, drift, sstep } from '../../core/math.js';
import { FixedStep } from '../../core/runner.js';
import { Fireball } from './fireball.js';
import { Yard, C20 } from './yard.js';
import { Embers } from './embers.js';

const shake = (t, at, amp, rate = 13) => { const k = t < at ? 0 : amp * Math.exp(-(t - at) * 2.6), d = drift(t * rate, 3); return d.map((x) => x * k); };

export default {
  id: '06-fireball', number: 6, title: 'Fireball', category: 'Fire, smoke and gas',
  summary: 'A fuel-air explosion between container stacks at dusk: burning gas is simulated in 3D, soot folds over the fire, and the fire is the only light in the yard.',
  techniques: ['3D combustion solver with multigrid projection', 'Optically thick skin cooling', 'Multiple-scattering volume rendering', 'Voxel-cone fire lighting with ray-traced shadows'],
  params: {
    power: { label: 'Charge size', value: 1, min: 0.6, max: 1.3, restart: true },
    fire: { label: 'Fire brightness', value: 9, min: 0, max: 30 },
    smoke: { label: 'Soot opacity', value: 1, min: 0.1, max: 3 },
    skin: { label: 'Skin cooling', value: 1.4, min: 0, max: 12, restart: true, help: 'How fast the surface of the cloud darkens to soot.' },
    turbulence: { label: 'Turbulence', value: 14, min: 0, max: 40 },
    dust: { label: 'Ground shock', value: 1, min: 0, max: 2, restart: true },
    embers: { label: 'Ember brightness', value: 60, min: 0, max: 200 },
    wet: { label: 'Wet ground', value: 1, min: 0, max: 1.15 },
    mist: { label: 'Mist', value: 0.004, min: 0, max: 0.02 },
  },
  quality: { preview: { cells: 112, sky: 1024, embers: 1600, subframes: 1, stepScale: 1.2, cubic: false }, high: { cells: 208, sky: 2048, embers: 2400, subframes: 4 }, cinematic: { cells: 256, sky: 2048, embers: 2400, subframes: 14 } },
  post: { exposure: 0, sharpen: 0.35, bloom: 0.04, halation: 0.008, vignette: 0.25, contrast: 1.12, saturation: 1.05, grain: 0.012 },
  film: ['hero', 'inside'],
  shots: {
    hero: { duration: 4.5, start: 0.05, prerollDt: 1 / 120, fine: { from: 0.34, h: 0.14 / 30 }, timeScale: (t) => 1 - 0.86 * sstep(0.28, 1.0, t),
      box: { width: 28.8, ratio: [1, 0.86, 0.8] },
      camera: (t, { u }) => { const s = shake(t, 0.12, 0.35), k = ease.inOut(Math.min(1, t / 4.2)); return { eye: [2.6 - 1.2 * k + 0.2 * s[0], 1.15 + 0.35 * k + 0.1 * s[1], 27.5 + 2.5 * k], target: [-0.3 + s[0], 5.4 + 3.6 * k + s[1], 0], fov: 41, roll: 1.2 * s[2], near: 1 }; },
      post: (t) => ({ exposure: -0.75 + 0.95 * sstep(1.2, 3.8, t) }) },
    inside: { duration: 4.5, start: 0.62, prerollDt: 1 / 120, fine: { from: 0.6, h: 0.04 / 30 }, lamps: 0, timeScale: 0.04, box: { width: 17, ratio: [1, 0.95, 0.8] }, close: true, gas: { eddies: 80, eddySize: 0.5, detailPeriod: 0.25 }, look: { extinction: 4.2, detailScale: 0.2, detailWarp: 0.1 }, embers: { count: 1600, shards: 60, size: 0.5 },
      camera: (t, { u }) => { const k = ease.inOutCubic(u); return { eye: [3.8 - 3.2 * k, 3.6 + 1.6 * k, 14.5 - 3.2 * k], target: [0.4 + 0.5 * k, 5.2 + 0.9 * k, 0], fov: 33, roll: -3 + 4 * k, near: 0.5 }; }, post: { exposure: -1.15, contrast: 1.3 } },
  },
  async create({ gpu, params, q, view, shot, seed, width, height }) {
    const n = shot.box.ratio.map((r) => Math.ceil(q.cells * r / 16) * 16), voxel = shot.box.width / n[0], wide = !shot.close;
    const walls = wide ? [{ center: [-12.6, 5.2, 0], half: [1.22, 5.2, 40] }, { center: [14.2, 3.9, 0], half: [1.22, 3.9, 40] }] : [];
    const fireball = new Fireball(gpu, { size: n, voxel, power: params.power, walls, seed, skin: params.skin, dust: params.dust, ...(shot.gas || {}), look: { stepScale: q.stepScale ?? 0.8, cubic: q.cubic ?? true, skyTop: [0.05, 0.09, 0.16], skyHorizon: [0.12, 0.1, 0.11], skyBottom: [0.05, 0.03, 0.02], ...(shot.look || {}) } });
    fireball.vol.setLights([{ dir: [-0.28, 0.12, -0.95], color: [0.8, 0.5, 0.4] }]);
    const yard = new Yard(gpu, { fireball, seed, sky: q.sky }), embers = new Embers(gpu, { fireball, count: q.embers, ...(shot.embers || {}) });
    const distance = gpu.texture({ label: 'distance', size: [width, height], format: 'rgba16float' }), step = new FixedStep(1 / 120);
    // one container is caught by the blast and thrown, tumbling
    const thrown = (t) => { const s = Math.max(t - 0.06, 0), e = (1 - Math.exp(-0.35 * s)) / 0.35; return { c: [6.2 + 5.2 * e, 1.3 + 13.5 * e - 4.9 * s * s, -5.5 - 1.5 * e], b: C20, q: Q.mul(Q.axis([0.35, 0.25, 0.9], -1.5 * e), Q.axis([0, 1, 0], 0.5)), kind: 0, tone: [0.22, 0.04, 0.025] }; };
    let dt = 0;
    return {
      update(o) {
        dt = o.dt; fireball.sim.params.turbulence = params.turbulence;
        // In slow motion one solver step lasts exactly one 30 fps frame, so every frame sees the same step phase and the light does not pulse.
        if (step.h !== shot.fine.h && fireball.sim.time >= shot.fine.from) { step.h = shot.fine.h; step.acc = 0.2 * step.h; }
        for (let k = step.steps(o.dt); k--;) { fireball.step(step.h); embers.step(step.h); }
      },
      render({ target, sub }) {
        const adv = step.alpha * step.h, time = fireball.sim.time + adv, v = fireball.vol; v.params.fire = params.fire; v.params.extinction = (shot.look?.extinction || 3.2) * params.smoke;
        fireball.update(adv, sub % 3 === 0); if (wide) yard.write([thrown(time)]);
        yard.render({ view, target, distance, time, wet: params.wet, mist: params.mist, airlight: 0.12, lamps: shot.lamps ?? 7 });
        v.draw({ view, target, distance }); embers.render({ view, target, distance, advance: adv, streak: Math.max(dt, 0.007), gain: params.embers });
      },
      dispose() { fireball.destroy(); yard.destroy(); embers.destroy(); distance.destroy(); },
    };
  },
};
