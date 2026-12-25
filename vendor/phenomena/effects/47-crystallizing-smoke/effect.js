import { V, orbit, ease } from '../../core/math.js';
import { FixedStep } from '../../core/runner.js';
import { VolumeRenderer } from '../../lib/fluid3d/index.js';
import { FreezingGas } from './freeze.js';
import { growCrystals, CrystalSet } from './crystals.js';
import { buildSolid, FrozenSolid } from './solid.js';
import { SCENE_FIELDS, sceneWgsl } from './scene.js';

const H = 1 / 60, SOURCE = [0, 0.03, 0];
// Light panels, all outside the frame: warm key behind right, cool strip behind left, cool overhead, weak front fill.
const PANELS = [{ pos: [3.3, 1.5, -2.0], half: [0.55, 1.2], gain: 34, warm: true }, { pos: [-3.2, 1.0, -0.6], half: [0.25, 1.4], gain: 14 }, { pos: [-0.3, 3.2, 0.3], half: [0.9, 0.5], gain: 0.9 }, { pos: [-2.2, 1.6, 2.6], half: [0.35, 0.9], gain: 0.5 }];
// A rising sheet of smoke sheds alternating vortices, the way a slow plume breaks; they climb, widen and wind the sheet into scrolls.
const SHED = 7;
const vortices = (t, o) => Array.from({ length: SHED }, (_, i) => { const a = t - o.first - i * o.every, side = i % 2 ? -1 : 1; if (a <= 0) return [0, -9, 0.1, 0]; const R = 0.04 + o.widen * a; return [side * R * o.offset, 0.1 + o.climb * a, R, side * o.swirl * Math.min(1, a / 0.5)]; });
const hooks = {
  uniforms: { source: 'vec4f', heat: 'f32', speed: 'f32', grip: 'f32', width: 'f32', vortex: `vec4f[${SHED}]`, climb: 'f32' },
  // A thin slot across z with strands of uneven density: the sheet that shears into veils.
  emitter: /* wgsl */`fn gasEmit(p: vec3f, g: ptr<function, Gas>, dt: f32) { let q = p - user.source.xyz; let d = max(length(q.xy) / user.source.w, abs(q.z) / (user.width * 0.5)); let m = smoothstep(1.0, 0.7, d); if (m <= 0.0) { return; }
    let t = sim.time; let strand = 0.5 + 0.5 * sin(q.z * 110.0 + 3.0 * gnoise(vec3f(t * 0.8, q.z * 7.0, 2.0))); let rho = (0.25 + 0.9 * strand * strand) * (0.8 + 0.4 * gnoise(vec3f(t * 1.3, q.z * 12.0, 9.0)));
    (*g).density = mix((*g).density, rho, m); (*g).temperature = mix((*g).temperature, user.heat, m); (*g).velocity = mix((*g).velocity, vec3f(0.1 * gnoise(vec3f(t * 1.1, q.z * 5.0, 0.0)), user.speed, 0.08 * gnoise(vec3f(q.z * 6.0, t * 0.9, 4.0))), m); }`,
  // The gas is nudged towards the swirl of the vortices; the roll-up itself, and everything finer, is left to the solver.
  force: /* wgsl */`fn gasForce(p: vec3f, g: Gas) -> vec3f { let x = p.xy - vec2f(0.25 * p.z, 0.12 * p.z) - 0.03 * vec2f(sin(p.z * 9.0 + sim.time * 0.4), cos(p.z * 8.0)); var want = vec2f(0.0); var w = 0.0;
    for (var i = 0; i < ${SHED}; i++) { let v = user.vortex[i]; let r = (x - v.xy) / v.z; let s = dot(r, r); let k = exp(0.5 - 0.5 * s); want += vec2f(r.y, -r.x) * v.w * k; let a = smoothstep(6.0, 0.8, s) * step(0.001, abs(v.w)); want.y += user.climb * a * (1.0 - w); w = max(w, a); }
    let stem = exp(-x.x * x.x / 0.006) * smoothstep(0.95, 0.7, x.y); want.y += user.speed * stem * (1.0 - w); w = max(w, stem);
    return (vec3f(want, g.velocity.z * 0.6) - g.velocity) * user.grip * min(w, 1.0); }`,
};
const SMOKE = { heat: 3, speed: 0.4, grip: 6, turbulence: 0.25, vorticity: 0.8, first: 0.4, every: 1.3, climb: 0.22, widen: 0.034, offset: 1.0, swirl: 0.42 };

