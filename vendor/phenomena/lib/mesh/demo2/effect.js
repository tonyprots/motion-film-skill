/** Gilding: liquid gold creeps over a ceramic knot. Written from the README alone: mesh → distance volume → field → isosurface → indirect draw. */
import { torusKnot, curve, tube, transform, samplePoints, icosphere, GpuMesh, MeshSDF, Isosurface, fitGrid } from '../index.js';
import { createEnvironment } from '../../env/index.js';
import { orbit, ease } from '../../../core/math.js';

const vec = (v) => `vec3f(${v.map((x) => x.toFixed(6)).join(', ')})`;
/** Distance to the voxelised mesh. Outside its grid: distance to the box plus the value on the face. */
const solid = (grid, group, binding) => /* wgsl */`
@group(${group}) @binding(${binding}) var solidTex: texture_3d<f32>; @group(${group}) @binding(${binding + 1}) var solidSmp: sampler;
fn solidDistance(p: vec3f) -> f32 { let lo = ${vec(grid.min)}; let hi = ${vec(grid.max)}; let q = clamp(p, lo, hi); return textureSampleLevel(solidTex, solidSmp, (q - lo) / (hi - lo), 0.0).r + distance(p, q); }`;

export default {
  id: 'mesh-gilding', number: 0, title: 'Gilding', category: 'Library', summary: 'A mesh voxelised to a distance field, coated by a growing isosurface.', techniques: ['Mesh to SDF', 'Marching cubes'], seed: 7,
  params: { film: { label: 'Film thickness', value: 0.02, min: 0.004, max: 0.05 }, rough: { label: 'Gold roughness', value: 0.17, min: 0.03, max: 0.6 } },
  quality: { preview: { grid: 128, rays: 2 }, high: { grid: 192, rays: 3, subframes: 4 }, cinematic: { grid: 256, rays: 6, subframes: 16 } },
  post: { exposure: 0.35, bloom: 0.04, vignette: 0.3, contrast: 1.08 }, film: ['creep', 'macro'],
  shots: {
    creep: { duration: 7, camera: (t, { u }) => ({ eye: orbit([0, 0.62, 0], 3.3 - 0.35 * ease.inOut(u), -28 + 40 * ease.inOut(u), 17), target: [0, 0.58, 0], fov: 32, aperture: 0.012, focus: 2.75 }) },
    macro: { duration: 5, start: 2.2, timeScale: 0.35, camera: (t, { u }) => ({ eye: orbit([0.1, 0.72, 0.2], 1.35, 16 - 14 * u, 20), target: [0.1, 0.72, 0.2], fov: 30, aperture: 0.004, focus: 1.12 }) },
  },
  async create({ gpu, params, q, width, height, rng: makeRng }) {
    const rng = makeRng();
    const knot = transform(tube(curve(torusKnot({ p: 2, q: 3, radius: 0.6, tube: 0.27 }), { samples: 400, closed: true }), { radius: 0.145, segments: 48, closed: true }), { translate: [0, 0.6, 0] });
    const gm = new GpuMesh(gpu, knot), grid = fitGrid(knot, { resolution: 192 }), sdf = await new MeshSDF(gpu, grid).build(gm), smp = gpu.samplers.linear;
    const F = gpu.uniforms('FieldU', { front: 'f32', film: 'f32', time: 'f32' });
    const pad = 0.12, min = grid.min.map((x) => x - pad), max = grid.max.map((x) => x + pad), n = q.grid, cell = Math.max(...max.map((x, k) => x - min[k])) / n, dims = max.map((x, k) => Math.ceil((x - min[k]) / cell)), top = min.map((x, k) => x + dims[k] * cell);
    const FRONT = /* wgsl */`
fn gold(p: vec3f, front: f32) -> f32 { // how far the gilding front has passed p: > 0 is covered
  let h = p.y * 0.8 + 0.25 * p.x + 0.2 * gnoise(p * 3.1 + 4.0) + 0.07 * gnoise(p * 9.0) + 0.03 * gnoise(p * 23.0); return h - front; }`;
    const iso = new Isosurface(gpu, { dims, min, max: top, lipschitz: 2, field: /* wgsl */`
#include <noise>
${F.wgsl}
@group(1) @binding(0) var<uniform> f: FieldU;
${solid(grid, 1, 1)}
${FRONT}
fn isoField(p: vec3f) -> f32 {
  let d = solidDistance(p); if (d > 0.15) { return d - 0.1; }
  let g = gold(p, f.front); let body = smoothstep(0.0, 0.05, g); let rim = exp(-pow((g - 0.035) / 0.03, 2.0));   // surface tension piles the metal up at the front
  return d - f.film * (0.55 * body + 0.9 * rim) * (1.0 + 0.35 * gnoise(p * 7.0 - vec3f(0.0, f.time * 0.12, 0.0))) - 0.0015 * gnoise(p * 60.0) * (1.0 - body); }
fn isoAttribute(p: vec3f, n: vec3f) -> f32 { return clamp(gold(p, f.front) * 20.0, -1.0, 1.0); }` });
    const spots = samplePoints(knot, 1400, { rng, density: (p) => 0.15 + 0.85 * Math.max(0, Math.sin(p[0] * 9) * Math.sin(p[1] * 11 + 1) * Math.sin(p[2] * 8)) }), S = new Float32Array(1400 * 4); for (let i = 0; i < 1400; i++) { S.set(spots.positions.subarray(i * 3, i * 3 + 3), i * 4); S[i * 4 + 3] = 0.004 + 0.02 * rng() ** 3; }
    const beads = gpu.buffer(S), ball = new GpuMesh(gpu, icosphere({ detail: 4 })), env = createEnvironment(gpu, 'windowLoft', { rotation: 60 }), depth = gpu.texture({ size: [width, height], format: 'depth32float' }), D = gpu.uniforms('Look', { rough: 'f32', front: 'f32' });
    const code = /* wgsl */`
#include <view>
#include <noise>
#include <env>
${D.wgsl}
@group(0) @binding(0) var<uniform> view: View; @group(0) @binding(1) var<uniform> look: Look; @group(0) @binding(2) var<storage, read> positions: array<vec4f>; @group(0) @binding(3) var<storage, read> normals: array<vec4f>; @group(0) @binding(4) var<storage, read> beads: array<vec4f>;
${solid(grid, 0, 5)}
${FRONT}
struct VO { @builtin(position) pos: vec4f, @location(0) p: vec3f, @location(1) n: vec3f, @location(2) gold: f32 };
fn out(p: vec3f, n: vec3f, g: f32) -> VO { var o: VO; o.pos = view.viewProj * vec4f(p, 1.0); o.p = p; o.n = n; o.gold = g; return o; }
@vertex fn vs(@builtin(vertex_index) i: u32) -> VO { return out(positions[i].xyz, normals[i].xyz, positions[i].w); }
@vertex fn vsBead(@builtin(vertex_index) i: u32, @builtin(instance_index) k: u32) -> VO { let b = beads[k]; let s = b.w * smoothstep(-0.32, -0.05, gold(b.xyz, look.front)); return out(b.xyz + positions[i].xyz * s, normals[i].xyz, 1.0); }
@vertex fn vsFloor(@builtin(vertex_index) i: u32) -> VO { let c = array<vec2f, 6>(vec2f(-1.0), vec2f(-1.0, 1.0), vec2f(1.0), vec2f(-1.0), vec2f(1.0), vec2f(1.0, -1.0)); return out(vec3f(c[i].x * 14.0, 0.0, c[i].y * 14.0), vec3f(0.0, 1.0, 0.0), -9.0); }
fn march(o: vec3f, d: vec3f) -> f32 { var t = 0.02; for (var i = 0; i < 40; i++) { let h = solidDistance(o + d * t) - 0.004; if (h < 0.002) { return t; } t += max(h, 0.006); if (t > 2.6) { break; } } return -1.0; }
fn solidNormal(p: vec3f) -> vec3f { let e = 0.008; return normalize(vec3f(solidDistance(p + vec3f(e, 0.0, 0.0)) - solidDistance(p - vec3f(e, 0.0, 0.0)), solidDistance(p + vec3f(0.0, e, 0.0)) - solidDistance(p - vec3f(0.0, e, 0.0)), solidDistance(p + vec3f(0.0, 0.0, e)) - solidDistance(p - vec3f(0.0, 0.0, e))) + 1e-9); }
// One bounce: what a ray that hits the knot at p sees there.
fn second(p: vec3f, d: vec3f) -> vec3f { let n = solidNormal(p); let r = reflect(d, n); let g = smoothstep(0.0, 0.01, gold(p, look.front)); let up = 0.25 + 0.75 * smoothstep(-0.5, 0.6, r.y); return mix(vec3f(0.035) * envDiffuse(n), vec3f(1.0, 0.71, 0.33) * min(envSample(r, 2.5), vec3f(5.0)) * up * 0.6, g); }
@fragment fn fs(in: VO) -> @location(0) vec4f {
  var s = seedPixel(vec2u(in.pos.xy), view.seed); let v = normalize(view.eye - in.p); var n = normalize(in.n); let p = in.p; var alb = vec3f(1.0, 0.71, 0.33); var metal = 1.0; var rough = look.rough;
  if (in.gold < -5.0) { alb = vec3f(0.055, 0.05, 0.046) * (1.0 + 0.35 * fbm(p * 5.0, 4)); metal = 0.0; rough = 0.42 + 0.2 * fbm(p * 3.0, 4); n = normalize(n + 0.02 * vec3f(gnoise(p * 30.0), 0.0, gnoise(p.zyx * 31.0))); }
  else { let g = smoothstep(0.03, 0.12, in.gold); let c = mix(vec3f(0.028, 0.032, 0.036), vec3f(0.05, 0.047, 0.043), 0.5 + fbm(p * 9.0, 4)); alb = mix(c, alb, g); metal = g; rough = mix(0.5 + 0.15 * fbm(p * 16.0, 3), rough + 0.09 * fbm(p * 12.0, 4), g); }
  let B = onb(n); let a = max(rough * rough, 0.002); let f0 = mix(vec3f(0.04), alb, metal); let ve = transpose(B) * v; let o = p + n * 0.012; var c = vec3f(0.0);
  for (var i = 0; i < ${q.rays}; i++) {
    let d = cosineDir(n, rand2(&s)); if (march(o, d) < 0.0) { c += (1.0 - metal) * alb * envSample(d, 4.0) * select(1.0, 0.4, d.y < 0.0) / ${q.rays}.0; }
    let h = sampleVNDF(vec3f(ve.xy, max(ve.z, 0.02)), a * 0.7, rand2(&s)); let r = B * reflect(-ve, h); let F = fresnelSchlick(max(dot(ve, h), 0.0), f0) * smithG1(max(dot(r, n), 1e-3), a); // part of the lobe is already in the prefiltered map
    if (dot(r, n) > 0.0) { var e = min(envSample(r, 0.75 * envLod(rough)), vec3f(9.0)); let t = march(o, r); if (t >= 0.0) { e = second(o + r * t, r); } else if (r.y < 0.0) { e = vec3f(0.035, 0.032, 0.03); } c += F * e / ${q.rays}.0; } }
  if (in.gold < -5.0) { c *= mix(1.0, 0.12, smoothstep(1.5, 6.0, length(p.xz))); }
  return vec4f(c, 1.0); }
@vertex fn vsBack(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(f32((i << 1u) & 2u) * 2.0 - 1.0, f32(i & 2u) * 2.0 - 1.0, 1.0, 1.0); }
@fragment fn fsBack() -> @location(0) vec4f { return vec4f(0.006, 0.0055, 0.005, 1.0); }`;
    const mk = (vs, o = {}) => gpu.raster({ code, vs, label: vs, depth: true, cull: 'back', ...o }), rs = mk('vs'), rb = mk('vsBead'), rf = mk('vsFloor', { cull: 'none' }), bg = mk('vsBack', { fs: 'fsBack', cull: 'none', depth: { write: false, compare: 'always' } });
    return { lens: 'global',
      render({ target, view, time }) {
        const front = 1.15 - 0.2 * time; F.set({ front, film: params.film, time }); D.set({ rough: params.rough, front });
        iso.run({ binds: { f: F, solidTex: sdf.texture, solidSmp: smp } });
        const b = { view, look: D, beads, solidTex: sdf.texture, solidSmp: smp, ...env.binds }, pass = gpu.pass(target, { depth });
        bg.draw(pass, b, 3); iso.draw(pass, rs, b); ball.draw(pass, rb, b, 1400); rf.draw(pass, b, 6); pass.end(); },
      dispose() { for (const x of [gm, sdf, iso, ball, beads, env, depth, F, D]) x.destroy(); } };
  },
};
