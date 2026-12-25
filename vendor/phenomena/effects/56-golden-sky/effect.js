import { ease, track, clamp } from '../../core/math.js';
import { Atmosphere, CloudLayer, skyExposure } from '../../lib/env/index.js';
import { Cloudscape, growCumulus, thermals } from './cloudscape.js';
import { LakeTerrain, lakeWGSL, LAKE_FIELDS } from './lake.js';

const head = /* wgsl */`
#include <view>
#include <clouds>
#include <cloudscape>
@group(0) @binding(0) var<uniform> view: View;
// Stratified in time: every pixel walks the golden-ratio sequence over the sub-frames, so sixteen samples integrate like many more random ones.
fn jit(px: vec2u, k: u32) -> f32 { return fract(u2f(seedPixel(px, view.frame * 7u + k)) + 0.61803399 * f32(view.sub)); }
fn over(bg: vec3f, h: CloudscapeHit) -> vec3f { return bg * h.transmittance + h.radiance; }
fn withAir(c: vec3f, d: vec3f, t: f32, h: HazeHit) -> vec3f { let a = skyAerial(d, t); return (c * a.transmittance + a.inscatter * mix(0.25, 1.0, h.lit)) * h.transmittance + h.inscatter; }
`;
const flightShader = (U) => /* wgsl */`${head}
${U.wgsl}
@group(0) @binding(1) var<uniform> f: FlightU;
fn csOccluder(p: vec3f) -> f32 { return 1.0; }
@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  let ip = vec2u(in.pos.xy); let r = cameraRay(view, in.uv, vec2f(0.5)); let px = 2.0 * view.tanHalfFov / view.resolution.y;
  var c = skyColor(r.o, r.d); let ci = cloudCirrus(r.o, r.d); c = c * ci.transmittance + ci.radiance;
  let h = csMarch(r.o, r.d, 1e9, jit(ip, 1u), px, 1.0); let far = 60000.0; let hz = csHaze(r.o, r.d, mix(far, min(h.dist, far), 1.0 - h.transmittance), jit(ip, 2u), 28);
  let al = 1.0 - h.transmittance; let ae = skyAerial(r.d, min(h.dist, far)); c = c * h.transmittance + h.radiance * ae.transmittance + ae.inscatter * al * mix(0.3, 1.0, hz.lit); c = c * hz.transmittance + hz.inscatter;
  return vec4f(min(c * f.gain, vec3f(400.0)), 1.0);
}`;
const lakeShader = (U) => /* wgsl */`${head}
#include <materials>
${U.wgsl}
@group(0) @binding(1) var<uniform> lake: LakeU;
@group(0) @binding(2) var<storage, read> hf: array<f32>;
@group(0) @binding(3) var shadowT: texture_2d<f32>;
@group(0) @binding(4) var shadowS: sampler;
${lakeWGSL}
fn seen(o: vec3f, d: vec3f, px: f32, ip: vec2u, k: u32, q: f32) -> vec3f {
  var c: vec3f; var t = 1e9; let isl = traceIslet(o, d, 1e9, px); let tl = select(traceLand(o, d, 12.0, i32(f32(lake.steps) * q), jit(ip, k)), isl.t, isl.t > 0.0);
  if (isl.t > 0.0) { return isl.col; } if (tl > 0.0) { t = tl; c = shadeLand(o + d * tl, tl, jit(ip, k + 1u), px); }
  else { let a = lake.skyTurn; let ds = vec3f(cos(a) * d.x - sin(a) * d.y, sin(a) * d.x + cos(a) * d.y, d.z); c = skyColor(o, d) + skyStars(ds, px) * lake.stars; let ci = cloudCirrus(o, d); c = c * ci.transmittance + ci.radiance; }
  let h = csMarch(o, d, t, jit(ip, k + 2u), px, q); let al = 1.0 - h.transmittance; let hz = csHaze(o, d, mix(min(t, 50000.0), min(h.dist, 50000.0), al), jit(ip, k + 3u), i32(f32(lake.haze) * q));
  if (tl > 0.0) { let a = skyAerial(d, t); c = c * a.transmittance + a.inscatter * mix(0.2, 1.0, hz.lit); } let ae = skyAerial(d, min(h.dist, 50000.0));
  c = c * h.transmittance + h.radiance * ae.transmittance + ae.inscatter * al * mix(0.3, 1.0, hz.lit); return c * hz.transmittance + hz.inscatter;
}
@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  let ip = vec2u(in.pos.xy); let r = cameraRay(view, in.uv, vec2f(0.5)); let px = 2.0 * view.tanHalfFov / view.resolution.y; var c: vec3f;
  // the shoreline is where terrain meets y = 0: a downward ray sees water unless land or the islet stands in front of it
  if (r.d.y < 0.0) { let tw = -r.o.y / r.d.y; let isl = traceIslet(r.o, r.d, tw, px); let tl = traceLand(r.o, r.d, 12.0, lake.steps, jit(ip, 9u));
    if (isl.t > 0.0) { c = isl.col; } else if (tl > 0.0 && tl < tw) { c = withAir(shadeLand(r.o + r.d * tl, tl, jit(ip, 10u), px), r.d, tl, csHaze(r.o, r.d, tl, jit(ip, 11u), 12)); }
    else { let p = r.o + r.d * tw; let n = waterNormal(p, tw * px / max(sqrt(-r.d.y), 0.05), vec2f(jit(ip, 12u), jit(ip, 13u))); var d = reflect(r.d, n); d.y = abs(d.y) + 0.0006; d = normalize(d); let F = 0.02 + 0.98 * pow(1.0 - max(dot(-r.d, n), 0.0), 5.0);
      c = seen(p + vec3f(0.0, 0.05, 0.0), d, px * 1.5, ip, 20u, 0.7) * F + vec3f(0.0012, 0.0034, 0.0040) * dome(vec3f(0.0, 1.0, 0.0)) * (1.0 - F); let hz = csHaze(r.o, r.d, min(tw, 20000.0), jit(ip, 14u), 8); c = withAir(c, r.d, min(tw, 20000.0), hz); }
  } else { c = seen(r.o, r.d, px, ip, 30u, 1.0); }
  return vec4f(min(c * lake.gain, vec3f(400.0)), 1.0);
}`;

