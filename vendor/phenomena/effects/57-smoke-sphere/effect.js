import { ease } from '../../core/math.js';
import { FixedStep } from '../../core/runner.js';
import { Tunnel } from './tunnel.js';
import { SheetRenderer } from './sheets.js';
import { createScene, BALL, FLOOR } from './scene.js';

const KEY = [0.2, 0.56, -0.62], H = 1 / 120;
export default {
  id: '57-smoke-sphere', number: 57, title: 'Smoke Around a Sphere', category: 'Fluids', seed: 1,
  summary: 'Sheets of smoke in a wind tunnel split on a chrome sphere, peel off its shoulders and roll up into vortices.',
  techniques: ['Multigrid incompressible flow', 'Transported inlet coordinates', 'Prefiltered label-space sheets', 'Multiple scattering', 'Ray traced chrome'],
  params: {
    density: { label: 'Smoke density', value: 1, min: 0.1, max: 3 },
    speed: { label: 'Wind speed (m/s)', value: 1, min: 0.3, max: 1.6, restart: true },
    gust: { label: 'Inlet unsteadiness', value: 0.03, min: 0, max: 0.2, restart: true },
    spacing: { label: 'Sheet spacing (mm)', value: 21, min: 8, max: 40 },
    thickness: { label: 'Sheet thickness (fraction)', value: 0.045, min: 0.03, max: 0.4 },
    strands: { label: 'Threads around each sheet', value: 44, min: 4, max: 90, step: 1 },
    strandDepth: { label: 'Thread contrast', value: 0.85, min: 0, max: 1 },
    front: { label: 'Smoke on the near side', value: 0.2, min: 0, max: 1, help: 'The rake is thinner on the camera side so the sphere stays readable.' },
    linger: { label: 'Smoke lifetime in the wake (s)', value: 0.45, min: 0.1, max: 3 },
    excite: { label: 'Shear layer excitation (m/s2)', value: 4, min: 0, max: 10 },
    exciteHz: { label: 'Excitation frequency (Hz)', value: 4.5, min: 1, max: 14 },
    viscosity: { label: 'Flow smoothness', value: 1, min: 0, max: 1, restart: true },
    lamp: { label: 'Amber lamp', value: 1, min: 0, max: 3 },
  },
  quality: { preview: { grid: [192, 80, 80], cubic: false, stepScale: 1 }, high: { subframes: 4, grid: [448, 192, 192] }, cinematic: { subframes: 16, grid: [448, 192, 192] } },
  post: { exposure: 0.3, bloom: 0.035, vignette: 0.2, contrast: 1.1, grain: 0.006, ca: 0.0008 },
  film: ['hero', 'upstream'],
  shots: {
    hero: { duration: 4.6, start: 6, prerollDt: H, timeScale: 0.32, lamp: [0.86, -0.17, -0.42], camera: (t, { u }) => { const e = ease.inOut(u); return { eye: [-0.04 + 0.14 * e, 0.05, 0.98 - 0.08 * e], target: [0.15 + 0.05 * e, 0, 0], fov: 26, focus: 0.93, aperture: 0.0022 }; } },
    upstream: { duration: 4.4, start: 7, prerollDt: H, timeScale: 0.3, lampGain: 1.8, lamp: [0.95, -0.12, 0.36], camera: (t, { u }) => { const e = ease.inOut(u); return { eye: [-0.45 + 0.17 * e, 0.09 + 0.035 * e, 0.27 + 0.2 * e], target: [0.09 + 0.02 * e, 0.012, 0], fov: 32, focus: 0.45, aperture: 0.0013 }; } },
  },
  async create({ gpu, params, q, view, width, height, shot }) {
    const size = q.grid, voxel = 0.6 / size[1];
    const tunnel = new Tunnel(gpu, { size, voxel, inlet: -0.4, floor: FLOOR, speed: params.speed, seedRadius: 0.09, gust: params.gust, uniforms: { excite: 'f32', exciteHz: 'f32' }, params: { maccormackVel: 1 - params.viscosity },
      // A loudspeaker behind the skin: a weak pulse at the shoulder makes the shear layer roll up in regular rings, slightly skewed so they break in three dimensions.
      force: `let d = length(p) - ${BALL[3]}; let m = exp(-pow(d / 0.018, 2.0)) * smoothstep(-0.02, 0.01, p.x) * smoothstep(0.07, 0.03, p.x); if (m < 0.01) { return vec3f(0.0); }
        let th = atan2(p.z, p.y); let ph = sim.time * user.exciteHz * 6.2831853; return normalize(p) * m * user.excite * (sin(ph + 0.8 * sin(th + sim.time * 1.1)) + 0.5 * sin(ph * 0.5 + th + 1.0) + 0.6 * sin(sim.time * 6.2831853 * 1.05) * cos(th));`,
      obstacle: `return length(p - vec3f(${BALL.slice(0, 3)})) - ${BALL[3]};` });
    const sheets = new SheetRenderer(gpu, { size: tunnel.size, params: { albedo: [0.98, 0.98, 0.98], g1: 0.72, g2: -0.15, lobe: 0.35, octaves: 3, bounces: 2, shadowScale: 3, skyTop: [0.008, 0.011, 0.016], skyHorizon: [0.004, 0.005, 0.008], skyBottom: [0.003, 0.004, 0.006], cubic: q.cubic ?? true, stepScale: q.stepScale ?? 0.6, edgeFade: 3 } }), vol = sheets.vol;
    const scene = createScene(gpu, vol), dist = gpu.texture({ label: 'distance', size: [width, height], format: 'rgba16float' }), step = new FixedStep(H);
    return {
      update({ dt }) { for (let n = step.steps(dt); n--;) { tunnel.sim.user.set({ excite: params.excite, exciteHz: params.exciteHz }); tunnel.step(H); } },
      render({ target }) {
        const p = params, keyColor = [6.8, 8.6, 11.2], lampColor = [1.0, 0.42, 0.12].map((x) => x * p.lamp * (shot.lampGain ?? 1));
        vol.params.extinction = 85 * p.density; sheets.set({ spacing: p.spacing / 1000, thickness: p.thickness, count: 3, strands: p.strands, strandDepth: p.strandDepth, front: p.front, speed: p.speed, now: tunnel.sim.time + step.alpha * H + 2, linger: p.linger });
        vol.setLights([{ pos: KEY, color: keyColor.map((x) => x * 1.05), radius: 0.15 }, { pos: shot.lamp, color: lampColor, radius: 0.1 }]);
        scene.uniforms.set({ ball: BALL, keyColor, lamp: shot.lamp, lampColor });
        vol.update(tunnel.volume, { advance: step.alpha * H }); scene.draw({ view }, [target, dist]); vol.draw({ view, target, distance: dist });
      },
      dispose() { tunnel.destroy(); sheets.destroy(); scene.destroy(); dist.destroy(); },
    };
  },
};