export default {
  id: '47-crystallizing-smoke', number: 47, title: 'Smoke Crystallizing into Solid', category: 'Surreal and impossible',
  summary: 'A curl of simulated smoke freezes from within: a front runs along the gas and leaves clear faceted glass exactly where the smoke hung.',
  techniques: ['3D gas simulation', 'Eikonal crystallisation front', 'Surface nets + quadric simplification into facets', 'Ray-traced nested dielectrics', 'Volumetric scattering inside glass'],
  params: {
    smoke: { label: 'Smoke opacity', value: 1, min: 0.1, max: 3 },
    frontSpeed: { label: 'Front speed (m/s)', value: 0.62, min: 0.2, max: 2, restart: true },
    size: { label: 'Crystal length (mm)', value: 115, min: 30, max: 220, restart: true },
    count: { label: 'Crystal seeds (thousands)', value: 0.9, min: 0, max: 5, step: 0.05, restart: true },
    facets: { label: 'Facets (thousands)', value: 7, min: 0.5, max: 20, restart: true },
    order: { label: 'Alignment', value: 0.85, min: 0, max: 1, restart: true },
    ior: { label: 'Refractive index', value: 1.53, min: 1.2, max: 2.4 },
    dispersion: { label: 'Dispersion', value: 0.012, min: 0, max: 0.1 },
    milk: { label: 'Smoke left in the glass', value: 160, min: 0, max: 500 },
    key: { label: 'Warm backlight', value: 1, min: 0, max: 3 },
    rim: { label: 'Cool rim light', value: 1, min: 0, max: 3 },
  },
  quality: { preview: { voxel: 1 / 104, countScale: 1, paths: 10, stepScale: 1.4 }, high: { voxel: 1 / 144, countScale: 1, paths: 14, stepScale: 1, subframes: 3 }, cinematic: { voxel: 1 / 176, countScale: 1, paths: 18, stepScale: 0.8, subframes: 18 } },
  post: { exposure: 0.55, bloom: 0.06, bloomRadius: 0.5, vignette: 0.25, contrast: 1.15, saturation: 1.2, grain: 0.014 },
  film: ['hero', 'macro', 'light'],
  shots: {
    hero: { duration: 5.4, develop: 2.4, lead: 0.9, rate: 0.25, camera: (t, { u }) => ({ eye: orbit([0, 0.61, 0], 3.35 - 0.2 * ease.inOut(u), 15 - 18 * ease.inOut(u), 3), target: [0, 0.61, 0], fov: 27, aperture: 0.004 }) },
    macro: { post: { exposure: 0.25 }, duration: 4.6, develop: 2.54, lead: 0.5, rate: 0.12, front: 0.26, freeze: 5, camera: (t, { u }) => ({ eye: orbit([-0.02, 0.36 + 0.14 * ease.inOut(u), 0.05], 1.05, 22 - 16 * u, 4), target: [-0.02, 0.36 + 0.14 * ease.inOut(u), 0.05], fov: 26, aperture: 0.006, focus: 0.95 }) },
    // the finished sculpture: a warm light climbs behind it and passes overhead
    light: { params: { milk: 85 }, post: { exposure: 0.95 }, duration: 4, develop: 2.625, lead: -8, rate: 0.25, key: (t) => { const a = 0.15 + 1.75 * ease.inOut(t / 4); return { pos: [3.6 * Math.cos(a), 0.6 + 3.3 * Math.sin(a), -2.2], gain: 0.05 + 1.25 * ease.inOut(t / 2) }; }, camera: (t, { u }) => ({ eye: orbit([0, 0.63, 0], 2.8, -34 + 34 * ease.inOut(u), 2.5), target: [0, 0.63, 0], fov: 30, aperture: 0.004 }) },
  },
  async create(ctx) {
    const { gpu, params, q, view, shot, rng } = ctx, vx = q.voxel, dims = [1.7, 1.45, 0.64], smoke = { ...SMOKE, ...shot.smoke }, size = dims.map((s) => Math.ceil(s / vx / 16) * 16);
    const gas = new FreezingGas(gpu, { front: { speed: (shot.front ?? params.frontSpeed) / shot.rate, threshold: 0.012, grain: 0.05, seed: [...SOURCE, 0.06] },
      gas: { size, voxel: vx, min: [-0.85, 0, -size[2] * vx / 2], open: { '-y': false }, label: 'smoke', hooks, params: { buoyancy: 1, weight: 0, vorticity: smoke.vorticity, turbulence: smoke.turbulence, turbulenceScale: 0.11, turbulenceSpeed: 0.5, turbulenceMask: 6, cooling: 0.5, dissipation: 0.12, ignition: 1e9, cycles: 2 } } });
    gas.sim.user.set({ source: [...SOURCE, 0.026], heat: smoke.heat, speed: smoke.speed, grip: smoke.grip, width: 0.3, climb: smoke.climb }); const stir = () => gas.sim.user.set({ vortex: vortices(gas.sim.time, smoke) });
    const run = async (n) => { for (let i = 0; i < n; i++) { stir(); gas.step(H); if (i % 6 === 5) await gpu.sync(); } };
    await run(Math.round(shot.develop / H)); if (shot.lead > 0) { gas.mark(); await run(Math.round(shot.lead * shot.rate / H)); } gas.ignite(); await run(Math.round((shot.freeze ?? 5) * shot.rate / H));
    const cells = await gas.cells(), body = buildSolid(cells, { min: gas.sim.min, h: gas.sim.h, size: gas.sim.size, triangles: Math.round(params.facets * 1000) }), grown = growCrystals(cells, { min: gas.sim.min, h: gas.sim.h, size: gas.sim.size, rng: rng(3), count: Math.round(params.count * 1000 * q.countScale), length: params.size / 1000, aspect: 0.17, grain: 0.1, order: params.order, lean: 0.3, points: 1, clump: 0.45, surface: body.distance, growTime: 0.5 * shot.rate, threshold: 0.045 });
    const crystals = new CrystalSet(gpu, grown), solid = new FrozenSolid(gpu, body);
    const vol = new VolumeRenderer(gpu, { size: gas.sim.size, label: 'smokeVol', hooks: { uniforms: { solid: 'f32', now: 'f32' }, binds: { frozenField: gas.frozen }, resources: '@group(2) @binding(0) var frozenField: texture_3d<f32>;',
      material: /* wgsl */`fn volMaterial(p: vec3f, s: vec4f) -> Medium { var m = volDefaultMaterial(s); if (volUser.solid > 0.0) { let i = vec3i((p - vol.boxMin) / vol.voxel); let f = textureLoad(frozenField, clamp(i, vec3i(0), vec3i(vol.size) - 1), 0); let k = volUser.solid * min(f.x * 3.0, 1.0) * smoothstep(0.0, 0.12, volUser.now - f.y); m.extinction += k; m.scatter += k * vec3f(0.95, 0.97, 0.98); } return m; }` },
      params: { albedo: [0.96, 0.97, 0.98], g1: 0.72, g2: -0.15, lobe: 0.25, octaves: 3, bounces: 2, shadowScale: 1.6, edgeFade: 18, skyTop: [0.02, 0.03, 0.036], skyHorizon: [0.012, 0.02, 0.024], skyBottom: [0.003, 0.004, 0.005], cubic: q.cubic ?? true, stepScale: q.stepScale } });
    const U = gpu.uniforms('Scene', SCENE_FIELDS), draw = gpu.screen({ label: 'crystal-smoke', code: sceneWgsl({ volume: vol.wgsl({ group: 1 }), crystals: crystals.wgsl(0, 2), solid: solid.wgsl(0, 5), U }) }), clock = new FixedStep(H, 64);
    if (shot.lead > 0) gas.replay(); else gas.recording = false;
    let now = -shot.lead * shot.rate;
    return {
      update({ dt }) { now += dt * shot.rate; for (let n = clock.steps(dt * shot.rate); n--;) { stir(); gas.step(H); } },
      render({ target, sub, subCount, t }) {
        const moving = shot.key?.(t), panels = moving ? [{ ...PANELS[0], ...moving, gain: PANELS[0].gain * moving.gain }, ...PANELS.slice(1)] : PANELS;
        const key = [1.0, 0.67, 0.4].map((c) => c * params.key), cool = [0.42, 0.72, 1.0].map((c) => c * params.rim); vol.params.extinction = params.smoke * 30;
        vol.setLights([{ pos: panels[0].pos, color: key.map((c) => c * 125 * (moving?.gain ?? 1)), radius: 0.5 }, { pos: panels[1].pos, color: cool.map((c) => c * 26), radius: 0.5 }]);
        vol.user.set({ solid: 22, now }); vol.update(gas.sim.volume, { advance: clock.acc }); vol.user.set({ solid: 0, now });
        // dispersion: each sub-frame carries one of three spectral bands that sum to white
        const b = subCount >= 3 ? sub % 3 : -1, per = b < 0 ? 0 : Math.floor((subCount - b + 2) / 3); crystals.update({ now, ior: params.ior }); solid.update({ now });
        U.set({ panelPos: panels.map((p) => [...p.pos, p.half[0]]), panelU: panels.map((p) => [...V.norm(V.cross([0, 1, 0], V.sub([0, 0.6, 0], p.pos))), p.half[1]]), panelColor: panels.map((p) => [...(p.warm ? key : cool).map((c) => c * p.gain), 0]),
          backdrop: [0.012, 0.022, 0.03], wallZ: -3, floorY: 0, sigma: 3, tint: [0.5, 0.14, 0.1], milk: params.milk, frost: 60, veil: 2.4 / shot.rate, paths: q.paths, spectral: params.ior + (b < 0 ? 0 : (b - 1) * params.dispersion), bands: b < 0 ? [1, 1, 1] : [[2, 0.5, 0.5], [0.5, 2, 0.5], [0.5, 0.5, 2]][b].map((x) => x * subCount / (3 * per)) });
        draw.full({ view, sc: U, ...crystals.binds, ...solid.binds, ...vol.binds }, target);
      },
      dispose() { gas.destroy(); vol.destroy(); crystals.destroy(); solid.destroy(); U.destroy(); },
    };
  },
};
