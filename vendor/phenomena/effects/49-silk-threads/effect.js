import { V, ease, sstep, orbit } from '../../core/math.js';
import { FixedStep } from '../../core/runner.js';
import { LightRig } from '../../lib/particles/index.js';
import { RopeRod, overhand } from './rope-rod.js';
import { SilkRope, CORDS } from './silk-rope.js';
import { SilkRenderer } from './silk-renderer.js';
import { Backdrop } from './backdrop.js';

const CORD = 0.08; // cord radius; the rope is three cords thick. 1 unit = 10 cm
/** Dim room: a little cool light from above, warmer from the window side. */
const room = (d) => { const up = sstep(-0.3, 1, d[1]), warm = sstep(0.1, 1, V.dot(d, [0.75, 0.3, 0.2])); return [0.014 + 0.04 * up + 0.10 * warm, 0.014 + 0.045 * up + 0.065 * warm, 0.017 + 0.062 * up + 0.035 * warm]; };

const material = /* wgsl */`
fn silkMaterial(s: u32, u: f32) -> Fibre {
  let h = vec3f(hash11(s + 11u), hash11(s + 5000011u), hash11(s + 9000011u)); let cord = s % ${CORDS}u; let yarn = hash11(s / ${CORDS}u % 19u + cord * 31u + 77u);
  var c = mix(vec3f(0.40, 0.010, 0.012), vec3f(0.62, 0.028, 0.018), 0.5 * (h.x + yarn)); if (cord == 2u || cord == 5u || cord == 6u) { c = mix(vec3f(0.84, 0.44, 0.09), vec3f(0.96, 0.62, 0.20), 0.5 * (h.x + yarn)); } if (cord == 0u && yarn > 0.55) { c = vec3f(0.24, 0.006, 0.022); }
  return Fibre(c * (0.72 + 0.4 * h.z), silk.rough * (0.85 + 0.35 * h.y), silk.sheen * (0.7 + 0.6 * h.z), silk.gloss, 0.8, 0.0, vec3f(0.0)); }`;

