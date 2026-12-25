/** stage.js: the empty theatre around the silk. Black lacquer floor, a drawn curtain far behind, haze, and the lamp plan. */
import { SceneRenderer, Environment, shapes } from '../../lib/raster/index.js';

const envCode = /* wgsl */`
#include <studio>
fn env(d: vec3f) -> vec3f {
  var c = mix(vec3f(0.0016, 0.0015, 0.0018), vec3f(0.012, 0.011, 0.012), smoothstep(-0.1, 1.0, d.y));
  c += vec3f(1.0, 0.90, 0.80) * 0.9 * softbox(d, normalize(vec3f(-0.80, 0.55, 0.45)), vec3f(0.0, 1.0, 0.0), vec2f(0.30, 0.55), 0.10);
  c += vec3f(1.0, 0.88, 0.78) * 1.6 * softbox(d, normalize(vec3f(0.80, 0.35, -0.62)), vec3f(0.0, 1.0, 0.0), vec2f(0.13, 0.75), 0.05);
  c += vec3f(0.75, 0.85, 1.0) * 0.12 * softbox(d, normalize(vec3f(0.9, 0.2, 0.7)), vec3f(0.0, 1.0, 0.0), vec2f(0.25, 0.6), 0.15);
  return c;
}`;
const floorWGSL = /* wgsl */`
fn material(in: Frag, s: ptr<function, Surface>) {
  let p = in.world.xz; let board = p.x / 0.24; let id = floor(board); let e = abs(fract(board) - 0.5); let gap = smoothstep(0.5 - max(0.006, in.footprint * 3.0), 0.5, e) * detailFade(in.footprint, 0.1);
  let grain = gnoise(vec3f(p.x * 60.0 + id * 7.0, p.y * 1.5, id)) * detailFade(in.footprint, 0.03); let wear = fbm(vec3f(p * 0.9, id * 0.3), 4); let scuff = gnoise(vec3f(p.x * 9.0, p.y * 2.0, 3.0)) * detailFade(in.footprint, 0.2);
  (*s).albedo *= 1.0 + 0.5 * grain - 0.9 * gap; (*s).roughness = clamp(0.17 + 0.12 * wear + 0.04 * scuff + 0.05 * hash11(u32(id + 500.0)) + 0.25 * gap, 0.07, 0.7);
  (*s).ior = mix(1.5, 1.05, gap);
  (*s).normal = normalize(in.normal + vec3f(0.0035 * (hash11(u32(id + 900.0)) - 0.5) + 0.0016 * grain, 0.0, 0.0008 * scuff));
}`;

/** Pleated curtain, `width` wide, hanging from y = height to the floor. */
function curtain({ width, height, depth, pleats, seed = 0 }) {
  const n = pleats * 14, rows = 24, P = [], I = [];
  for (let j = 0; j <= rows; j++) for (let i = 0; i <= n; i++) { const u = i / n, v = j / rows, a = 6.2831853 * pleats * u + 1.3 * Math.sin(u * 23 + seed) + 0.25 * Math.sin(v * 4 + u * 40); P.push((u - 0.5) * width, v * height, depth * (Math.sin(a) + 0.35 * Math.sin(2.1 * a + 1)) * (1 - 0.35 * v)); if (i < n && j < rows) { const k = j * (n + 1) + i; I.push(k, k + 1, k + n + 1, k + 1, k + n + 2, k + n + 1); } }
  const p = Float32Array.from(P), N = new Float32Array(p.length); for (let j = 0; j <= rows; j++) for (let i = 0; i <= n; i++) { const k = j * (n + 1) + i, a = Math.max(0, i - 1) + j * (n + 1), b = Math.min(n, i + 1) + j * (n + 1), x = p[b * 3] - p[a * 3], z = p[b * 3 + 2] - p[a * 3 + 2], l = Math.hypot(x, z); N.set([-z / l, 0, x / l], k * 3); }
  return { positions: p, normals: N, indices: Uint32Array.from(I) };
}

export class Stage {
  constructor(gpu, { width, height, q, plinth, close }) {
    const r = (this.r = new SceneRenderer(gpu, { width, height, shadowSize: q.shadowSize || 2048, shadowTaps: q.taps || 14, blockerTaps: q.taps || 10, aoRadius: close ? 0.08 : 0.35, ssrDistance: close ? 0.6 : 2.5, ssrThickness: close ? 0.03 : 0.1, reflectionSamples: q.rays || 1, planar: close ? null : { height: 0, tolerance: 0.03, scale: 0.75 }, shadowUpdate: 'always' }));
    this.env = new Environment(gpu, { width: 1024, code: envCode }); r.setEnvironment(this.env); r.background = { color: [0.0012, 0.0011, 0.0013] };
    if (!close) {
      r.add({ mesh: shapes.plane({ size: [40, 40] }), material: r.material({ albedo: [0.018, 0.014, 0.012], roughness: 0.2, wgsl: floorWGSL }), reflect: false, castShadow: false });
      r.add({ mesh: curtain({ width: 26, height: 9, depth: 0.22, pleats: 46 }), material: r.material({ albedo: [0.05, 0.007, 0.009], roughness: 0.85, sheen: [0.10, 0.02, 0.022], sheenRoughness: 0.5, doubleSided: true }), castShadow: false, model: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -7.5, 1]) });
      const stone = r.material({ albedo: [0.02, 0.019, 0.02], roughness: 0.28 }); if (plinth) r.add({ mesh: shapes.cylinder({ radius: plinth.radius, height: plinth.height, bevel: 0.015, segments: 160 }), material: stone, instances: [{ position: [0, plinth.height / 2, 0] }] });
    }
  }
  dispose() { this.r.destroy(); this.env.destroy(); }
}
