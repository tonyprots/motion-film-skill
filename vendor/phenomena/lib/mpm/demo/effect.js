/** lib/mpm demo: sand column collapse, gel impact, snowball impact and a line-up of every material model. */
import { orbit, track, ease } from '../../../core/math.js';
import { MPM, materials, GrainRenderer, SurfaceVolume, quartzSandWGSL } from '../index.js';
import { jellyShader } from './jelly.js';
import { lavaShader } from './lava.js';

/* ---------- scenery shared by collider and renderer ---------- */
const STONE = [0.29, 0.052, 0.13], STONE_R = 0.062;
const slate = /* wgsl */`
fn slateMat(p: vec3f, tint: vec3f) -> PropMat { let a = fbm(p * 5.0 + 3.0, 5); let b = fbm(p * 90.0, 5); let c = fbm(vec3f(p.x * 14.0, 2.0, p.z * 160.0 + 6.0 * a), 4); let s = worley(p * 260.0); let fl = smoothstep(0.35, 0.1, s.x) * step(0.8, s.z);
  return PropMat(tint * (0.8 + 0.5 * a + 0.55 * b + 0.25 * c + 1.2 * fl), clamp(0.8 + 0.3 * b - 0.3 * fl, 0.45, 0.95), 0.0); }`;
const backdrop = (warm, lift) => /* wgsl */`
fn skyRadiance(d: vec3f) -> vec3f { let k = max(dot(d, normalize(vec3f(-0.75, 0.5, -0.55))), 0.0); let h = mix(vec3f(0.022, 0.021, 0.022), vec3f(0.115, 0.13, 0.155), smoothstep(-0.02, 0.8, d.y)); return (h + ${warm} * (0.035 * pow(k, 3.0) + 0.06 * pow(k, 12.0))) * ${lift}; }`;

