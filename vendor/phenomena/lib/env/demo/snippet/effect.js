/** The README quick start as a runnable effect: one sphere on wet asphalt under a preset, plus a live sky with custom binding slots. */
import { createEnvironment, keyLight, Atmosphere, skyWGSL, skyExposure } from '../../index.js';
export default {
  id: 'env-snippet', number: 0, title: 'lib/env quick start', category: 'Library', summary: '', techniques: [], params: {}, quality: { high: { subframes: 4 } }, post: { bloom: 0.03 },
  shots: { preset: { duration: 2, camera: () => ({ eye: [0, 0.8, 3], target: [0, 0.4, 0], fov: 35 }) }, sky: { duration: 2, camera: () => ({ eye: [0, 2, 0], target: [0, 3, -10], fov: 70 }) } },
  async create({ gpu, view, shotName }) {
    if (shotName === 'sky') {
      const sky = new Atmosphere(gpu, { sunElevation: 9, sunAzimuth: 172 }).update();
      const draw = gpu.screen({ code: `#include <view>\n${skyWGSL(0, 1)}\n@group(0) @binding(0) var<uniform> view: View;
        @fragment fn fs(in: FsIn) -> @location(0) vec4f { let r = cameraRay(view, in.uv, vec2f(0.5)); return vec4f(skyColor(r.o, r.d) * ${(2 ** skyExposure(9)).toFixed(4)}, 1.0); }` });
      return { render({ target }) { draw.full({ view, ...sky.binds }, target); }, dispose() { sky.destroy(); } };
    }
    const env = createEnvironment(gpu, 'windowLoft', { rotation: 20 }), key = keyLight('windowLoft', { rotation: 20 });
    const draw = gpu.screen({ code: /* wgsl */`
      #include <view>
      #include <surface>
      #include <intersect>
      @group(0) @binding(0) var<uniform> view: View;
      @fragment fn fs(in: FsIn) -> @location(0) vec4f {
        let r = cameraRay(view, in.uv, vec2f(0.5)); let pixel = 2.0 * view.tanHalfFov / view.resolution.y;
        let hs = hitSphere(r.o, r.d, vec3f(0.0, 0.5, 0.0), 0.5); let hp = -r.o.y / r.d.y; let v = -r.d;
        if (hs.x < hs.y && hs.x > 0.0) { let p = r.o + r.d * hs.x; let n = (p - vec3f(0.0, 0.5, 0.0)) / 0.5; let s = matRustedSteel(p, n, matFootprint(hs.x, pixel, dot(n, v)), 0.5); return vec4f(surfaceEnv(s, v), 1.0); }
        if (hp > 0.0 && hp < 30.0) { let p = r.o + r.d * hp; var s = matAsphalt(p, vec3f(0.0, 1.0, 0.0), matFootprint(hp, pixel, v.y), 0.7); return vec4f(surfaceEnv(s, v), 1.0); }
        return vec4f(envSample(r.d, 1.5), 1.0); }` });
    console.log('[phx] key ' + JSON.stringify(key)); return { render({ target }) { draw.full({ view, ...env.binds }, target); }, dispose() { env.destroy(); } };
  },
};
