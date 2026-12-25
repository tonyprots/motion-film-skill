/** XPBD module demo: silk over a sphere, a crushed can. node tools/render.mjs lib/xpbd/demo sheet --shot silk --out .work/xpbd/silk.png */
import { orbit, ease, track } from '../../../core/math.js';
import { scenes } from './scenes.js';
const cam = (target, dist, az, el, fov, o = {}) => (t, { u }) => { const f = (x) => (Array.isArray(x) && !Array.isArray(x[0]) ? x[0] + (x[1] - x[0]) * ease.inOut(u) : x), tg = Array.isArray(target[0]) ? target[0].map((a, i) => a + (target[1][i] - a) * ease.inOut(u)) : target; return { eye: orbit(tg, f(dist), f(az), f(el)), target: tg, fov, near: 0.02, far: 60, ...o }; };
export default {
  id: 'xpbd-demo', number: 0, title: 'XPBD: silk and tin', category: 'Library', summary: 'Extended position based dynamics on the GPU: a satin sheet settling over a sphere and an aluminium can that keeps every crease.',
  techniques: ['Small-step XPBD', 'Graph-coloured Gauss-Seidel', 'Multi-stride tethers', 'Plastic dihedral hinges'], seed: 7,
  params: { bend: { label: 'Silk bending (N m)', value: 7e-6, min: 0, max: 1e-4, restart: true }, friction: { label: 'Friction', value: 0.32, min: 0, max: 1, restart: true }, yieldCurvature: { label: 'Yield curvature (1/m)', value: 60, min: 5, max: 400, restart: true }, wind: { label: 'Wind (m/s)', value: 5, min: 0, max: 12 } },
  quality: { preview: { detail: 0.4, shadow: 1024, substep: 1 / 3000, spec: 12 }, high: { detail: 0.7, shadow: 1536, substep: 1 / 6000, subframes: 8, spec: 16 }, cinematic: { detail: 1, shadow: 2048, substep: 1 / 6000, subframes: 16, spec: 24 } },
  post: { exposure: 0, bloom: 0.02, vignette: 0.28, contrast: 1.12, saturation: 1.04 },
  film: ['silk', 'can'],
  shots: {
    silk: { duration: 5, timeScale: (t) => track([[0, 0.45], [1.6, 0.45], [3, 1], [5, 1]])(t), camera: cam([[0, 0.36, 0], [0, 0.27, 0]], [2.95, 2.75], [-24, 6], [17, 14], 30) },
    folds: { duration: 3, start: 3.5, camera: cam([[0.12, 0.3, 0.2], [0.05, 0.2, 0.25]], [1.15, 0.95], [18, 34], [16, 11], 30) },
    threads: { duration: 5, camera: cam([[0, 0.55, 0], [0.04, 0.5, 0]], [2.3, 1.9], [28, 8], [5, 3], 32) },
    tear: { duration: 4, timeScale: 0.6, camera: cam([[0, 0.62, 0], [0, 0.58, 0]], [2.5, 2.0], [-32, -14], [6, 4], 32) },
    soft: { duration: 4, timeScale: 0.7, camera: cam([[0, 0.3, 0], [0, 0.18, 0]], [1.55, 1.25], [20, 34], [12, 14], 32) },
    can: { duration: 5, camera: cam([[0, 0.066, 0], [0, 0.04, 0]], [0.46, 0.36], [18, 34], [13, 18], 26) },
  },
  async create(ctx) { return scenes[ctx.shotName](ctx); },
};
