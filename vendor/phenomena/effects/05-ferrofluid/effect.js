import { orbit, track, ease, sstep } from '../../core/math.js';
import { FixedStep } from '../../core/runner.js';
import { Rosensweig } from './rosensweig.js';
import { QuadtreeSurface, SURF_HIT } from './quadtree-surface.js';
import { SCENE_FIELDS, DISH, sceneWGSL } from './scene.js';

const FILM = 0.008;
/** Evaluates X(p) on the render grid from the simulated thickness (C2 cubic B-spline, interpolated between two solver steps). */
const meshCode = (S, W, verts, simN, simSize) => /* wgsl */`
${S.wgsl}
${W.wgsl}
@group(0) @binding(0) var<uniform> scene: ${S.name}; @group(0) @binding(1) var<uniform> m: ${W.name};
@group(0) @binding(2) var hA: texture_2d<f32>; @group(0) @binding(3) var hB: texture_2d<f32>;
@group(0) @binding(4) var<storage, read_write> outP: array<vec4f>;
${sceneWGSL}
fn bw(f: f32) -> vec4f { let g = 1.0 - f; return vec4f(g * g * g, 3.0 * f * f * f - 6.0 * f * f + 4.0, 3.0 * g * g * g - 6.0 * g * g + 4.0, f * f * f) / 6.0; }
fn thick(p: vec2f) -> f32 { let g = p * ${(simN / simSize)} + ${simN / 2 - 0.5}; let i = vec2i(floor(g)); let f = g - floor(g); let wx = bw(f.x); let wy = bw(f.y); var s = 0.0;
  for (var y = 0; y < 4; y++) { for (var x = 0; x < 4; x++) { let j = clamp(i + vec2i(x, y) - 1, vec2i(0), vec2i(${simN - 1})); s += wx[x] * wy[y] * mix(textureLoad(hA, j, 0).r, textureLoad(hB, j, 0).r, m.blend); } } return s; }
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) g: vec3u) { let V = ${verts}u; if (g.x >= V || g.y >= V) { return; }
  let p = m.center + (vec2f(g.xy) / f32(V - 1u) * 2.0 - 1.0) * m.half; let b = vec3f(p.x, substrate(p), p.y); if (m.steel > 0.5) { outP[g.y * V + g.x] = vec4f(b, 1.0); return; }
  let h = thick(p) * wettable(p) - ${FILM}; outP[g.y * V + g.x] = vec4f(b + growthDir(p) * h, h); }`;