export default {
  id: '49-silk-threads', number: 49, title: 'Silk Threads', category: 'Matter and materials',
  summary: 'A rope of crimson and gold silk draws itself into a knot, then springs open into its filaments. Every fibre is geometry; the knot is a simulated rod in contact with itself.',
  techniques: ['Position-based elastic rod with self-contact', 'Hierarchical fibre laying (filament, yarn, cord, rope)', 'Deep opacity map self-shadowing', 'Anisotropic and transmissive fibre scattering', 'Per-fibre lens sampling'], seed: 5,
  params: {
    key: { label: 'Key light', value: 1, min: 0, max: 4 },
    rim: { label: 'Rim light', value: 1, min: 0, max: 4 },
    fill: { label: 'Room light', value: 1, min: 0, max: 4 },
    thread: { label: 'Filament thickness', value: 1, min: 0.4, max: 3 },
    sheen: { label: 'Silk lustre', value: 5, min: 0, max: 12 },
    rough: { label: 'Lustre width', value: 0.3, min: 0.12, max: 0.8 },
    lay: { label: 'Twist of the rope', value: 3.2, min: 0, max: 7, help: 'radians per unit length' },
    loosen: { label: 'Loose fibres', value: 1.5, min: 0, max: 4 },
    pull: { label: 'Pulling speed', value: 0.8, min: 0, max: 2 },
    bloom: { label: 'Opening of the lay', value: 1, min: 0, max: 2 },
  },
  quality: { preview: { strands: 16000, points: 56, shadow: 1024, subframes: 1 }, high: { strands: 42000, points: 72, shadow: 2048, subframes: 6 }, cinematic: { strands: 42000, points: 72, shadow: 2048, subframes: 16 } },
  post: { exposure: 0, bloom: 0.03, vignette: 0.3, contrast: 1.08, saturation: 1.08, grain: 0, ca: 0 },
  film: ['knot', 'open'],
  shots: {
    knot: { scene: 'knot', duration: 5, start: 2.3,
      camera: (t, { u }) => ({ eye: orbit([0, 0.05, 0], 4.7 - 1.2 * ease.inOut(u), -13 + 27 * u, 9 - 4 * u), target: [0.05, 0.05, 0], fov: 30, roll: -9 + 3 * u, aperture: 0.034, focus: 4.35 - 1.2 * ease.inOut(u) }) },
    open: { scene: 'open', duration: 5,
      camera: (t, { u }) => ({ eye: orbit([0, 0, 0], 3.4 - 0.25 * u, 34 - 22 * u, -8 + 10 * u), target: [0.02, 0.05 + 0.05 * ease.inOut(u), 0], fov: 36, roll: 16, aperture: 0.03, focus: 3.05 - 0.25 * u }) },
  },
  async create({ gpu, params, q, width, height, shot, view }) {
    const knot = shot.scene === 'knot', count = Math.round(q.strands * (knot ? 1 : 0.10)), rod = new RopeRod(knot ? { radius: 3 * CORD, path: overhand({ size: 0.9, tail: 4 }) } : { radius: 3 * CORD, nodes: 100, path: [[-5, 0, 0], [5, 0, 0]] });
    const rope = new SilkRope(gpu, { strands: count, points: q.points, nodes: rod.n }), rig = new LightRig(gpu, { size: q.shadow, layers: 8, lights: 4 }), M = gpu.uniforms('SilkU', { rough: 'f32', sheen: 'f32', gloss: 'f32' });
    const silk = new SilkRenderer(gpu, { width, height, points: q.points, rig, subdivide: 2, material, params: M }).set({ pts: rope.pts, strands: count }), back = new Backdrop(gpu), step = new FixedStep(1 / 60);
    const mid = rod.length / 2, half = knot ? 8 : 0.9, dur = shot.duration;
    return {
      update({ dt }) { if (knot) for (let n = step.steps(dt); n--;) rod.step(step.h, { pull: params.pull }); },
      render({ target, view, time, t }) {
        const u = t / dur, dome = { dome: (d) => V.mul(room(d), params.fill) };
        const sweep = ease.inOut(u);
        rig.set({ center: [0, 0, 0], radius: 2.6, span: 1.4, contact: 0.006, lights: [
          { position: [4.6 - 3.0 * sweep, 3.6, 2.6], color: V.mul([1.0, 0.80, 0.58], (knot ? 11 : 5) * params.key), size: 0.45 },
          { position: knot ? [-3.8, 2.4, -4.2] : [-2.6 + 2.4 * sweep, 1.5, -4.2], color: V.mul(knot ? [0.72, 0.80, 1.0] : [1.0, 0.84, 0.66], (knot ? 11 : 16) * params.rim), size: 0.4 }, dome, dome] });
        const bloom = knot ? 0 : params.bloom * (0.22 + 0.95 * ease.inOut((t + 0.9) / 4.4));
        rope.setLine(rod.pack(step.alpha), rod.contacts());
        rope.update({ time, seg: rod.seg, start: mid - half, end: mid + half, reach: knot ? 2.2 : 4.6, radius: (knot ? 0.00105 : 0.0015) * params.thread * Math.sqrt(46000 / q.strands), cord: CORD, lay: params.lay, turn: 0.15 * time, loosen: params.loosen, slack: knot ? 1 - 0.9 * sstep(0, 0.85, u) : 0.4,
          bloom, bloomAt: mid, bloomWidth: 0.75, unwind: bloom * 1.5, draw: knot ? 0 : 0.25 * t });
        M.set({ rough: params.rough, sheen: params.sheen, gloss: knot ? 0.65 : 0.45 });
        rig.update({ view, casters: [silk] }); back.draw(target, view, { level: 2.6, blur: 0.34, glow: 0.3 }); silk.render({ target, view });
      },
      dispose() { for (const x of [rope, rig, M, silk, back]) x.destroy(); },
    };
  },
};
