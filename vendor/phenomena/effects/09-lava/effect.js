import { ease, drift, rng } from '../../core/math.js';
import { RopePatterns } from './crust.js';
import { LobePile, bedrock } from './lobes.js';
import { CrackingPlate } from './plate.js';
import { GlowField } from './glow.js';
import { CrustRenderer } from './surface.js';
import { HotAir } from './air.js';

const ground = (x, z) => -0.10 * Math.min(z, 1.2) + 0.03 * Math.sin(x * 2.1 + 1) * Math.cos(z * 1.7) + 0.02 * Math.sin(x * 5.3 + z * 3.1);
const unit = (v) => v.map((x) => x / Math.hypot(...v)), KEY_HERO = unit([-0.55, 0.42, -1]), KEY_MACRO = unit([-0.75, 0.6, -0.7]);
const EXTENT = [-3.4, -7, 3.4, 3.2];

/** Old, cold flow everywhere; then warm toes; then the live front that advances on camera. */
function layout(R) {
  const old = [];
  for (let i = 0; i < 330; i++) { const near = i > 270, w = near ? R.range(0.15, 0.26) : R.range(0.13, 0.30), z = near ? R.range(-0.6, 1.9) : R.range(-6.8, 2.9), x = near ? R.range(-1.2, 1.2) : R.range(-3.2, 3.2); if (near && Math.abs(x) < 0.42 && z < 0.75) continue; /* a shallow channel for the main toe */ old.push({ x, z, heading: R.range(-0.8, 0.8), length: R.range(0.5, 1.3), width: w, height: w * (near ? R.range(0.16, 0.26) : R.range(0.20, 0.34)), t0: -2500 + 7 * i, tau: 5, bend: R.range(-0.35, 0.35), sway: R.range(0, 0.04), seed: R.range(0, 40), layer: R.int(6), ropes: 0.018 * R() ** 1.4, sink: 0.6 }); }
  const warm = [ // the parent flow: broad, mostly black, seams still red
    [-1.05, -2.3, 0.10, 1.75, 0.36, -95], [0.95, -2.4, -0.08, 1.8, 0.38, -80], [-0.02, -2.2, 0.02, 1.85, 0.42, -62], [-0.62, -1.5, -0.05, 1.05, 0.26, -44], [0.56, -1.5, 0.12, 1.10, 0.27, -36], [1.25, -1.35, 0.1, 1.0, 0.22, -40], [-1.35, -1.4, -0.1, 1.0, 0.22, -50],
  ].map(([x, z, heading, length, width, t0], i) => ({ x, z, heading, length, width, height: width * 0.33, t0, tau: 4, bend: 0.06 * (i % 3 - 1), sway: 0.02, seed: 50 + i * 2.3, layer: i % 6, ropes: 0.017, sink: 0.35, cooling: 205 }));
  const live = [
    { x: -0.25, z: -1.25, heading: -0.04, length: 1.30, width: 0.46, height: 0.115, t0: -26, tau: 3.0, bend: 0.03, seed: 41.9, layer: 2, cooling: 205, sink: 0.4 }, // broad sheet the toes break out of
    { x: 0.62, z: -1.25, heading: 0.06, length: 1.25, width: 0.42, height: 0.110, t0: -22, tau: 3.0, bend: 0.03, seed: 45.1, layer: 5, cooling: 205, sink: 0.4 },
    { x: -0.92, z: -0.75, heading: -0.05, length: 0.86, width: 0.20, height: 0.120, t0: -13, tau: 3.0, bend: -0.12, seed: 77.9, layer: 3 },
    { x: 0.82, z: -0.62, heading: 0.10, length: 0.80, width: 0.19, height: 0.120, t0: -9, tau: 3.2, bend: 0.10, seed: 71.3, layer: 1 },
    { x: -0.47, z: -0.60, heading: -0.10, length: 0.82, width: 0.175, height: 0.115, t0: -6, tau: 3.2, bend: 0.05, seed: 64.9, layer: 0 },
    { x: -0.06, z: -0.72, heading: 0.03, length: 1.55, width: 0.225, height: 0.160, t0: -3.0, tau: 4.2, bend: -0.05, seed: 83.1, layer: 4, ropes: 0.018 },
    { x: 0.27, z: -0.34, heading: 0.02, length: 0.52, width: 0.120, height: 0.085, t0: -4.2, tau: 2.4, bend: 0.10, seed: 53.3, layer: 1 },
    { x: 0.46, z: -0.42, heading: 0.12, length: 0.80, width: 0.140, height: 0.100, t0: -0.9, tau: 2.6, bend: -0.10, seed: 91.7, layer: 2 },
    { x: -0.40, z: -0.10, heading: -0.02, length: 0.62, width: 0.120, height: 0.090, t0: -1.7, tau: 2.8, bend: 0.1, seed: 97.7, layer: 0 },
  ].map((l) => ({ ropes: 0.012, cooling: 250, sink: 0.38, ...l, end: 6 }));
  return { still: [...old, ...warm], live };
}

