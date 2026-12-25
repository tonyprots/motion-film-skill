import { orbit, track, ease, lerp, Q } from '../../core/math.js';
import { Colliders } from '../../lib/xpbd/index.js';
import { figureWGSL, figureMesh } from './figure.js';
import { Silk, satin } from './silk.js';
import { Stage } from './stage.js';

const spot = (o) => ({ type: 'spot', penumbra: 0.5, radius: 0.35, near: 1.5, far: 30, ...o });
const SCENES = {
  hero: {
    plinth: { radius: 0.5, height: 0.36 }, yaw: -0.75, figure: { shrink: 0.002 },
    silk: { width: 4.4, height: 3.2, nu: 576, nv: 420, right: [0.72, 0, 0.69], up: [-0.1, 1, 0], center: [-1.95, 1.95, 2.1], folds: { angle: 0.95, count: 6, skew: 0.15 }, wind: { stream: [3.3, 0.85, -2.8], eddies: 1.8, scale: 1.2 }, velocity: [3, 0.3, -2.8, 0], cling: { reach: 0.03 } }, clingForce: 60,
    lights: (p) => [
      spot({ position: [4.8, 5.2, -4.4], target: [0, 1.5, 0], color: [1, 0.86, 0.72], intensity: 420 * p.rim, angle: 20, radius: 0.16, maxBlur: 0.05, near: 3, far: 25 }),
      spot({ position: [-6.3, 3.5, -1.2], target: [0, 1.5, 0], color: [1, 0.91, 0.82], intensity: 260 * p.key, angle: 20, radius: 0.5, maxBlur: 0.16, near: 2, far: 25, volumetric: 0.2 }),
      spot({ position: [-3.2, 3.0, 6.0], target: [0, 1.4, 0], color: [1, 0.93, 0.88], intensity: 26 * p.key, angle: 24, radius: 0.9, maxBlur: 0.2, near: 2, far: 25, volumetric: 0 }),
      spot({ position: [-2.6, 7.5, -4.6], target: [-0.2, 1.2, 0], color: [0.95, 0.9, 0.9], intensity: 170 * p.rim, angle: 13, radius: 0.16, maxBlur: 0.05, near: 3, far: 25 }),
    ],
    fog: { density: 0.004, falloff: 0.12 },
  },
  close: {
    close: true, yaw: -0.75, figure: { shrink: 0.007, min: [-0.36, 1.18, -0.2], max: [0.36, 1.82, 0.2], cell: 0.0032, field: 'figureBust(p)' }, collider: 'figureBust(p)',
    silk: { width: 1.9, height: 1.5, nu: 640, nv: 504, right: [0.72, 0, 0.69], up: [-0.1, 1, 0], center: [-0.30, 1.80, 0.42], folds: { angle: 0.9, count: 6, skew: 0.2 }, wind: { stream: [3.0, 0.45, -2.2], eddies: 1.0, scale: 3.5 }, velocity: [1.6, 0, -1.2, 0], thickness: 0.0025, stretch: 60, cling: { reach: 0.025 } }, clingForce: 1200,
    lights: (p) => [
      spot({ position: [2.6, 3.4, -2.4], target: [0, 1.6, 0], color: [1, 0.86, 0.72], intensity: 95 * p.rim, angle: 14, radius: 0.07, maxBlur: 0.02, near: 1.5, far: 8 }),
      spot({ position: [-2.75, 3.0, 0.35], target: [0, 1.6, 0], color: [1, 0.91, 0.82], intensity: 48 * p.key, angle: 16, radius: 0.22, maxBlur: 0.06, near: 1, far: 8 }),
      spot({ position: [1.4, 1.5, 2.8], target: [0, 1.6, 0], color: [1, 0.88, 0.8], intensity: 3.5 * p.key, angle: 16, radius: 0.5, maxBlur: 0.08, near: 1, far: 8 }),
    ],
    fog: { density: 0 },
  },
};

