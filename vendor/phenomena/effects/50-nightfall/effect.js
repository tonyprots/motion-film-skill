import { V, ease, sstep, drift } from '../../core/math.js';
import { Terrain } from './terrain.js';
import { SkyCloth } from './sky-cloth.js';
import { NightRenderer } from './renderer.js';

const SEAM = 1.1, SUN = V.norm([0.062, 0.335, -1]), FIG = [0.60, 0, -2.05], TALL = 0.25;
// lake in front, a spit of rock for the figure, a broken range behind it
const SHAPE = /* wgsl */`
  let q = p + 0.5 * vec2f(gnoise(vec3f(p * 0.35, 1.0)), gnoise(vec3f(p * 0.35, 5.0)));
  let range = exp(-pow((p.y + 12.0) / 2.5, 2.0)); let w = 0.78 + 0.45 * gnoise(vec3f(p.x * 0.17 + 3.1, 2.2, 0.0)) + 0.30 * smoothstep(3.0, 9.0, abs(p.x - 1.0)) - 1.25 * exp(-pow(abs(p.x - 1.7 - 0.25 * gnoise(vec3f(p * 0.5, 2.0))) / 2.5, 4.0));
  var h = range * w * (0.75 + 2.6 * ridged(vec3f(q * 0.24, 8.3), 7)) - 0.42 + 0.10 * fbm(vec3f(p * 0.8, 3.0), 4) * range;
  h = max(h, 1.1 * smoothstep(11.0, 17.0, abs(p.x) + 0.55 * (p.y + 8.0)) * (0.5 + ridged(vec3f(q * 0.4, 4.0), 5)) - 0.3);
  let s = (p - vec2f(0.62, -2.12)) * vec2f(0.62, 1.7); let spit = 0.30 * exp(-dot(s, s) * 4.0) + 0.26 * exp(-dot((p - vec2f(1.7, -2.0)) * vec2f(0.8, 1.6), (p - vec2f(1.7, -2.0)) * vec2f(0.8, 1.6)) * 1.4) - 0.215 + 0.05 * fbm(vec3f(p * 5.0, 6.0), 5);
  return max(h, max(spit, -1.2));`;

// the wide view: still while the night hangs, rising once it falls
const wide = (t, from, over) => { const d = drift(t * 0.35, 2), k = ease.inOut((t - from) / over); return { eye: [0.2 + 0.02 * d[0], 0.19 + 0.55 * k, 0.55 + 0.25 * k], target: [0.75, 2.35 - 1.15 * k, -9], fov: 42, near: 0.1, far: 120 }; };

