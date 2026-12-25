import { FixedStep } from '../../../../core/runner.js';
import { GasSolver, VolumeRenderer } from '../../index.js';

export default {
  id: 'fluid3d-minimal', number: 0, title: 'Campfire', category: 'Library demo', summary: '', params: {},
  quality: { high: { subframes: 4 } }, post: { exposure: 0.5 },
  shots: { hero: { duration: 3, start: 2, camera: () => ({ eye: [0, 1.1, 4.2], target: [0, 1.05, 0], fov: 36 }) } },
  async create({ gpu }) {
    const sim = new GasSolver(gpu, {
      size: [144, 160, 144], voxel: 0.0165,                     // 2.4 x 2.6 x 2.4 m, floor at y = 0, centred on x = z = 0
      params: { vorticity: 3, turbulence: 2, turbulenceScale: 0.3, burnRate: 9, heat: 1500, soot: 0.5, expansion: 2, radiativeCooling: 1.5, cooling: 0.6 },
      hooks: { uniforms: { rate: 'f32' }, emitter: /* wgsl */`
        fn gasEmit(p: vec3f, g: ptr<function, Gas>, dt: f32) {
          let m = smoothstep(0.22, 0.12, length(p - vec3f(0.0, 0.06, 0.0)) + 0.08 * gnoise(p * 9.0 + sim.time * 2.0));
          (*g).fuel = max((*g).fuel, m * user.rate); (*g).temperature = max((*g).temperature, m * 900.0);
        }` },
    });
    sim.user.set({ rate: 0.8 });
    const vol = new VolumeRenderer(gpu, { size: sim.size, params: { extinction: 5, albedo: [0.6, 0.6, 0.6], fire: 5, fireRef: 1600, fireOpacity: 4, fireChroma: 1.3 } });
    vol.setLights([{ dir: [-1, 0.8, -0.6], color: [0.8, 1.1, 1.7] }]);
    const step = new FixedStep(1 / 60);
    return {
      update({ dt }) { for (let n = step.steps(dt); n--;) sim.step(step.h); },
      render({ target, view }) {
        gpu.pass(target, { clear: [0.002, 0.003, 0.005, 1] }).end();   // your scene goes here
        vol.update(sim.volume, { advance: step.alpha * step.h });
        vol.draw({ view, target });                                    // add depth: depthTex to be occluded by raster geometry
      },
      dispose() { sim.destroy(); vol.destroy(); },
    };
  },
};
