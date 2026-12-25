/** Clockwork Spill: thousands of watch parts on wet slate. Demonstrates lib/raster end to end. */
import { SceneRenderer, Environment, INSTANCE_FLOATS } from '../index.js';
import { ease, track, drift, lerp } from '../../../core/math.js';
import { PARTS, spill, pose } from './parts.js';

const metalWGSL = /* wgsl */`
// data.x roughness, data.y wear. Turned/brushed finish follows the part's own axis; oxide sits in low-frequency patches.
fn material(in: Frag, s: ptr<function, Surface>) {
  let q = in.local * 1.0 + in.data.y * 37.0; let flat = smoothstep(0.7, 0.95, abs(in.localNormal.y)); let rad = length(in.local.xz);
  let patches = fbm(q * 2.3, 4); let wear = smoothstep(0.05, 0.55, patches + 0.45 * (in.data.y - 0.5));
  let circ = localToWorldDir(in, vec3f(-in.local.z, 0.0001, in.local.x));
  (*s).tangent = circ; (*s).anisotropy = 0.55 * flat;
  // concentric tool marks, faded when they would alias
  let f = detailFade(in.footprint, 0.035); let g = sin(rad * 180.0 + 3.0 * gnoise(q * 5.0)) * 0.5 + 0.35 * gnoise(vec3f(rad * 90.0, in.data.y * 9.0, 0.0));
  (*s).normal = bumpNormal(in.normal, localToWorldDir(in, vec3f(in.local.x, 0.0001, in.local.z)) * g * 0.05 * f * flat);
  let smudge = 0.5 + 0.5 * gnoise(q * 4.7 + 9.0);
  (*s).roughness = clamp(in.data.x * (0.75 + 0.6 * smudge) + 0.22 * wear, 0.1, 0.8);
  (*s).albedo *= mix(vec3f(1.0), vec3f(0.42, 0.33, 0.25), wear * 0.75) * (0.9 + 0.1 * smudge);
  (*s).metallic = 1.0 - 0.35 * wear;
}`;
const floorWGSL = /* wgsl */`
fn material(in: Frag, s: ptr<function, Surface>) {
  let p = in.world; let big = fbm(vec3f(p.x, 0.0, p.z) * 0.16 + 3.7, 5); let mid = gnoised(vec3f(p.x, 0.0, p.z) * 1.1); let fine = gnoised(vec3f(p.x, 0.3, p.z) * 7.0); let grit = gnoised(vec3f(p.x, 0.7, p.z) * 26.0);
  let ff = detailFade(in.footprint, 0.14); let fg = detailFade(in.footprint, 0.038);
  let cleft = ridged(vec3f(p.x, 0.0, p.z * 1.7) * 0.22 + 11.0, 4);
  (*s).albedo = mix(vec3f(0.030, 0.032, 0.036), vec3f(0.062, 0.060, 0.058), smoothstep(-0.3, 0.5, big + 0.35 * fine.w * ff)) * (0.75 + 0.5 * grit.w * fg);
  (*s).roughness = 0.55 + 0.12 * fine.w;
  (*s).normal = bumpNormal(in.normal, vec3f(1.0, 0.0, 1.0) * (0.05 * mid.xyz + 0.05 * fine.xyz * ff + 0.06 * grit.xyz * fg) );
  let level = big + 0.10 * mid.w + 0.05 * fine.w * ff - 0.25 * (cleft - 0.55);
  let w = 1.0 - smoothstep(mat.dry - 0.10, mat.dry + 0.34, level);
  let rip = gnoised(vec3f(p.x * 0.9, in.time * 0.35, p.z * 0.9)); let rip2 = gnoised(vec3f(p.x * 2.6, in.time * 0.6 + 5.0, p.z * 2.6));
  applyWetness(s, 0.35 + 0.65 * w, 0.8, bumpNormal(in.normal, vec3f(1.0, 0.0, 1.0) * (rip.xyz * 0.0022 + rip2.xyz * 0.0016)));
}`;
const envWGSL = /* wgsl */`
#include <studio>
#include <noise>
// A dark workshop: long cold strip behind, small warm lamp to the left, faint ceiling.
fn env(d: vec3f) -> vec3f {
  var c = mix(vec3f(0.0018, 0.0021, 0.0028), vec3f(0.03, 0.034, 0.042), smoothstep(0.05, 1.0, d.y));
  c += vec3f(0.72, 0.86, 1.0) * 5.0 * softbox(d, normalize(vec3f(0.25, 0.42, -0.9)), vec3f(0.0, 1.0, 0.0), vec2f(1.1, 0.07), 0.03);
  c += vec3f(1.0, 0.74, 0.5) * 3.2 * softbox(d, normalize(vec3f(-0.95, 0.35, 0.1)), vec3f(0.0, 1.0, 0.0), vec2f(0.12, 0.35), 0.05);
  c += vec3f(0.85, 0.92, 1.0) * 0.55 * softbox(d, normalize(vec3f(0.15, 1.0, 0.35)), vec3f(0.0, 0.0, 1.0), vec2f(0.7, 0.5), 0.3);
  return c;
}`;
const fogWGSL = /* wgsl */`fn fogDensity(p: vec3f, time: f32) -> f32 { let q = p * 0.13 + vec3f(time * 0.06, -time * 0.02, 0.0); return clamp(0.75 + 1.5 * fbm(q, 3), 0.05, 3.0); }`;