export default {
  id: '09-lava', number: 9, title: 'Lava', category: 'Fluids and matter',
  summary: 'Pahoehoe toes creep over older black rock at blue hour. Skin is born incandescent at the nose, ages, buckles into ropes and splits.',
  techniques: ['Age-tracked extruded skin', 'Anisotropic Swift–Hohenberg crust buckling', 'Planck emission', 'Spherical-harmonic light probes over an emissive height field', 'Refractive heat shimmer'], seed: 5,
  params: {
    glow: { label: 'Melt radiance', value: 11, min: 1, max: 40, help: 'Radiance of fresh melt relative to the dusk sky' },
    melt: { label: 'Melt temperature (K)', value: 1423, min: 1100, max: 1500 },
    cooling: { label: 'Skin cooling', value: 1, min: 0.3, max: 2.5 },
    ropes: { label: 'Rope height', value: 1, min: 0, max: 2, restart: true },
    gape: { label: 'Crack opening', value: 1, min: 0.2, max: 1.8 },
    sky: { label: 'Sky light', value: 1, min: 0, max: 4 },
    key: { label: 'Twilight arch', value: 1, min: 0, max: 4, help: 'Broad soft light low behind the flow' },
    sheen: { label: 'Glass sheen', value: 1, min: 0, max: 3 },
    detail: { label: 'Fine relief', value: 1, min: 0, max: 2 },
    shimmer: { label: 'Heat shimmer', value: 1, min: 0, max: 4 },
    smoke: { label: 'Fume', value: 1, min: 0, max: 4 },
  },
  quality: { preview: { live: [256, 128], still: [128, 64], plate: [480, 620], rays: 24, probes: [80, 14, 80], subframes: 1 }, high: { live: [448, 256], still: [224, 112], plate: [900, 1200], rays: 48, probes: [112, 20, 112], subframes: 8 }, cinematic: { live: [512, 288], still: [256, 128], plate: [1100, 1500], rays: 64, probes: [112, 20, 112], subframes: 28 } },
  post: { tonemap: 'aces', exposure: 0.4, bloom: 0.035, bloomRadius: 0.6, halation: 0.012, vignette: 0.3, contrast: 1.08, grain: 0.012, ca: 0.0008 },
  film: ['hero', 'macro'],
  shots: {
    hero: { duration: 4.8, shutter: 0.5, camera: (t, { u }) => { const k = ease.inOut(u), d = drift(t * 0.5, 2); return { eye: [0.62 - 0.30 * k + 0.004 * d[0], 0.56 - 0.07 * k + 0.003 * d[1], 3.55 - 0.18 * k], target: [0.03 - 0.02 * k, 0.150, 0.12], fov: 13.2, focus: 3.05 - 0.25 * k, aperture: 0.014, near: 0.2, far: 60 }; } },
    macro: { duration: 4.6, shutter: 0.5, params: { glow: 13 }, camera: (t, { u }) => { const k = ease.inOut(u); return { eye: [-0.10 + 0.08 * k, 0.33 - 0.03 * k, 0.33 - 0.03 * k], target: [0.0 + 0.02 * k, 0.0, 0.015], fov: 27, focus: 0.455 - 0.04 * k, aperture: 0.0045, near: 0.05, far: 20 }; } },
  },
  async create(ctx) {
    const { gpu, params: P, q } = ctx, macro = ctx.shotName === 'macro'; const ropes = await new RopePatterns(gpu, { seed: 3 }).run();
    const crust = new CrustRenderer(gpu), air = new HotAir(gpu); const hdr = gpu.texture({ size: [ctx.width, ctx.height], format: 'rgba16float' }), depth = gpu.texture({ size: [ctx.width, ctx.height], format: 'depth32float' });
    let still, live, field, rock; const env = (time) => ({ time, cooling: P.cooling, melt: P.melt, ropeScale: P.ropes });
    if (macro) { live = new CrackingPlate(gpu, { ropes, rows: q.plate[0], cols: q.plate[1] }); field = new GlowField(gpu, { min: [-0.45, -0.16, -0.35], max: [0.45, 0.12, 0.35], grid: q.probes, rays: q.rays }); }
    else { rock = bedrock(gpu, { extent: EXTENT, height: (x, z) => ground(x, z) - 0.05 + 0.006 * Math.sin(x * 23 + 3 * Math.sin(z * 9)) * Math.cos(z * 19 + x * 7) }); const L = layout(rng(ctx.seed * 7919)); still = new LobePile(gpu, { lobes: L.still, ground, ropes, rows: q.still[0], cols: q.still[1], extent: EXTENT }); live = new LobePile(gpu, { lobes: L.live, ground, ropes, rows: q.live[0], cols: q.live[1], extent: EXTENT, map: still.map }); field = new GlowField(gpu, { min: [-2, -0.25, -2.4], max: [2, 0.75, 1.9], grid: q.probes, rays: q.rays }); }
    const groups = still ? [rock, still, live] : [live]; let lit = -1;
    return {
      lens: 'global', async update() {},
      async render({ target, view, time, frame }) {
        const look = { glow: P.glow, sky: P.sky * (macro ? 1 : 0.5), detail: P.detail, sheen: P.sheen, fog: macro ? 0 : 0.045, seams: macro ? 0 : 1, skinScale: macro ? 2.4 : 1, key: [1.35, 1.75, 2.4].map((c) => c * P.key * (macro ? 1.35 : 0.62)), keyDir: macro ? KEY_MACRO : KEY_HERO };
        if (lit !== frame) still?.bake(env(time)); live.bake({ ...env(time), gape: P.gape });
        if (lit !== frame) { lit = frame; const p = gpu.pass(field.map, { clear: [0, 0, 0, -9], depth: field.depth }); crust.drawTop(p, groups, field, look); p.end(); field.update(); }
        const p = gpu.pass(hdr, { clear: [0, 0, 0, 1], depth }); crust.draw(p, groups, field, view, look); p.end();
        air.run({ src: hdr, depth, target, view, field, shimmer: P.shimmer, smoke: P.smoke * (macro ? 0.9 : 1.9), scale: macro ? 0.22 : 1, sky: P.sky });
      },
      dispose() { ropes.dispose(); still?.dispose(); rock?.dispose(); live.dispose(); field.dispose(); hdr.destroy?.(); depth.destroy?.(); },
    };
  },
};