const renderCode = (S, L, fluid, steel) => /* wgsl */`
#include <view>
#include <pbr>
#include <noise>
#include <color>
${S.wgsl}
${L.wgsl}
${SURF_HIT}
@group(0) @binding(0) var<uniform> view: View; @group(0) @binding(1) var<uniform> scene: ${S.name}; @group(0) @binding(2) var<uniform> l: ${L.name};
${fluid.wgsl('fluid', 3)}
${steel.wgsl('steel', 5)}
// The set: one huge luminous disc (the "sun") low in a dark red haze, plus two slim cool strip lights that draw a clean line down each flank.
fn sun(d: vec3f, rough: f32) -> vec3f {
  let a = acos(clamp(dot(d, l.sun.xyz), -1.0, 1.0)); let R = l.sun.w; let up = normalize(vec3f(0.0, 1.0, 0.0) - l.sun.y * l.sun.xyz); let y = clamp(dot(d, up) / sin(R) * 0.5 + 0.5, 0.0, 1.0); let f = 0.006 + 0.6 * rough;
  let disc = smoothstep(R + f, R - f, a) * R * R / (R * R + 0.35 * rough * rough); let e = d.y / 0.16;
  return l.key * (disc * mix(vec3f(0.85, 0.055, 0.012), vec3f(1.0, 0.31, 0.045), y * y * (3.0 - 2.0 * y))
    + l.haze * vec3f(0.30, 0.030, 0.012) * (0.42 * exp(-max(a - R, 0.0) * 5.0) + 0.20 * exp(-e * e) * exp(-a * 1.3))); }
fn strip(d: vec3f, az: f32, w: f32, rough: f32) -> f32 { let r = max(length(d.xz), 1e-3); let da = abs(atan2(d.x * cos(az) - d.z * sin(az), d.x * sin(az) + d.z * cos(az))); let f = 0.02 + rough;
  return smoothstep(w + f, w - f, da) * smoothstep(0.05 - 0.4 * rough, 0.18 + rough, d.y) * smoothstep(0.92 + rough, 0.55 - rough, d.y) * min(1.0, r * 4.0); }
fn lights(o: vec3f, d: vec3f, rough: f32) -> vec3f { let cool = vec3f(0.80, 0.90, 1.0);
  return sun(d, rough) + l.side * mix(1.0, 0.3, smoothstep(0.1, 0.2, rough)) * cool * (strip(d, l.rig + 1.75, 0.18, rough) + 0.55 * strip(d, l.rig - 1.35, 0.05, rough)) + l.front * cool * 0.1 * smoothstep(0.08, 0.7, d.y) * smoothstep(-0.5, 0.9, dot(d.xz, vec2f(sin(l.rig), cos(l.rig)))) + vec3f(0.004); }
fn nearestHit(o: vec3f, d: vec3f) -> vec2f { let a = trace_fluid(o, d, 1e6); let b = trace_steel(o, d, a.t); return vec2f(a.t, b.t); }
fn backdrop(d: vec3f) -> vec3f { return sun(d, 0.0) * smoothstep(-0.03, 0.0, d.y) + vec3f(0.0015); }
fn shade(o0: vec3f, d0: vec3f, s: ptr<function, u32>, rough0: ptr<function, bool>) -> vec3f {
  var o = o0; var d = d0; var thr = vec3f(1.0); var c = vec3f(0.0); var rough = 0.0;
  for (var i = 0; i < 5; i++) {
    let hf = trace_fluid(o, d, 1e5); let hs = trace_steel(o, d, hf.t); var t = min(hf.t, hs.t); let tp = select(1e6, (${DISH.table} - o.y) / d.y, d.y < -1e-5);
    if (i == 0) { *rough0 = tp < t || hs.t < hf.t; }
    if (tp < t) { // table: honed dark slate
      let P = o + d * tp; let rr = length(P.xz); let fade = exp(-pow(rr / 150.0, 4.0)); if (i == 0) { c += thr * (1.0 - fade) * backdrop(d); } if (fade < 0.01) { return c; }
      let g = fbm(vec3f(P.xz * 0.9, 1.0), 5); let g2 = gnoise(vec3f(P.xz * 14.0, 3.0)); let ro = 0.26 + 0.10 * g; let n = normalize(vec3f(0.012 * g2, 1.0, 0.012 * gnoise(vec3f(P.zx * 14.0, 8.0))));
      let h = sampleVNDF(vec3f(dot(-d, vec3f(1.0, 0.0, 0.0)), dot(-d, vec3f(0.0, 0.0, 1.0)), -d.y), ro * ro * 0.7, rand2(s)); let F = 0.045 + 0.955 * pow(1.0 - clamp(-d.y, 0.0, 1.0), 5.0) * 0.6;
      let ld = l.sun.xyz; let sh = nearestHit(P + vec3f(0.0, 1e-3, 0.0), normalize(ld + 0.25 * (rand3(s) - 0.5))); c += thr * l.key * vec3f(0.0022, 0.0003, 0.0001) * (1.0 + 0.5 * g) * select(0.0, 1.0, min(sh.x, sh.y) > 9e4) * exp(-rr * rr * 0.004);
      thr *= F * fade; rough = max(rough, ro); o = P + vec3f(0.0, 1e-3, 0.0); d = reflect(d, normalize(vec3f(h.x, h.z, h.y) + n - vec3f(0.0, 1.0, 0.0))); d.y = abs(d.y); d = normalize(d); continue; }
    if (t > 9e4) { if (i == 0) { return backdrop(d); } return c + thr * lights(o, d, rough); }
    let P = o + d * t;
    if (hf.t <= hs.t) {
      var n = normal_fluid(hf); if (dot(n, d) > 0.0) { n = normalize(n - 1.02 * dot(n, d) * d); }
      let F = fresnelDielectric(dot(n, d), l.ior); c += thr * (1.0 - F) * vec3f(0.0012, 0.0008, 0.0005);
      thr *= F; o = P + n * 4e-4; d = normalize(reflect(d, n)); if (max(thr.r, thr.b) < 0.002) { return c; } rough = max(rough, 0.004); continue; }
    // brushed stainless steel: anisotropic lobe along the lathe direction
    var n = normal_steel(hs); if (dot(n, d) > 0.0) { n = normalize(n - 1.02 * dot(n, d) * d); } let r = length(P.xz); let tang = normalize(vec3f(-P.z, 0.0, P.x) + 1e-5); let bt = normalize(cross(n, tang)); let tt = cross(bt, n);
    let br = gnoise(vec3f(r * 95.0, atan2(P.z, P.x) * 5.0, 2.0)) + 0.6 * gnoise(vec3f(r * 230.0, atan2(P.z, P.x) * 9.0, 5.0)); let ar = 0.045 + 0.01 * br; let u = rand2(s); let ve = vec3f(dot(-d, tt), dot(-d, bt), dot(-d, n));
    let h = sampleVNDF(ve, ar, u); let hn = normalize(tt * h.x * 0.45 + bt * (h.y * 1.35 + 0.012 * br) + n * h.z); d = reflect(d, hn); if (dot(d, n) < 0.0) { d = reflect(d, n); }
    thr *= mix(vec3f(0.56, 0.55, 0.53), vec3f(1.0), pow(1.0 - clamp(ve.z, 0.0, 1.0), 5.0)) * (0.92 + 0.08 * br); rough = max(rough, 0.22); o = P + n * 6e-4; d = normalize(d); }
  return c; }
// Glossy first hits (steel, slate) take gloss samples, the mirror liquid only spp for depth of field.
@fragment fn fs(in: FsIn) -> @location(0) vec4f { let px = vec2u(in.pos.xy); var s = seedPixel(px, view.seed); var c = vec3f(0.0); var n = 0.0; var glossy = false; let shift = hash33(vec3i(vec2i(px), i32(view.frame))).xy;
  for (var k = 0u; k < l.gloss; k++) { let id = f32(view.sub * l.gloss + k); let lens = fract(shift + id * vec2f(0.7548776662, 0.5698402910)); let ray = cameraRay(view, in.uv, lens); // R2 sequence over all lens samples of the frame
    c += min(shade(ray.o, ray.d, &s, &glossy), vec3f(12.0)); n += 1.0; if (!glossy && k + 1u >= l.spp) { break; } } return vec4f(c / n, 1.0); }`;

