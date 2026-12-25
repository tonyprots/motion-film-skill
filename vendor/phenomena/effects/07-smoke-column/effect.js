import { ease, orbit } from '../../core/math.js';
import { FixedStep } from '../../core/runner.js';
import { GasSolver } from '../../lib/fluid3d/index.js';
import { SmokeSheets } from './smoke-sheets.js';
import { studioWgsl } from './studio.js';

const TIP = 0.075, HEIGHT = 0.46, TEAL = [0.035, 0.47, 0.50], VIOLET = [0.29, 0.08, 0.80];

export default {
  id: '07-smoke-column', number: 7, title: 'Rising Smoke', category: 'Fire, smoke and atmosphere',
  summary: 'A single ribbon of incense smoke rises, wavers and breaks into mushrooms and turbulence. The air is a 3D fluid simulation; the smoke is a set of thin sheets woven through it.',
  techniques: ['Buoyant gas simulation (MAC grid, MacCormack, multigrid)', 'Streak surfaces with mass-conserving opacity', 'Self-shadowed two-colour single scattering', 'Order-independent transparency'],
  params: {
    density: { label: 'Smoke density', value: 1, min: 0.1, max: 5 },
    streaks: { label: 'Streaks in the ribbon', value: 0.8, min: 0, max: 1 },
    heat: { label: 'Ember heat (K)', value: 210, min: 40, max: 500 },
    puffing: { label: 'Puffing', value: 0.8, min: 0, max: 1, help: 'Breathing of the ember. It seeds the vortex rings that become mushrooms.' },
    draught: { label: 'Draught in the room', value: 2, min: 0, max: 4 },
    lean: { label: 'Cross draught', value: 0.3, min: -3, max: 3, restart: true, help: 'Steady side wind, 5 cm/s per unit. The column leans with it.' },
    viscosity: { label: 'Air viscosity (1e-5 m²/s)', value: 3.6, min: 0, max: 6, help: 'Air is 1.5 cold, about 3 near the ember. Lower is more turbulent.' },
    sculpt: { label: 'Side-light sculpting', value: 0.9, min: 0, max: 1 },
    teal: { label: 'Teal light', value: 1, min: 0, max: 3 },
    violet: { label: 'Violet light', value: 1, min: 0, max: 3 },
    rim: { label: 'Back light', value: 1, min: 0, max: 3 },
  },
  quality: { preview: { cols: 512, perStep: 4, rows: 1200, grid: [112, 176, 96], ss: 1 }, high: { cols: 768, perStep: 6, rows: 1800, grid: [192, 288, 160], ss: 1, subframes: 4 }, cinematic: { cols: 1024, perStep: 6, rows: 1800, grid: [192, 288, 160], ss: 2, subframes: 16 } },
  post: { exposure: 0, bloom: 0.03, bloomRadius: 0.6, vignette: 0.3, contrast: 1.1, saturation: 0.92, grain: 0.008, ca: 0.0008 },
  film: ['hero', 'crown'],
  shots: {
    hero: { duration: 5, start: 4.2, prerollDt: 1 / 60, timeScale: 0.55, camera: (t, { u }) => ({ eye: orbit([0.03, 0, 0], 0.92 - 0.14 * ease.inOut(u), 14 - 26 * ease.inOut(u), 10 - 1 * u), target: [0.035, 0.218 + 0.075 * ease.inOut(u), 0], fov: 20 - 1.5 * ease.inOut(u), aperture: 0.0008, near: 0.02, far: 20 }) },
    crown: { duration: 5, start: 2.8, prerollDt: 1 / 60, timeScale: 0.4, camera: (t, { u }) => ({ eye: [0, 0.59 + 0.03 * ease.inOut(u), -0.01], target: [-0.01, 0.3, -0.025], up: [Math.sin(0.5 - 0.5 * u), 0, -Math.cos(0.5 - 0.5 * u)], fov: 40, aperture: 0.0005, focus: 0.27, near: 0.02, far: 20 }) },
  },
  async create({ gpu, params, q, view, shot, width, height }) {
    const n = q.grid, voxel = HEIGHT / n[1], min = [-n[0] * voxel / 2, TIP - 0.018, -n[2] * voxel / 2];
    const gas = new GasSolver(gpu, { size: n, voxel, min, open: true, params: { vorticity: 0, cooling: 0.25, buoyancy: 1, cycles: 2, drag: 0.8, wind: [params.lean * 0.05, 0, 0] }, hooks: {
      uniforms: { heat: 'f32', puff: 'f32', draught: 'f32', nu: 'f32' },
      emitter: /* wgsl */`
fn cellVel(c: vec3i) -> vec3f { let i = clamp(c, vec3i(0), sim.n - 1); return 0.5 * (textureLoad(vel, i, 0).xyz + vec3f(textureLoad(vel, i + vec3i(1, 0, 0), 0).x, textureLoad(vel, i + vec3i(0, 1, 0), 0).y, textureLoad(vel, i + vec3i(0, 0, 1), 0).z)); }
fn cellT(c: vec3i) -> f32 { return textureLoad(phi, clamp(c, vec3i(0), sim.n - 1), 0).y; }
fn cellOf(p: vec3f) -> vec3i { return vec3i(floor((p - sim.origin) / sim.h)); }
fn gasEmit(p: vec3f, g: ptr<function, Gas>, dt: f32) { let q = (p - vec3f(0.0, ${TIP}, 0.0)) / vec3f(0.011, 0.006, 0.006); let m = smoothstep(1.3, 0.5, length(q)); let i = cellOf(p); // heat conduction: Prandtl number of air 0.71
        let lap = cellT(i + vec3i(1, 0, 0)) + cellT(i - vec3i(1, 0, 0)) + cellT(i + vec3i(0, 1, 0)) + cellT(i - vec3i(0, 1, 0)) + cellT(i + vec3i(0, 0, 1)) + cellT(i - vec3i(0, 0, 1)) - 6.0 * cellT(i); (*g).temperature = max((*g).temperature + lap * min(user.nu / 0.71 * dt / (sim.h * sim.h), 0.15), 0.0); (*g).temperature = max((*g).temperature, m * user.heat * (1.0 + user.puff * sin(sim.time * 34.0) * (0.6 + 0.4 * sin(sim.time * 5.3)))); }`,
      force: /* wgsl */`fn gasForce(p: vec3f, g: Gas) -> vec3f { let q = p * 16.0; let i = cellOf(p); // viscosity is what keeps a small plume laminar and its curls large
        let lap = cellVel(i + vec3i(1, 0, 0)) + cellVel(i - vec3i(1, 0, 0)) + cellVel(i + vec3i(0, 1, 0)) + cellVel(i - vec3i(0, 1, 0)) + cellVel(i + vec3i(0, 0, 1)) + cellVel(i - vec3i(0, 0, 1)) - 6.0 * cellVel(i);
        return lap * min(user.nu / (sim.h * sim.h), 0.15 / sim.dt) + user.draught * vec3f(1.0, 0.25, 1.0) * curl(q + vec3f(0.0, -sim.time * 2.2, 0.3 * sim.time)) * 0.05 * smoothstep(${TIP}, ${TIP + 0.04}, p.y); }` } });
    const box = { min: gas.min, max: gas.max };
    const sheets = new SmokeSheets(gpu, { cols: q.cols, rows: q.rows, perStep: q.perStep, loops: 2, box, source: /* wgsl */`
fn releasePoint(a: f32, k: u32, t: f32) -> vec3f { let w = 6.2831853 * a; let r = select(vec2f(0.0062, 0.0021), vec2f(0.0034, 0.0032), k == 1u); return vec3f(r.x * cos(w), ${TIP - 0.001}, r.y * sin(w)); }` });
    const size = [width * q.ss, height * q.ss], acc = gpu.texture({ size, format: 'rgba16float' }), tau = gpu.texture({ size, format: 'r16float' });
    const U = gpu.uniforms('Studio', { teal: 'vec3f', tip: 'f32', violet: 'vec3f', ember: 'f32', ss: 'i32' }), draw = gpu.screen({ label: 'studio', code: studioWgsl(U) }), clock = new FixedStep(1 / 120, 64);
    return {
      lens: 'global',
      update({ dt }) { for (let k = clock.steps(dt); k--;) { gas.user.set({ heat: params.heat, puff: params.puffing, draught: params.draught, nu: params.viscosity * 1e-5 }); gas.step(clock.h); sheets.step(clock.h, gas.volume, gas.h); } },
      render({ target }) {
        const c = (x, s) => x.map((v) => v * s); Object.assign(sheets.params, { mass: 0.0026 * params.density, streaks: params.streaks, fadeLow: TIP + 0.001, fadeHigh: TIP + 0.02, sculpt: params.sculpt });
        const lights = [{ pos: [-0.75, 0.42, 0.05], color: c(TEAL, 22 * params.teal) }, { pos: [0.75, 0.36, -0.05], color: c(VIOLET, 32 * params.violet) }, { pos: [0.12, 0.75, -0.7], color: c([0.75, 0.82, 1], 8 * params.rim) }];
        sheets.shade(clock.alpha, lights); sheets.draw(view, [acc, tau]);
        U.set({ teal: c(TEAL, params.teal), violet: c(VIOLET, params.violet), tip: TIP, ember: 1, ss: q.ss });
        draw.full({ view, u: U, acc, tau }, target);
      },
      dispose() { for (const x of [gas, sheets, acc, tau, U]) x.destroy(); },
    };
  },
};