export default {
  id: '50-nightfall', number: 50, title: 'Nightfall', category: 'Experimental and impossible',
  summary: 'The night is a cloth with holes in it, hung in front of a morning. Somebody pulls the thread.',
  techniques: ['Two-panel XPBD cloth drawn aside and dropped nail by nail', 'Beer-Lambert transmission through stacked cloth: night is filtered daylight', 'Stars as pinholes bound to the simulation', 'Sub-frame shadow-map skylight', 'Stream-power erosion'],
  params: {
    gravity: { label: 'Gravity', value: 1.5, min: 0.3, max: 4, restart: true, help: 'Art-directed units: low values make the sky feel larger.' },
    breeze: { label: 'Dawn wind', value: 1, min: 0, max: 5 },
    across: { label: 'Nails let go within (s)', value: 1.4, min: 0.2, max: 8 },
    reach: { label: 'Drawn aside by', value: 5, min: 0, max: 10 },
    slit: { label: 'Seam opening', value: 0.16, min: 0, max: 0.5 },
    weave: { label: 'Cloth density', value: 1, min: 0.3, max: 2, help: 'Optical depth of one layer of night.' },
    stars: { label: 'Star brightness', value: 1.35, min: 0, max: 5 },
    ember: { label: 'Stars that stay lit', value: 2.2, min: 0, max: 5 },
    haze: { label: 'Mist', value: 1, min: 0, max: 4 },
    sheen: { label: 'Cloth sheen', value: 1, min: 0, max: 5 },
    ripples: { label: 'Lake ripples', value: 1, min: 0, max: 4 },
  },
  quality: { preview: { land: 1024, nu: 192, nv: 192, shadow: 1024, dirs: 5, stars: 30000, mirror: 0.4 }, high: { land: 2048, nu: 320, nv: 320, shadow: 2048, dirs: 4, stars: 70000, subframes: 6 }, cinematic: { land: 2048, nu: 512, nv: 512, shadow: 2048, dirs: 4, stars: 100000, subframes: 16 } },
  post: { exposure: -0.35, tonemap: 'aces', bloom: 0.05, bloomRadius: 0.6, vignette: 0.22, contrast: 1.12, saturation: 1.18, grain: 0.012 },
  film: ['seam', 'hero', 'after'],
  shots: {
    seam: { duration: 4, start: 0.5, tug: 1.3, drop: 2.0, sweep: 3.4, fall: 6, params: { reach: 2.6, haze: 0.35, weave: 0.85 }, post: (t) => ({ exposure: -0.2 - 0.4 * sstep(2.4, 3.8, t) }), camera: (t, { u }) => ({ eye: [0.2, 0.19, 0.55], target: V.lerp([1.35, 5.2, -17.2], [1.05, 6.35, -17.2], ease.inOut(u)), fov: 15 - 3 * ease.inOut(u), roll: -5 + 3 * u, near: 0.1, far: 120 }) },
    hero: { duration: 13, tug: 2.0, drop: 2.7, sweep: 2.8, fall: 5.0, post: (t) => ({ exposure: 0.2 - 0.55 * sstep(3.5, 9, t) }), camera: (t) => wide(t, 5.6, 5.5) },
    after: { duration: 4, start: 5.4, tug: 0.3, drop: 0.9, sweep: 2, fall: 3, hold: -0.3, params: { ember: 4.5, breeze: 0.55 }, post: { exposure: -0.3 }, camera: (t, { u }) => ({ eye: [-0.6 + 0.8 * u, 0.5, -3.4 - 0.4 * u], target: [-3.9 + 1.2 * u, 1.95, -14], fov: 32, near: 0.1, far: 120 }) },
  },
  async create({ gpu, params, q, view, shot, rng, width, height }) {
    const terrain = new Terrain(gpu, { shape: SHAPE, nx: q.land, nz: q.land / 2 });
    const cloth = new SkyCloth(gpu, { nu: q.nu, nv: q.nv, seam: SEAM, gravity: params.gravity, terrain });
    const R = new NightRenderer(gpu, { cloth, terrain, view, width, height, q, rng: rng(), sunDir: SUN, seam: SEAM });
    const H = await gpu.read(terrain.height), at = (x, z) => H[Math.round((z - terrain.min[1]) / (terrain.max[1] - terrain.min[1]) * (terrain.nz - 1)) * terrain.nx + Math.round((x - terrain.min[0]) / (terrain.max[0] - terrain.min[0]) * (terrain.nx - 1))];
    const fig = [FIG[0], at(FIG[0], FIG[2]), FIG[2]], knot = Math.round(cloth.o.grab / cloth.length * (q.nv - 1)) * q.nu, top = cloth.place(0, cloth.o.grab); await gpu.sync();
    return {
      async update({ dt, time }) { const T = { tug: shot.tug, drop: shot.drop, slit: params.slit, across: params.across, sweep: shot.sweep, fall: shot.fall, reach: params.reach, hold: shot.hold ?? 1.3 }; await cloth.advance(dt, T, params.breeze * (0.3 * sstep(shot.drop, shot.drop + 2, time) + 0.7 * sstep(shot.fall - 0.5, shot.fall + 1, time) - 0.9 * sstep(shot.fall + 3, shot.fall + 5, time))); },
      render({ target, sub, subCount, time }) {
        const pull = sstep(shot.tug - 0.5, shot.tug + 0.35, time), k = 1 - pull, hand = V.add(fig, V.mul([0.24 - 0.07 * k, 0.66 + 0.54 * k, -0.10 + 0.04 * k], TALL)), a = time - shot.drop, s = params.weave;
        R.render(target, sub, subCount, { time, sigma: V.mul(V.lerp([5.3, 4.6, 3.55], [3.5, 2.65, 1.6], sstep(-1.2, 3, a)), s), open: sstep(0.6, 5, a), figure: fig, figureH: TALL, hand, pull, stars: params.stars, ember: params.ember * sstep(0.5, 3, a), haze: params.haze * (1 - 0.6 * sstep(-0.5, 2, a)), sheen: params.sheen * (1 + 1.6 * sstep(3, 6, a)), breeze: params.ripples * (0.6 + 0.9 * sstep(1, 4, a)), wind: 0.12 + 0.88 * sstep(0.3, 2, a), threadLen: V.dist(hand, top), knot, thread: 0.8, cloud: 1 });
      },
      dispose() { cloth.dispose(); R.dispose(); terrain.destroy(); },
    };
  },
};