export default {
  id: 'raster-demo', number: 0, title: 'Clockwork Spill', category: 'Library: raster', seed: 11,
  summary: 'Thousands of machined watch parts on wet slate, lit from behind. Every reflection, shadow and blur comes from lib/raster.',
  techniques: ['GGX with multiscatter compensation', 'PCSS shadows', 'GTAO with bent normals', 'Stochastic planar reflections', 'Volumetric light'],
  params: {
    parts: { label: 'Parts', value: 4200, min: 500, max: 12000, step: 100, restart: true }, wetness: { label: 'Standing water', value: -0.12, min: -0.6, max: 0.6 }, rim: { label: 'Rim light', value: 1, min: 0, max: 3 }, key: { label: 'Warm side light', value: 1, min: 0, max: 3 },
    fog: { label: 'Haze', value: 1, min: 0, max: 4 }, env: { label: 'Environment', value: 1, min: 0, max: 3 },
  },
  quality: { preview: { scale: 0.75, shadowSize: 1024 }, high: { subframes: 6 }, cinematic: { subframes: 18 } },
  post: { exposure: 0.1, bloom: 0.045, bloomRadius: 0.5, halation: 0.01, vignette: 0.35, contrast: 1.12, grain: 0.016 },
  film: ['macro', 'rise', 'inside'],
  shots: {
    macro: { duration: 6, camera: (t, { u }) => { const k = ease.inOut(u); return { eye: [lerp(-1.6, 1.5, k), lerp(1.15, 1.9, k), lerp(12.6, 9.6, k)], target: [lerp(0.9, -0.2, k), lerp(-0.05, -0.1, k), lerp(3.2, 0.6, k)], fov: 24, focus: track([[0, 5.2], [0.35, 5.6], [0.75, 10.5], [1, 10.8]])(u), aperture: 0.085, near: 0.2, far: 400 }; } },
    rise: { duration: 9, timeScale: 0.85, params: { fog: 2 }, post: { exposure: 0.45 }, camera: (t, { u }) => { const d = drift(t * 0.5, 2), k = ease.inOut(u); return { eye: [lerp(-7, -11.5, k) + d[0] * 0.1, lerp(1.5, 2.3, k) + d[1] * 0.05, lerp(17, 23, k)], target: [lerp(-0.5, 1.2, k), lerp(0.9, 5.6, k), -3], fov: lerp(32, 38, k), focus: lerp(19, 27, k), aperture: 0.09, near: 0.3, far: 400 }; } },
    inside: { duration: 5, start: 6.5, post: { exposure: 0.4 }, camera: (t, { u }) => { const a = 0.5 + u * 0.5; return { eye: [Math.sin(a) * 10.5, 3.2 + u * 1.2, -3 + Math.cos(a) * 10.5], target: [0.4, 4.4 + u, -3], fov: 33, roll: -4 + 5 * u, focus: 8.6, aperture: 0.13, near: 0.2, far: 400 }; } },
  },
  async create({ gpu, view, width, height, params, q, rng, shotName }) {
    const r = new SceneRenderer(gpu, { width, height, shadowSize: q.shadowSize || 2048, aoRadius: 0.5, ssrDistance: 6, ssrThickness: 0.12, reflectionSamples: 2, planar: { height: 0, tolerance: 0.03, scale: 1 }, shadowUpdate: shotName === 'macro' ? 'manual' : 'always' });
    r.setEnvironment(new Environment(gpu, { width: 1024, code: envWGSL })); r.background = { color: [0.0018, 0.0021, 0.0028] };
    const rim = { type: 'spot', position: [9, 13, -30], target: [0, 0.5, -2], color: [0.78, 0.89, 1], angle: 27, penumbra: 0.5, radius: 0.55, near: 6, far: 90, volumetric: 1 };
    const key = { type: 'spot', position: [-19, 7.5, 3], target: [0, 2.2, -1], color: [1, 0.7, 0.42], angle: 34, penumbra: 0.7, radius: 0.5, near: 3, far: 70, volumetric: 0.35 }; r.lights = [rim, key];
    const metal = r.material({ metallic: 1, roughness: 0.3, wgsl: metalWGSL }), ruby = r.material({ albedo: [0.16, 0.003, 0.01], roughness: 0.25, clearcoat: 1, clearcoatRoughness: 0.05, translucency: [0.3, 0.006, 0.02], scatterDistance: 0.09 }), slate = r.material({ wgsl: floorWGSL, uniforms: { dry: ['f32', 0] } });
    r.add({ mesh: { positions: new Float32Array([-200, 0, -200, -200, 0, 200, 200, 0, -200, 200, 0, 200]), normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2, 2, 1, 3]) }, material: slate, reflect: false, castShadow: false });
    const all = spill(rng(5), { count: params.parts,
      // bare rivers of wet stone wind through the spill
      keep: (x, z, R) => { const f = Math.sin(x * 0.42 + 1.3 * Math.sin(z * 0.31)) + Math.sin(z * 0.55 - 0.9 * Math.sin(x * 0.27 + 1)); return Math.abs(f) > 0.3 + 0.12 * R || Math.hypot(x, z) > 30; },
      fixed: [{ type: 'wheel', s: 1.7, x: 0.2, z: 0.4, color: 'BRASS' }, { type: 'jewel', s: 1.0, x: 0.2, z: 0.4, y: 0.136, color: undefined }, { type: 'pinion', s: 1.05, x: -1.95, z: 1.5, color: 'STEEL' }, { type: 'bolt', s: 1.05, x: 2.35, z: 1.5, color: 'BLUED' }, { type: 'ball', s: 1.25, x: 1.1, z: 2.75 }, { type: 'jewel', s: 1.1, x: -0.55, z: 3.1 }] }), sets = Object.keys(PARTS).map((type) => { const list = all.filter((e) => e.type === type), data = new Float32Array(list.length * INSTANCE_FLOATS); return { list, data, item: r.add({ mesh: PARTS[type].mesh(), material: type === 'jewel' ? ruby : metal, instances: pose(list, data, 0, null) }) }; });
    console.log(`parts ${all.length}, triangles ${Math.round(sets.reduce((a, s) => a + s.list.length * s.item.mesh.count / 3, 0))}`);
    const lift = shotName === 'macro' ? null : { t0: 0.3, speed: 7.5, center: [0, -3], height: 10 };
    return { lens: 'global',
      render({ target, time, sub, camera }) {
        if (lift) for (const s of sets) s.item.setInstances(pose(s.list, s.data, time, lift));
        rim.intensity = 2500 * params.rim; key.intensity = 800 * params.key; r.envIntensity = params.env; slate.set({ dry: params.wetness }); r.fog = params.fog > 0 ? { density: 0.0022 * params.fog, height: 0.5, falloff: 0.11, g: 0.62, ambient: 0.6, maxDistance: 75, steps: 24, scale: 0.5, wgsl: fogWGSL } : null;
        r.render({ view, target, time, sub, camera });
      }, dispose() { r.destroy(); } };
  },
};
