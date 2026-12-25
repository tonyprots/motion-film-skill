/** Second demo, written only against the README: a flight through the cloud layer, tumbling solid-textured objects, and numeric stress checks. */
import { Atmosphere, CloudLayer, EnvMap, bakeSky, createEnvironment, bakeStudio, bakeEquirect, skyExposure } from '../index.js';
import { ease } from '../../../core/math.js';

const log = (m) => console.log('[phx] ' + m);
async function test(gpu, code, binds, n) {
  const out = gpu.buffer(16 * n);
  gpu.kernel({ label: 'demo2-test', code: code + `\n@group(0) @binding(0) var<storage, read_write> outB: array<vec4f>;\n@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) i: vec3u) { outB[i.x] = test(i.x); }` }).run({ outB: out, ...binds }, n);
  const r = await gpu.read(out); out.destroy(); return Array.from({ length: n }, (_, i) => Array.from(r.slice(i * 4, i * 4 + 4)));
}
const E_UP = `#include <env>\nfn test(i: u32) -> vec4f { let n = array<vec3f, 3>(vec3f(0.0, 1.0, 0.0), normalize(vec3f(0.5, 0.3, 0.8)), normalize(vec3f(-0.8, 0.2, -0.5)))[i]; var s = pcg(i); var c = vec3f(0.0); for (var k = 0; k < 40000; k++) { let e = envImportance(rand2(&s)); c += e.radiance * max(dot(e.dir, n), 0.0) / e.pdf; } return vec4f(c / 40000.0, envIrradiance(n).g); }`;

async function checks(gpu) {
  for (const [name, size, width] of [['goldenHour', [2048, 1024], 2048], ['goldenHour', [2048, 1024], 512], ['goldenHour', [512, 256], 512], ['nightCity', [2048, 1024], 2048], ['nightCity', [2048, 1024], 512], ['nightCity', [2048, 1024], 256]]) {
    const env = createEnvironment(gpu, name, { size, width, importance: Math.min(width, 512) }); const r = await test(gpu, E_UP, env.binds, 3);
    log(`${name} bake ${size[0]} map ${width}: E (importance|SH) ${r.map((x) => x[1].toFixed(3) + '|' + x[3].toFixed(3)).join('  ')}`); env.destroy();
  }
  // slow sun motion through a per-frame small map with the sun baked in: irradiance must vary smoothly
  const sky = new Atmosphere(gpu), raw = gpu.texture({ size: [512, 256], format: 'rgba16float', mips: true }), env = new EnvMap(gpu, null, { width: 512, mips: 5, samples: 64, importance: 256 }), v = [];
  for (let i = 0; i < 24; i++) { sky.update({ sunElevation: 20 + i * 0.05, sunAzimuth: 30 + i * 0.05 }); bakeSky(gpu, sky, null, { samples: 1, tex: raw }); env.update(raw); v.push((await test(gpu, E_UP, env.binds, 1))[0][3]); }
  const d = v.slice(1).map((x, i) => x / v[i] - 1); log(`moving sun, 512 map: E_up min ${Math.min(...v).toFixed(3)} max ${Math.max(...v).toFixed(3)}, largest frame-to-frame jump ${(100 * Math.max(...d.map(Math.abs))).toFixed(2)}%  (sun should give ${(sky.sunLight(2).irradiance[1] * sky.sunDir[1]).toFixed(3)} + sky)`);
  // reuse of one context: many small bakes of different code and rigs in one submission
  for (const c of [0.25, 0.5]) { const t = bakeEquirect(gpu, { code: `fn radiance(d: vec3f) -> vec3f { return vec3f(${c}); }`, size: [64, 32] }); const e = new EnvMap(gpu, t, { width: 64, mips: 4, importance: 64 }); const r = await test(gpu, E_UP, e.binds, 1); log(`constant ${c}: E/pi ${(r[0][0] / Math.PI).toFixed(4)} SH ${(r[0][3] / Math.PI).toFixed(4)}`); e.destroy(); t.destroy(); }
  sky.destroy(); raw.destroy(); env.destroy();
}

export default {
  id: 'env-demo2', number: 0, title: 'lib/env: flight and tumble', category: 'Library', summary: '', techniques: [],
  params: { coverage: { label: 'Coverage', value: 0.45, min: 0, max: 1 }, sun: { label: 'Sun elevation', value: 14, min: -10, max: 60 }, az: { label: 'Sun azimuth', value: 120, min: 0, max: 360 }, type: { label: 'Cloud type', value: 0.6, min: 0, max: 1 } },
  quality: { preview: { cloudSteps: 48 }, high: { subframes: 4, cloudSteps: 96 }, cinematic: { subframes: 12, cloudSteps: 96 } },
  post: { exposure: 0.5, bloom: 0.03, contrast: 1.06 }, film: ['flight', 'ground', 'tumble'],
  shots: {
    flight: { duration: 8, camera: (t, { u }) => ({ eye: [-300 * t, 3300 + 500 * ease.inOut(u), -900 * t], target: [-300 * t - 3000, 2900 + 200 * u, -900 * t - 9000], fov: 48, near: 1, far: 1e5 }) },
    ground: { duration: 6, params: { coverage: 0.4, sun: 28, az: 60 }, camera: (t, { u }) => ({ eye: [0, 2, 0], target: [2200 - 500 * u, 3300, -9000], fov: 55, near: 1, far: 1e5 }) },
    tumble: { duration: 6, timeScale: 0.4, params: { coverage: 0.3, sun: 9, az: 155 }, camera: (t, { u }) => ({ eye: [2.6 - 1.2 * u, 1.05, 3.7], target: [0, 0.62, 0], fov: 32, focus: 4.4, aperture: 0.01 }) },
    check: { duration: 1, camera: () => ({ eye: [0, 1, 4], target: [0, 0, 0], fov: 30 }) },
  },
  async create({ gpu, view, params, shotName, q }) {
    if (shotName === 'check') { await checks(gpu); const S = gpu.screen({ code: '@fragment fn fs(in: FsIn) -> @location(0) vec4f { return vec4f(0.1); }' }); return { render({ target }) { S.full({}, target); } }; }
    const air = shotName === 'flight', sky = new Atmosphere(gpu, { sunElevation: params.sun, sunAzimuth: params.az, turbidity: 1.3, eyeHeight: air ? 3300 : 2 }).update();
    const clouds = new CloudLayer(gpu, { coverage: params.coverage, type: params.type, steps: q.cloudSteps }), gain = 2 ** skyExposure(params.sun);
    if (shotName !== 'tumble') {
      const draw = gpu.screen({ code: /* wgsl */`
        #include <view>
        #include <clouds>
        #include <hash>
        @group(0) @binding(0) var<uniform> view: View;
        @fragment fn fs(in: FsIn) -> @location(0) vec4f { var s = seedPixel(vec2u(in.pos.xy), view.seed); let r = cameraRay(view, in.uv, vec2f(0.5)); return vec4f(cloudSky(r.o, r.d, rand(&s)) * ${gain.toFixed(4)}, 1.0); }` });
      return { render({ target, time }) { clouds.set({ coverage: params.coverage, type: params.type }, time); draw.full({ view, ...sky.binds, ...clouds.binds }, target); }, dispose() { sky.destroy(); clouds.destroy(); } };
    }
    return null;
  },
};