// ---- casting. Azimuth in degrees (180 = -Z), distance and size in km.
const polar = (az, d) => [Math.sin(az * Math.PI / 180) * d * 1000, Math.cos(az * Math.PI / 180) * d * 1000];
const SKY = [ // azimuth, distance, base, top, radius
  [181, 19, 1.6, 9.6, 4.6], [166, 24, 1.6, 7.4, 3.8], [152, 21, 1.6, 6.4, 3.4], [214, 24, 1.6, 6.8, 3.4], [226, 20, 1.6, 5.8, 3.0], [204, 36, 1.5, 5.2, 3.4], [194, 42, 1.5, 5.6, 3.2], [173, 40, 1.5, 7.2, 4], [240, 24, 1.6, 6, 3.4],
];
const CANYON = [ // x, z, base, top, radius
  [-3.2, -4.4, 1.0, 5.4, 2.1], [3.7, -5.6, 1.0, 6.6, 2.3], [-4.6, -9.8, 1.0, 7.4, 2.5], [4.6, -11.6, 1.0, 5.4, 2.4], [2.9, -18, 1.0, 5.6, 2.4], [-6.4, -16, 1.0, 5.2, 2.6], [7.4, -19, 1.0, 7.2, 3], [-7.0, -25, 1.0, 6.0, 2.8], [1.2, -33, 1.0, 5.6, 2.8], [10, -10, 1.0, 6.8, 2.8], [-10.5, -26, 1.0, 7, 3], [7.8, -2.4, 1.0, 5.6, 2.2],
];