export default {
  id: '55-red-silk', number: 55, title: 'Red Silk', category: 'Matter and materials',
  summary: 'A sheet of crimson satin is thrown across a dark stage by the wind, hides a sculpture for a heartbeat and then becomes its dress. A real cloth simulation meets a figure made of one distance function.',
  techniques: ['Small-step XPBD cloth with self collision', 'One SDF as collider and sculpture', 'Travelling gust field and wet-silk adhesion', 'Anisotropic satin with thread relief'], seed: 5,
  params: {
    wind: { label: 'Wind', value: 1, min: 0.3, max: 1.8 }, eddies: { label: 'Turbulence', value: 1, min: 0, max: 2.5 },
    bend: { label: 'Bending stiffness (N m)', value: 2.5e-5, min: 0, max: 1e-4, restart: true }, density: { label: 'Cloth weight (kg/m2)', value: 0.09, min: 0.04, max: 0.4, restart: true }, friction: { label: 'Friction', value: 0.3, min: 0, max: 1, restart: true },
    cling: { label: 'Cling', value: 1, min: 0, max: 2 },
    gloss: { label: 'Satin roughness', value: 0.36, min: 0.15, max: 0.7 }, weave: { label: 'Weave relief', value: 1, min: 0, max: 2 },
    key: { label: 'Key light', value: 1, min: 0, max: 3 }, rim: { label: 'Back light', value: 1, min: 0, max: 3 }, haze: { label: 'Haze', value: 1, min: 0, max: 4 },
  },
  quality: { preview: { detail: 0.4, shadowSize: 1024, substep: 1 / 3000, scale: 0.75 }, high: { detail: 0.6, subframes: 6, shadowSize: 1536, substep: 1 / 5000 }, cinematic: { detail: 1, subframes: 20, shadowSize: 3072, taps: 18, substep: 1 / 6000 } },
  post: { exposure: 0.0, bloom: 0.025, vignette: 0.3, contrast: 1.1, grain: 0.012 },
  film: ['hero', 'close'],
  shots: {
    hero: { duration: 5, start: 0.1, timeScale: (t) => track([[0, 0.55], [0.7, 0.5], [1.5, 0.27], [2.3, 0.2], [5, 0.24]])(t), camera: (t, { u }) => { const k = ease.inOut(u); return { eye: orbit([0, 0.75, 0], lerp(6.4, 5.0, k), lerp(-6, 9, k), 0.5), target: [lerp(0.1, 0.55, k), lerp(1.22, 1.24, k), 0], fov: 32, aperture: 0.02, near: 0.1, far: 60 }; } },
    close: { duration: 4.5, start: 0.05, timeScale: (t) => track([[0, 0.24], [0.8, 0.22], [1.6, 0.13], [4.5, 0.11]])(t), camera: (t, { u }) => { const k = ease.inOut(u); return { eye: orbit([0, 1.62, 0], lerp(1.25, 0.95, k), lerp(2, -14, k), lerp(4, 1, k)), target: [0, 1.62, 0.02], fov: 24, aperture: 0.006, focus: lerp(1.2, 0.88, k), near: 0.1, far: 30 }; } },
  },
  async create(ctx) {
    const { gpu, params: p, q, view, width, height, shotName } = ctx, S = SCENES[shotName], base = [0, S.plinth?.height || 0, 0], rot = Q.axis([0, 1, 0], S.yaw);
    const stage = new Stage(gpu, { width, height, q, plinth: S.plinth, close: S.close }), r = stage.r;
    const bronze = r.material({ albedo: [0.03, 0.028, 0.028], roughness: 0.34 }); r.add({ mesh: await figureMesh(gpu, S.figure), material: bronze, instances: [{ position: base, rotation: rot }] });
    const c = new Colliders(); c.extra(figureWGSL); c.plane(0, { friction: 1.2 }); if (S.plinth) c.cylinder([0, S.plinth.height / 2, 0], S.plinth.radius, S.plinth.height / 2, { radius: 0.015 }); c.add({ sdf: `return ${S.collider || 'figureSDF(p)'};`, position: base, rotation: rot });
    const body = S.collider || 'figureSDF(p)', cy = Math.cos(S.yaw), sy = Math.sin(S.yaw), n = (x) => x.toFixed(6), d = q.detail, o = { ...S.silk };
    if (o.cling) o.cling = { ...o.cling, wgsl: `${figureWGSL}\nfn clingBody(p: vec3f) -> f32 { return ${body}; }`, sdf: `let q = p - vec3f(0.0, ${n(base[1])}, 0.0); return clingBody(vec3f(${n(cy)} * q.x - ${n(sy)} * q.z, q.y, ${n(sy)} * q.x + ${n(cy)} * q.z));` };
    const silk = new Silk(gpu, { ...o, nu: Math.round(o.nu * d), nv: Math.round(o.nv * d), density: p.density, bend: p.bend, friction: p.friction, substep: q.substep, colliders: c });
    const cloth = r.material(satin(o)); r.add({ mesh: silk.mesh, material: cloth });
    return {
      lens: 'global', silk,
      async update({ dt }) { const w = S.silk.wind; silk.setWind({ gust: p.wind, eddies: w.eddies * p.eddies, cling: (S.clingForce || 0) * p.cling }); silk.advance(dt); if (dt > 0.01) await gpu.sync(); },
      render({ target, time, sub, camera }) {
        r.lights = S.lights(p); r.fog = p.haze * S.fog.density > 0 ? { ...S.fog, density: S.fog.density * p.haze, height: 0, g: 0.6, ambient: 0.3, maxDistance: 20, steps: 24, scale: 0.5 } : null; cloth.set({ roughness: p.gloss, weave: p.weave });
        r.render({ view, target, time, sub, camera });
      },
      dispose() { silk.dispose(); stage.dispose(); },
    };
  },
};