const scenes = {
  /* ------------------------------------------------ sand */
  async sand(ctx) {
    const { gpu, q, params } = ctx, dx = q.sandDx, R = 0.15, H = 0.44;
    const sim = new MPM(gpu, { bounds: { min: [-0.62, 0, -0.62], max: [0.62, 0.5, 0.62] }, dx, capacity: Math.ceil(Math.PI * R * R * H / dx ** 3 * 8 * 1.03), materials: { sand: materials.sand({ friction: params.friction, E: 3e5 }) }, walls: { floor: { friction: 0.55 }, sides: { mode: 'separate', friction: 0.4 } },
      collider: { wgsl: `fn colliderSDF(p: vec3f) -> f32 { return length(p - vec3f(${STONE})) - ${STONE_R}; }`, friction: 0.45 } });
    await sim.add({ sdf: `sdCylinder(p - vec3f(0.0, ${H / 2}, 0.0), ${R}, ${H / 2})`, min: [-R, 0, -R], max: [R, H, R], material: 'sand', color: `mix(vec3f(1.0, 0.92, 0.82), vec3f(0.60, 0.43, 0.32), smoothstep(-0.12, 0.12, sin(p.y * 71.0 + 2.2 * gnoise(p * 7.0)) - 0.35))` });
    const grains = new GrainRenderer(gpu, { width: ctx.width, height: ctx.height, capacity: sim.capacity, grainWGSL: quartzSandWGSL, skyWGSL: backdrop('vec3f(1.0, 0.72, 0.48)', 1), skyPerPass: q.sky, sunSize: q.sunSize,
      props: { wgsl: slate + /* wgsl */`
        fn stone(p: vec3f) -> f32 { return length(p - vec3f(${STONE})) - ${STONE_R}; }
        fn propSDF(p: vec3f) -> f32 { return min(p.y, stone(p)); }
        fn propMaterial(p: vec3f, n: vec3f) -> PropMat { if (stone(p) < 0.0008) { let c = worley(p * 420.0); let v = fbm(p * 30.0, 5); let k = fract(c.z * 7.31); var a = mix(vec3f(0.30, 0.29, 0.28), vec3f(0.17, 0.165, 0.17), k); if (k > 0.72) { a = vec3f(0.035); } if (k < 0.14) { a = vec3f(0.36, 0.25, 0.20); } return PropMat(a * (0.85 + 0.5 * v), clamp(0.5 + 0.3 * k, 0.3, 0.9), 0.0); } var m = slateMat(p, vec3f(0.034, 0.032, 0.033)); return m; }
        fn propShadowSDF(p: vec3f) -> f32 { return stone(p); }`, maxDist: 30 } });
    return { sim, render: (o) => grains.render(o.target, { ...o, sim, center: [0, 0.14, 0], extent: 0.62, sunDir: [-0.72, 0.52, -0.42], sunColor: [9.5, 7.6, 5.6], sunAngle: 1.2, bounce: [0.07, 0.052, 0.036], skyIntensity: 1.7, spread: sim.spacing * 1.2, fog: [1.9, 4.5], perParticle: q.grains, sizeVariation: 0.6 }), destroy: () => grains.destroy() };
  },
  /* ------------------------------------------------ snow */
  async snow(ctx) {
    const { gpu, q } = ctx, dx = q.snowDx, r = 0.07;
    const post = `fn postSDF(p: vec3f) -> f32 { return sdRoundBox(p - vec3f(0.06, 0.0, 0.0), vec3f(0.036, 0.9, 0.036), 0.007); }`;
    const sim = new MPM(gpu, { bounds: { min: [-0.3, 0, -0.27], max: [0.34, 0.5, 0.27] }, dx, capacity: Math.ceil(4.19 * r ** 3 / dx ** 3 * 8 * 1.05), materials: { snow: materials.snow({ E: 3e5, thetaC: 0.012, thetaS: 0.0018, hardening: 9, maxHardening: 5 }) }, maxSpeed: 12, walls: { floor: { friction: 0.5 }, sides: { mode: 'open' }, ceiling: { mode: 'open' } },
      collider: { wgsl: post + `fn colliderSDF(p: vec3f) -> f32 { return postSDF(p); } fn colliderBC(p: vec3f, n: vec3f) -> MpmBC { return MpmBC(vec3f(0.0), 0.35, MPM_SEPARATE); }` } });
    // lumpy ball with uneven packing: strong and weak spots give chunky fracture
    await sim.add({ sdf: `length(p - vec3f(-0.09, 0.25, 0.0)) - ${r} + 0.006 * gnoise(p * 45.0) + 0.003 * gnoise(p * 110.0)`, min: [-0.18, 0.16, -0.09], max: [0.0, 0.34, 0.09], material: 'snow', velocity: [15, 1.0, 0], color: [0.93, 0.95, 0.98], plastic: '1.0 + 0.22 * gnoise(p * 55.0) + 0.10 * gnoise(p * 140.0)' });
    const grains = new GrainRenderer(gpu, { width: ctx.width, height: ctx.height, capacity: sim.capacity, skyPerPass: q.sky, sunSize: q.sunSize, skyWGSL: backdrop('vec3f(0.6, 0.78, 1.0)', 1),
      grainWGSL: `fn grainMaterial(color: vec3f, T: f32, h: vec4f, material: u32) -> GrainMat { return GrainMat(color * (0.92 + 0.08 * h.x), select(0.62, 0.2, h.y > 0.88), 0.0); }`,
      props: { wgsl: post + /* wgsl */`
        fn propSDF(p: vec3f) -> f32 { let d = postSDF(p); if (d > 0.01) { return min(d, p.y); } let g = ridged(vec3f(p.x * 38.0, p.y * 2.2, p.z * 38.0), 4); return min(d + 0.0016 * g, p.y) * 0.8; }
        fn propShadowSDF(p: vec3f) -> f32 { return postSDF(p) + 0.0045; }
        fn propMaterial(p: vec3f, n: vec3f) -> PropMat { if (p.y < 0.001) { let v = fbm(p * 9.0, 4); return PropMat(vec3f(0.04, 0.042, 0.047) * (1.0 + v), 0.7, 0.0); } let g = ridged(vec3f(p.x * 38.0, p.y * 2.2, p.z * 38.0), 4); let f = fbm(vec3f(p.x * 90.0, p.y * 6.0, p.z * 90.0), 4); return PropMat(mix(vec3f(0.24, 0.15, 0.095), vec3f(0.05, 0.032, 0.024), smoothstep(0.35, 0.85, g)) * (1.0 + 0.8 * f), 0.7, 0.0); }`, maxDist: 12 } });
    return { sim, render: (o) => grains.render(o.target, { ...o, sim, center: [-0.02, 0.24, 0], extent: 0.4, sunDir: [-0.72, 0.52, 0.10], sunColor: [8.5, 9, 9.6], sunAngle: 1.5, skyIntensity: 1.7, bounce: [0.03, 0.035, 0.045], fog: [1.0, 2.6], perParticle: q.snowGrains, sizeVariation: 0.8, translucency: 1.6, roundness: 0.3 }), destroy: () => grains.destroy() };
  },
  /* ------------------------------------------------ jelly */
  async jelly(ctx) {
    const { gpu, q, params } = ctx, dx = q.jellyDx;
    const sim = new MPM(gpu, { bounds: { min: [-0.17, 0, -0.17], max: [0.17, 0.34, 0.17] }, dx, capacity: q.jellyCap, materials: { berry: materials.elastic({ density: 1050, E: params.stiffness, nu: 0.42, damping: 0.25 }), lime: materials.elastic({ density: 1050, E: params.stiffness * 1.5, nu: 0.42, damping: 0.25 }) }, walls: { floor: { mode: 'separate', friction: 0.35 } } });
    // fluted mould: two tiers, 12 ridges
    const mould = `(sdJelly(p - vec3f(0.0, 0.012, 0.0)))`; const fn = `max(max(length(p.xz) - (0.078 - 0.16 * q.y + 0.0065 * cos(atan2(p.z, p.x) * 12.0) - 0.016 * smoothstep(0.045, 0.052, q.y)), -q.y), q.y - 0.09)`.replace(/q\.y/g, '(p.y - 0.03)');
    await sim.add({ sdf: fn, min: [-0.1, 0.02, -0.1], max: [0.1, 0.13, 0.1], material: 'berry', velocity: [0, -0.7, 0], color: [0.86, 0.045, 0.075] });
    await sim.add({ sdf: `sdRoundBox(rotAxis(p - vec3f(0.024, 0.262, -0.002), normalize(vec3f(0.6, 0.3, 0.5)), 0.7), vec3f(0.032), 0.006)`, min: [-0.06, 0.18, -0.07], max: [0.1, 0.335, 0.08], material: 'lime', velocity: 'vec3f(0.0, -0.9, 0.0) + cross(vec3f(3.0, 1.0, -2.0), p - vec3f(0.024, 0.262, -0.002))', color: [0.95, 0.52, 0.04] });
    const surf = new SurfaceVolume(gpu, { sim, cell: dx * 0.8, smooth: 1 }); const U = gpu.uniforms('JellyU', { density: 'f32', scatter: 'f32', spp: 'i32' }); const draw = gpu.screen({ label: 'jelly', code: jellyShader(surf, U) });
    return { sim, render: (o) => { surf.update(sim); U.set({ density: 17, scatter: 9, spp: q.spp }); draw.full({ view: o.view, u: U, ...surf.binds }, o.target); }, destroy: () => { surf.destroy(); U.destroy(); } };
  },
  /* ------------------------------------------------ lava: temperature-dependent viscosity, heat diffusion, continuous emission */
  async lava(ctx) {
    const { gpu, q } = ctx, dx = q.lavaDx, rock = `fn colliderSDF(p: vec3f) -> f32 { let h = 0.30 - 0.32 * p.x + 0.05 * gnoise(p * vec3f(3.0, 0.0, 3.0) + 2.0) + 0.018 * gnoise(p * vec3f(9.0, 0.0, 9.0)) + 0.22 * p.z * p.z; return (p.y - max(h, 0.05)) * 0.88; }`;
    const sim = new MPM(gpu, { bounds: { min: [-0.8, 0, -0.5], max: [1.15, 1.0, 0.5] }, dx, capacity: q.lavaCap, heat: { every: 8 }, ambient: 320, materials: { lava: materials.lava({ E: 2.5e5, viscosity: 26, yield: 25, viscosityT: 0.011, yieldT: 0.011, cooling: 0.2, diffusivity: 2e-5 }) }, collider: { wgsl: '#include <noise>\n' + rock + 'fn colliderBC(p: vec3f, n: vec3f) -> MpmBC { return MpmBC(vec3f(0.0), 0.0, MPM_STICKY); }' }, walls: { floor: { mode: 'sticky' } } });
    const jet = { center: [-0.52, 0.94, 0.0], direction: [0.12, -1, 0.0], radius: 0.062, speed: 0.85, material: 'lava', temperature: 1450, color: [0.05, 0.045, 0.04] };
    const surf = new SurfaceVolume(gpu, { sim, cell: dx * 0.8, smooth: 2 }), draw = gpu.screen({ label: 'lava', code: lavaShader(surf, rock) });
    return { sim, tick: (dt) => sim.emitJet(jet, dt), render: (o) => { surf.update(sim); draw.full({ view: o.view, ...surf.binds }, o.target); }, destroy: () => surf.destroy() };
  },
  /* ------------------------------------------------ every model side by side */
  async lineup(ctx) {
    const { gpu, q } = ctx, names = ['fluid', 'viscous', 'elastic', 'viscoelastic', 'clay', 'snow', 'sand'], mats = { fluid: materials.fluid({ soundSpeed: 18 }), viscous: materials.viscous({ E: 4e4 }), elastic: materials.elastic({ E: 1.5e4 }), viscoelastic: materials.viscoelastic({ E: 1.2e4, viscosity: 250 }), clay: materials.clay({ E: 1.5e5, yield: 1200 }), snow: materials.snow({ E: 8e4 }), sand: materials.sand({ E: 1.5e5 }) };
    const cols = [[0.05, 0.22, 0.42], [0.62, 0.3, 0.03], [0.6, 0.04, 0.06], [0.1, 0.36, 0.1], [0.42, 0.2, 0.13], [0.9, 0.93, 0.97], [0.62, 0.45, 0.27]], S = 0.42, col = `fn colliderSDF(p: vec3f) -> f32 { let x = p.x - ${S} * clamp(round(p.x / ${S}), -3.0, 3.0); let w = sdBox(vec3f(abs(p.x - ${S} * clamp(floor(p.x / ${S}) + 0.5, -2.5, 2.5)), p.y - 0.09, p.z), vec3f(0.012, 0.09, 0.21)); return min(length(vec3f(x, p.y - 0.06, p.z)) - 0.055, w); }`;
    const sim = new MPM(gpu, { bounds: { min: [-1.47, 0, -0.21], max: [1.47, 0.6, 0.21] }, dx: q.lineDx, capacity: Math.ceil(7 * 4.19 * 0.085 ** 3 / q.lineDx ** 3 * 8 * 1.06), materials: mats, collider: { wgsl: col, friction: 0.35 }, walls: { floor: { friction: 0.5 }, sides: { mode: 'separate', friction: 0.1 } } });
    for (const [i, n] of names.entries()) { const x = (i - 3) * S; await sim.add({ sdf: `length(p - vec3f(${x.toFixed(3)} + 0.012, 0.32, 0.0)) - 0.085`, min: [x - 0.09, 0.22, -0.09], max: [x + 0.11, 0.42, 0.09], material: n, color: cols[i], velocity: [0, -1, 0] }); }
    const grains = new GrainRenderer(gpu, { width: ctx.width, height: ctx.height, capacity: sim.capacity, skyPerPass: q.sky, sunSize: q.sunSize, skyWGSL: backdrop('vec3f(1.0, 0.85, 0.7)', 1), props: { wgsl: slate + col + `fn propSDF(p: vec3f) -> f32 { return min(p.y, colliderSDF(p)); } fn propMaterial(p: vec3f, n: vec3f) -> PropMat { return slateMat(p, vec3f(0.09)); } fn propShadowSDF(p: vec3f) -> f32 { return colliderSDF(p); }`, maxDist: 20 } });
    return { sim, render: (o) => grains.render(o.target, { ...o, sim, center: [0, 0.2, 0], extent: 1.55, sunDir: [-0.5, 0.75, 0.45], sunColor: [6, 5.6, 5], skyIntensity: 2.5, fog: [4.0, 7.5], perParticle: 1, roundness: 0.6 }), destroy: () => grains.destroy() };
  },
};
const shot = (scene, o) => ({ scene, ...o });
export default {
  id: 'mpm-demo', number: 0, title: 'Material Point Method', category: 'Library', summary: 'One solver, many materials: MLS-MPM on the GPU with sand, gel, snow, clay, honey and water, drawn as individual grains or as a smooth refractive surface.', techniques: ['MLS-MPM', 'Drucker-Prager plasticity', 'Fixed-point atomic P2G', 'Many-light grain shadows'], seed: 1,
  params: { friction: { label: 'Sand friction angle', value: 36, min: 15, max: 48, restart: true }, stiffness: { label: 'Gel stiffness (Pa)', value: 6500, min: 1500, max: 30000, step: 100, restart: true }, speed: { label: 'Time scale', value: 1, min: 0.1, max: 2 } },
  quality: {
    preview: { sandDx: 1 / 90, snowDx: 1 / 220, jellyDx: 1 / 260, jellyCap: 5e5, lineDx: 1 / 110, lavaDx: 1 / 70, lavaCap: 6e5, sky: 4, sunSize: 2048, grains: 3, snowGrains: 3, spp: 2 },
    high: { sandDx: 1 / 140, snowDx: 1 / 340, jellyDx: 1 / 340, jellyCap: 1.1e6, lineDx: 1 / 150, lavaDx: 1 / 95, lavaCap: 1.2e6, sky: 4, sunSize: 4096, grains: 6, snowGrains: 4, spp: 3 },
    cinematic: { sandDx: 1 / 170, snowDx: 1 / 420, jellyDx: 1 / 400, jellyCap: 1.7e6, lineDx: 1 / 170, lavaDx: 1 / 110, lavaCap: 1.8e6, sky: 3, sunSize: 4096, grains: 8, snowGrains: 6, spp: 3, subframes: 16 },
  },
  post: { exposure: 0.3, bloom: 0.02, vignette: 0.25, contrast: 1.12, grain: 0.012, ca: 0.0005 },
  film: ['collapse', 'toe', 'jelly', 'snow'],
  shots: {
    collapse: shot('sand', { duration: 5, timeScale: (t) => track([[0, 0.12], [0.5, 0.22], [2.4, 0.3], [5, 0.5]])(t), camera: (t, { u }) => ({ eye: orbit([0.03, 0.12, 0], 1.72 - 0.22 * ease.inOut(u), 28 + 14 * u, 17 + 3 * u), target: [0.04, 0.17 - 0.07 * ease.inOut(u), 0], fov: 27, aperture: 0.004 }) }),
    toe: shot('sand', { duration: 4, start: 0.16, timeScale: 0.16, camera: (t, { u }) => ({ eye: [0.50 - 0.02 * u, 0.075 + 0.02 * u, 0.44], target: [0.21, 0.052, 0.07], fov: 22, aperture: 0.0012, focus: 0.46, near: 0.01 }) }),
    jelly: shot('jelly', { duration: 5, timeScale: (t) => track([[0, 0.12], [2.2, 0.16], [5, 0.35]])(t), post: { exposure: 0.35, contrast: 1.1 }, camera: (t, { u }) => ({ eye: orbit([0, 0.05, 0], 0.62 - 0.05 * u, 14 + 22 * u, 17), target: [0, 0.068 - 0.012 * u, 0], fov: 27, aperture: 0.003, near: 0.01 }) }),
    snow: shot('snow', { duration: 4, timeScale: (t) => track([[0, 0.009], [1.4, 0.007], [4, 0.03]])(t), post: { exposure: 0.3, ca: 0 }, camera: (t, { u }) => ({ eye: orbit([0, 0.24, 0], 1.0 - 0.08 * u, -30 + 12 * u, 6), target: [0.03 + 0.13 * ease.inOut(u), 0.245, 0], fov: 30, aperture: 0.003, near: 0.01 }) }),
    lava: shot('lava', { duration: 5, start: 1.6, timeScale: 1, post: { exposure: 0.2, bloom: 0.035, halation: 0.02 }, camera: (t, { u }) => ({ eye: [1.45 - 0.1 * u, 0.72 - 0.05 * u, 1.25], target: [0.0 + 0.12 * u, 0.24, 0.03], fov: 30 }) }),
    lineup: shot('lineup', { duration: 1.6, camera: () => ({ eye: [0, 0.95, 4.0], target: [0, 0.2, 0], fov: 23 }) }),
  },
  async create(ctx) {
    const s = await scenes[ctx.shot.scene](ctx); if (ctx.q.log) console.log('[mpm] particles ' + s.sim.count + ' grid ' + s.sim.res + ' dt ' + s.sim.dt + ' MiB ' + (s.sim.gpuBytes / 2 ** 20 | 0));
    return { lens: ['jelly', 'lava'].includes(ctx.shot.scene) ? undefined : 'global', update({ dt }) { s.tick?.(dt * ctx.params.speed); s.sim.advance(dt * ctx.params.speed); }, render(o) { s.render(o); }, dispose() { s.destroy(); s.sim.destroy(); } };
  },
};