export default {
  id: '56-golden-sky', number: 56, title: 'Golden Sky', category: 'Nature and atmosphere',
  summary: 'Towering cumulus grown from thermals, lit by a physical sunset: silver linings, shafts and a mirror lake.',
  techniques: ['Thermal-bud cumulus as a signed-distance volume', 'Volumetric sun, sky and bounce light', 'Physical atmosphere (Hillaire 2020)', 'Shadowed haze light shafts'],
  seed: 5,
  params: {
    sunShift: { label: 'Sun elevation offset (deg)', value: 0, min: -8, max: 25, help: 'Added to the shot\'s sun path.' },
    sigma: { label: 'Cloud density (1/km)', value: 42, min: 8, max: 120 },
    detail: { label: 'Billow detail', value: 1, min: 0, max: 1.5 },
    wisps: { label: 'Wispiness', value: 0.7, min: 0, max: 1 },
    silver: { label: 'Silver lining', value: 2, min: 0, max: 4 },
    ambient: { label: 'Sky fill', value: 0.85, min: 0, max: 2 },
    haze: { label: 'Haze (light shafts)', value: 1, min: 0, max: 4 },
    turbidity: { label: 'Turbidity', value: 1.8, min: 0.3, max: 6 },
    cirrus: { label: 'Cirrus', value: 0.32, min: 0, max: 1 },
    ripple: { label: 'Water ripple', value: 0.05, min: 0, max: 1 },
    snow: { label: 'Snow line (m)', value: 900, min: 0, max: 3000 },
  },
  quality: { preview: { steps: 150, land: 190, hazeSteps: 14 }, high: { subframes: 4, steps: 220, land: 170, hazeSteps: 22 }, cinematic: { subframes: 16, steps: 260, land: 190, hazeSteps: 26 } },
  post: { exposure: 0, bloom: 0.06, bloomRadius: 0.65, contrast: 1.22, saturation: 1.24, temperature: 0.2, ca: 0.0004, vignette: 0.25 },
  film: ['sunset', 'canyon'],
  shots: {
    sunset: { duration: 5, ev: (e) => 0.75 + 0.4 * clamp((1 - e) / 4), fill: (e) => [0.4, 0.75, 1.7].map((x) => x * 0.0032 * clamp(-e / 4)), post: (t) => ({ temperature: 0.42 - 0.4 * ease.inOut((t - 1.5) / 3), saturation: 1.3 }), sun: track([[0, [6.4, 193.6]], [0.24, [3.6, 198.2]], [0.41, [0.6, 200.5]], [0.60, [-1.15, 201.5]], [0.73, [-2.8, 202.5]], [0.88, [-5.8, 203.6]], [1, [-6.6, 204]]]), camera: (t, { u }) => ({ eye: [1 - 3 * ease.inOut(u), 3.2 + 0.5 * ease.inOut(u), 0], target: [-1250, 640 + 130 * ease.inOut(u), -6000], fov: 54 - 3 * ease.inOut(u), near: 1, far: 5e4 }) },
    canyon: { duration: 5, ev: () => 0.05, fill: () => [0.02, 0.06, 0.15], post: { contrast: 1.46, saturation: 1.36, temperature: 0.2, bloom: 0.12, halation: 0.02, bloomRadius: 0.75 }, shutter: 0.5, sun: () => [3.6, 187], camera: (t, { u }) => ({ eye: [track([[0, 700], [0.35, 250], [0.7, -500], [1, -900]])(u), 3300 + 260 * Math.sin(u * 2.6), 900 - 7400 * (0.6 * u + 0.4 * u * u)], target: [track([[0, 200], [0.4, -500], [0.75, -900], [1, -1500]])(u), 3350, -6300 - 7400 * (0.6 * u + 0.4 * u * u)], fov: 52, roll: track([[0, -7], [0.35, 6], [0.7, 9], [1, -2]])(u), near: 1, far: 1e5 }) },
  },
  async create({ gpu, view, params, shot, shotName, q, rng }) {
    const lakeShot = shotName === 'sunset', rnd = rng(3), eyeHeight = lakeShot ? 4 : 3400;
    const sky = new Atmosphere(gpu, { eyeHeight, sunAngle: lakeShot ? 0.4 : 0.65, turbidity: params.turbidity, aerialDistance: 60000 }), high = new CloudLayer(gpu, { cirrus: params.cirrus, windSpeed: [0, 0] });
    const space = lakeShot ? { lo: [-26000, 0, -50000], hi: [26000, 11000, 2000], size: [416, 88, 416], base: 1550, haze: 0.042, hazeHeight: 3000, hazeG: 0.78, mist: 0.12 } : { lo: [-13000, 0, -36000], hi: [13000, 8400, 3000], size: [352, 112, 528], base: -5000, deck: 1750, haze: 0.036, hazeHeight: 2600, hazeBase: 2000 };
    const cs = new Cloudscape(gpu, { ...space, steps: q.steps }), list = [];
    if (lakeShot) for (const [az, d, base, top, radius] of SKY) { const [x, z] = polar(az, d); list.push(...growCumulus(rnd, { x, z, base: base * 1000, top: top * 1000, radius: radius * 1000, lean: [700, 0], turrets: 9, minRadius: 280 })); }
    else for (const [x, z, base, top, radius] of CANYON) list.push(...growCumulus(rnd, { x: x * 1000, z: z * 1000, base: base * 1000, top: top * 1000, radius: radius * 1000, lean: [400 * (rnd() - 0.5), 0], minRadius: 170 }));
    const terrain = lakeShot && new LakeTerrain(gpu), U = lakeShot ? gpu.uniforms('LakeU', LAKE_FIELDS) : gpu.uniforms('FlightU', { gain: 'f32' }), draw = gpu.screen({ label: shotName, code: (lakeShot ? lakeShader : flightShader)(U) });
    const rt = rng(9), trees = Array.from({ length: 11 }, (_, i) => [(i / 10 - 0.5) * 30 + (rt() - 0.5) * 3 + (i > 5 ? 2 : -2), 0.8, -2 - 4 * rt(), 7 + 8 * rt() * (1 - Math.abs(i / 10 - 0.4))]); for (let i = trees.length; i < 16; i++) trees.push([0, 0, 0, 0]);
    let baked = false;
    return {
      async render({ target, t, time }) {
        const u = clamp(t / shot.duration), [el, az] = shot.sun(u), elevation = el + params.sunShift;
        sky.update({ sunElevation: elevation, sunAzimuth: az, turbidity: params.turbidity * (lakeShot ? 1.3 : 1.6) }); high.set({ cirrus: params.cirrus, offset: [6 + 3 * u * lakeShot, 14] });
        cs.set({ sigma: params.sigma, detail: params.detail, wisps: params.wisps, silver: params.silver, ambient: params.ambient, haze: space.haze * params.haze, fill: shot.fill(elevation), boil: lakeShot ? [900 * u, 1500 * u, 0] : [0, 0, 0] });
        if (lakeShot || !baked) { cs.setThermals(thermals(list, lakeShot ? { age: u, wind: [2600, 600], grow: 0.32 } : {})).bake(); baked = true; }
        cs.relight(sky.sunDir); terrain && terrain.relight(sky.sunDir); await gpu.sync();
        const gain = 2 ** (skyExposure(elevation) + shot.ev(elevation));
        if (lakeShot) U.set({ islet: [-49, 0, -135, 21], trees, cabin: [5, 1.4, 1], cabinGlow: [5, 2.3, 0.75].map((x) => x * 0.012 * clamp((0.5 - elevation) / 3)), snow: params.snow, ripple: params.ripple, waterTime: time, gain, stars: 0.07 * clamp((-3 - elevation) / 3), skyTurn: 0.05 * u, steps: q.land, haze: q.hazeSteps }); else U.set({ gain });
        const p = gpu.pass(target, { clear: [0, 0, 0, 1] }); draw.draw(p, { view, ...sky.binds, ...high.binds, ...cs.binds, ...(lakeShot ? { lake: U, ...terrain.binds } : { f: U }) }, 3); p.end();
      },
      dispose() { for (const o of [sky, high, cs, terrain, U]) o && o.destroy(); },
    };
  },
};