export default {
  id: '05-ferrofluid', number: 5, title: 'Ferrofluid in a Magnetic Field', category: 'Fluid dynamics',
  summary: 'A black magnetic liquid turns into a crown of spikes. The free surface is solved from magnetic traction, gravity and surface tension, then ray traced as a dark mirror in front of one huge red sun.',
  techniques: ['Rosensweig instability', 'Multilevel surface-charge summation', 'FFT semi-implicit capillarity', 'Quadtree surface ray tracing'], seed: 5,
  params: {
    field: { label: 'Field strength', value: 1, min: 0, max: 1.8, help: 'Multiplies the directed field ramp.' },
    sigma: { label: 'Surface tension (dyn/cm)', value: 21, min: 12, max: 60 },
    chi: { label: 'Tip magnetisation gain', value: 3, min: 0, max: 4 },
    gather: { label: 'Pull towards magnets', value: 1, min: 0, max: 5 },
    damping: { label: 'Damping (1/s)', value: 9, min: 2, max: 40 },
    splay: { label: 'Field-line splay', value: 0.8, min: 0, max: 1.2 },
    fill: { label: 'Pool depth (cm)', value: 0.4, min: 0.15, max: 0.7, restart: true },
    order: { label: 'Pole plate bias', value: 0.05, min: 0, max: 0.2, help: 'Hexagonal modulation of the field. 0 lets the lattice order itself.' },
    pitch: { label: 'Pole pin pitch (cm)', value: 1.05, min: 0.8, max: 1.5 },
    key: { label: 'Sun disc', value: 3, min: 0, max: 10 }, haze: { label: 'Red haze', value: 1, min: 0, max: 3 }, side: { label: 'Cool strips', value: 5, min: 0, max: 20 }, front: { label: 'Front fill', value: 2, min: 0, max: 15 },
  },
  quality: { preview: { grid: 512, cells: 512, hz: 240, spp: 1, gloss: 1 }, high: { grid: 1024, cells: 1024, hz: 480, spp: 1, gloss: 3, subframes: 4 }, cinematic: { grid: 1024, cells: 2048, hz: 480, spp: 3, gloss: 6, subframes: 16 } },
  post: { exposure: 0, bloom: 0.02, bloomRadius: 0.4, vignette: 0.3, contrast: 1.12, saturation: 1.08, grain: 0.014 },
  film: ['crown', 'lattice', 'tip'],
  shots: {
    // The pool is a perfect mirror for the sun; the field comes on and a hexagonal crown breaks it.
    crown: { duration: 5, params: { splay: 0.55, front: 3 }, depth: 3.6, turn: () => 0.42, sun: [180, 5, 8], field: (t) => 1.4 * sstep(0.2, 3.0, t), magnets: () => [[0, 0, 1], [0, 0, 0]],
      camera: (t, { u }) => { const e = ease.inOut(u * 1.1); return { eye: orbit([0, 0.7, 0], 12.4 - 3 * e, -5 + 8 * u, 10.5 - 7 * e), target: [0, 0.95 + 1.0 * e, 0], fov: 32, aperture: 0.04, focus: 11.6 - 3 * e }; } },
    // From above: hexagons punch through the reflected disc, then the lattice turns with the pole plate.
    lattice: { duration: 5, start: 0.4, params: { splay: 0.4, chi: 1.6, key: 13, side: 24, haze: 0.5, front: 5 }, depth: 4.6, turn: (t) => 0.5 * ease.inOut((t - 2.4) / 3.2), sun: [180, 60, 13], field: (t) => 1.12 * sstep(0.2, 2.4, t), magnets: () => [[0, 0, 1], [0, 0, 0]],
      camera: (t, { u }) => ({ eye: orbit([0, 0, 0.35], 15.8 - 1.8 * ease.inOut(u), 0, 60), target: [0, 0.2, 0.45], fov: 34 }) },
    // One tip climbs in slow motion until it pierces the disc.
    tip: { duration: 4, start: 1.0, timeScale: (t) => 0.2 + 0.3 * sstep(0.8, 2.6, t), window: [0, 0, 3.4], params: { splay: 0.4, front: 2.5, chi: 4, sigma: 17 }, depth: 1.9, coil: 0.15, turn: () => Math.PI / 6, sun: [180, 2.6, 6], field: (t) => 2.25 * sstep(0, 1.8, t), magnets: () => [[0, 0, 1], [0, 0, 0]],
      camera: (t, { u }) => ({ eye: orbit([0, 1.3, 0], 5.4 - 0.6 * ease.inOut(u), -5 + 7 * ease.inOut(u), 5 - 6 * ease.inOut(u * 1.15)), target: [0, 1.1 + 0.3 * ease.inOut(u * 1.15), 0], fov: 22, aperture: 0.025 }) },
  },
  async create({ gpu, params, q, view, shot, seed }) {
    const S = gpu.uniforms('SceneU', SCENE_FIELDS), W = gpu.uniforms('WindowU', { center: 'vec2f', half: 'f32', blend: 'f32', steel: 'f32' }), L = gpu.uniforms('LightU', { sun: 'vec4f', key: 'f32', side: 'f32', rig: 'f32', front: 'f32', haze: 'f32', ior: 'f32', spp: 'u32', gloss: 'u32' });
    const magnets = shot.magnets, ramp = shot.field || (() => 1), size = 12.8;
    const setScene = (t) => { const [a, b] = magnets(t); S.set({ magA: [...a, 0], magB: [...b, 0], coil: shot.coil ?? 0.45, depth: shot.depth, order: params.order, pitch: params.pitch, turn: shot.turn(t), splay: params.splay }); };
    setScene(0); const [sa, se, sr] = shot.sun.map((x) => x * Math.PI / 180), sunDir = [Math.sin(sa) * Math.cos(se), Math.sin(se), Math.cos(sa) * Math.cos(se), sr];
    const sim = new Rosensweig(gpu, { N: q.grid, size, seed, scene: { wgsl: sceneWGSL, uniforms: S }, initial: `${params.fill.toFixed(4)} - substrate(p)` });
    const fluid = new QuadtreeSurface(gpu, q.cells), steel = new QuadtreeSurface(gpu, 1024), step = new FixedStep(1 / q.hz, 400); let simT = 0;
    const build = (s) => gpu.kernel({ label: 'surface', code: meshCode(S, W, s.verts, q.grid, size) }), kf = build(fluid), ks = build(steel);
    const draw = gpu.screen({ label: 'ferrofluid', code: renderCode(S, L, fluid, steel) });
    const mesh = (k, s, set) => { W.set(set); k.over({ scene: S, m: W, hA: sim.previous, hB: sim.height, outP: s.positions }, s.verts, s.verts); s.refit(); };
    mesh(ks, steel, { center: [0, 0], half: 6.2, blend: 0, steel: 1 });
    return {
      async update({ dt }) { let n = step.steps(dt), i = 0; for (; n--;) { simT += step.h; setScene(simT); sim.step(step.h, { field: params.field * ramp(simT), sigma: params.sigma, chi: params.chi, gather: params.gather, damping: params.damping }); if (++i % 12 === 0) await gpu.sync(); } },
      render({ target, camera }) { const w = shot.window || [0, 0, 5.4]; setScene(simT - step.h + step.acc); mesh(kf, fluid, { center: [w[0], w[1]], half: w[2], blend: step.alpha, steel: 0 });
        L.set({ key: params.key, side: params.side, front: params.front, haze: params.haze, rig: camera ? Math.atan2(camera.eye[0] - camera.target[0], camera.eye[2] - camera.target[2]) : 0, sun: sunDir, ior: 1.75, spp: q.spp, gloss: q.gloss }); draw.full({ view, scene: S, l: L, fluidPos: fluid.positions, fluidNodes: fluid.nodes, steelPos: steel.positions, steelNodes: steel.nodes }, target); },
      dispose() { sim.destroy(); fluid.destroy(); steel.destroy(); for (const x of [S, W, L]) x.destroy(); },
    };
  },
};
