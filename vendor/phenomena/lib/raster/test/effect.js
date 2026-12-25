/** Validation scenes for lib/raster: white furnace (numeric), material line-up, shadow and reflection references. */
import { SceneRenderer, Environment, shapes } from '../index.js';
import { hookStructs, shadingWGSL } from '../wgsl-surface.js';
const studio = /* wgsl */`
#include <studio>
fn env(d: vec3f) -> vec3f { return studioEnv(d) * 0.7; }`;
const cam = (eye, target, fov = 28) => () => ({ eye, target, fov, near: 0.1, far: 200, aperture: 0 });
async function meanOf(gpu, tex, x, y, n = 8) { // mean of an n x n block
  const bpr = 256, b = gpu.buffer(bpr * n); gpu.enc.copyTextureToBuffer({ texture: tex.handle, origin: [x, y] }, { buffer: b, bytesPerRow: bpr }, [n, n]); const u = await gpu.read(b, Uint16Array); b.destroy();
  const h = (v) => { const s = v >> 15 ? -1 : 1, e = (v >> 10) & 31, m = v & 1023; return s * (e ? 2 ** (e - 15) * (1 + m / 1024) : 2 ** -14 * m / 1024); }; const o = [0, 0, 0]; for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) o[c] += h(u[j * bpr / 2 + i * 4 + c]) / (n * n); return o;
}
// Direct-light lobes integrated by brute force over the hemisphere (independent of the importance-sampled DFG table).
async function lobes(gpu, r) {
  const out = gpu.buffer(24 * 16), code = `
@group(0) @binding(0) var<uniform> cam: Cam; ${r.cam.wgsl} ${hookStructs} ${r.lightWGSL} ${shadingWGSL}
@group(0) @binding(1) var<storage, read_write> outB: array<vec4f>;
@compute @workgroup_size(24) fn main(@builtin(global_invocation_id) id: vec3u) { let rs = array<f32, 4>(0.15, 0.35, 0.6, 1.0)[id.x / 6u]; let nv = array<f32, 3>(0.95, 0.5, 0.2)[(id.x / 2u) % 3u]; let an = f32(id.x % 2u) * 0.6; let a = rs * rs; let at = a * (1.0 + an); let ab = a * (1.0 - an);
  let v = vec3f(sqrt(1.0 - nv * nv), 0.0, nv); let e = dfg(nv, rs); var s = 0.0; const N = 1600; for (var i = 0; i < N; i++) { for (var j = 0; j < 800; j++) { let ct = (f32(i) + 0.5) / f32(N); let ph = TAU * (f32(j) + 0.5) / 800.0; let l = vec3f(sqrt(1.0 - ct * ct) * vec2f(cos(ph), sin(ph)), ct); let h = normalize(v + l); s += dAniso(at, ab, h.x, h.y, h.z) * vAniso(at, ab, v.x, v.y, nv, l.x, l.y, ct) * ct; } }
  outB[id.x] = vec4f(s * TAU / (f32(N) * 800.0), e.x + e.y, rs, nv); }`;
  const k = gpu.kernel({ code, label: 'lobes' }); k.run({ outB: out, dfgTex: r.env.dfg, linSmp: gpu.samplers.linear }); const d = await gpu.read(out); let w = 0, t = '';
  for (let i = 0; i < 24; i++) { const iso = i % 2 === 0; if (iso) w = Math.max(w, Math.abs(d[i * 4] - d[i * 4 + 1])); t += `\n r=${d[i * 4 + 2].toFixed(2)} nv=${d[i * 4 + 3].toFixed(2)} ${iso ? 'iso  ' : 'aniso'} integral ${d[i * 4].toFixed(4)} table ${d[i * 4 + 1].toFixed(4)}`; }
  console.log('LOBES single-scatter albedo, brute force vs DFG:' + t + '\nworst isotropic difference ' + w.toFixed(4)); out.destroy();
}
// Every geometry path and hook in one frame: compute geometry (vec4, indexed-indirect), fetch-only geometry, deform, transform, alpha test, blending, lit particles.
function features(gpu, r) {
  const n = 128, pos = gpu.buffer(n * n * 16), nrm = gpu.buffer(n * n * 16), idx = []; for (let y = 0; y < n - 1; y++) for (let x = 0; x < n - 1; x++) { const q = y * n + x; idx.push(q, q + n, q + 1, q + 1, q + n, q + n + 1); }
  const U = gpu.uniforms('W', { time: 'f32' }), k = gpu.kernel({ label: 'cloth', code: U.wgsl + `@group(0) @binding(0) var<uniform> u: W; @group(0) @binding(1) var<storage, read_write> P: array<vec4f>; @group(0) @binding(2) var<storage, read_write> N: array<vec4f>;
    fn h(p: vec2f) -> f32 { return 0.35 * sin(p.x * 2.2 + u.time * 2.0) * cos(p.y * 1.7) + 1.2; }
    @compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) i: vec3u) { let p = (vec2f(i.xy) / ${n - 1}.0 - 0.5) * 3.0; let e = 0.01; let q = i.y * ${n}u + i.x; P[q] = vec4f(p.x, h(p), p.y, 1.0); N[q] = vec4f(normalize(vec3f(h(p - vec2f(e, 0.0)) - h(p + vec2f(e, 0.0)), 2.0 * e, h(p - vec2f(0.0, e)) - h(p + vec2f(0.0, e)))), 0.0); }` });
  r.beforeTest = (time) => { U.set({ time }); k.over({ u: U, P: pos, N: nrm }, n, n); };
  const at = (x, y, z) => [{ position: [x, y, z] }];
  r.add({ mesh: { positions: pos, normals: nrm, indices: new Uint32Array(idx), layout: 'vec4', indirect: gpu.buffer(new Uint32Array([idx.length, 1, 0, 0, 0])) }, material: { albedo: [0.7, 0.12, 0.05], roughness: 0.35, doubleSided: true }, instances: at(-4.2, 0, 0) });
  r.add({ mesh: { count: 6 * 200, fetch: `fn fetchVertex(v: ptr<function, Vertex>) { let c = array<vec2f, 6>(vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(0.0, 1.0), vec2f(0.0, 1.0), vec2f(1.0, 0.0), vec2f(1.0, 1.0))[(*v).index % 6u]; let t = (f32((*v).index / 6u) + c.x) / 200.0; let a = t * 18.0 + (*v).time; let r = 0.3 + 0.5 * t; (*v).position = vec3f(cos(a) * r, t * 2.4 + c.y * 0.22 + 0.1, sin(a) * r); (*v).normal = vec3f(cos(a), 0.0, sin(a)); (*v).uv = vec2f(t, c.y); }` }, material: { albedo: [0.9, 0.75, 0.4], metallic: 1, roughness: 0.25, doubleSided: true }, instances: at(-1.6, 0, 0) });
  const ball = r.mesh(shapes.sphere({ radius: 0.9, segments: 96, rings: 48 }));
  r.add({ mesh: ball, material: { albedo: [0.2, 0.35, 0.5], roughness: 0.3, wgsl: `fn deform(v: ptr<function, Vertex>) { (*v).position += (*v).normal * 0.12 * sin((*v).position.y * 14.0 + (*v).time * 3.0); }` }, instances: at(0.8, 1.1, 0) });
  r.add({ mesh: ball, material: { albedo: [0.8, 0.8, 0.8], roughness: 0.4, alphaTest: 0.5, doubleSided: true, wgsl: `fn material(in: Frag, s: ptr<function, Surface>) { (*s).opacity = step(0.35, fract(in.local.y * 4.0 + atan2(in.local.z, in.local.x) * 0.9549)); }` }, instances: at(3.0, 1.0, 0) });
  r.add({ mesh: ball, material: { albedo: [0.02, 0.05, 0.06], roughness: 0.05, opacity: 0.15, blend: true }, instances: at(5.2, 1.0, 0) });
  r.add({ mesh: shapes.polyhedron('octa', 0.12), count: 60, material: { albedo: [0.9, 0.9, 0.9], roughness: 0.3, uniforms: { ring: ['f32', 5.6] }, wgsl: `fn transform(v: ptr<function, Vertex>, I: Instance) { let a = f32((*v).instance) * 0.10472 + (*v).time * 0.5; (*v).world = (*v).position + vec3f(cos(a) * mat.ring, 3.1 + 0.2 * sin(a * 5.0), sin(a) * 2.0 - 2.0); (*v).worldNormal = (*v).normal; }` } });
  let parts = null; r.afterTest = ({ target, depth, renderer }) => { parts ||= gpu.raster({ label: 'lit-particles', cull: 'none', targets: [{ format: 'rgba16float', blend: 'add' }], depth: { write: false }, code: `#include <view>
${renderer.lighting.wgsl}
@group(0) @binding(0) var<uniform> view: View;
struct O { @builtin(position) p: vec4f, @location(0) w: vec3f, @location(1) c: vec2f }
@vertex fn vs(@builtin(vertex_index) i: u32, @builtin(instance_index) k: u32) -> O { let c = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0; let h = hash33(vec3i(i32(k), 1, 2)); var o: O; o.w = vec3f(h.x * 12.0 - 6.0, h.y * 3.5, h.z * 5.0 - 2.0); o.c = c; o.p = view.viewProj * vec4f(o.w + (view.right * c.x + view.up * c.y) * 0.02, 1.0); return o; }
@fragment fn fs(o: O) -> @location(0) vec4f { var li = vec3f(0.0); for (var i = 0u; i < lights.count; i++) { let ls = lightSample(i, o.w); li += ls.irradiance * shadowHard(i, o.w); } return vec4f(li * 0.25 * exp(-4.0 * dot(o.c, o.c)), 0.0); }` });
    const p = gpu.pass(target, { load: true, depth, depthLoad: true }); parts.draw(p, { view: r.testView, ...renderer.lighting.bindings }, 3, 3000); p.end(); };
}
export default {
  id: 'raster-test', number: 0, title: 'Raster validation', category: 'Library', summary: 'Furnace, materials, shadows, reflections.', params: {}, seed: 3,
  quality: { preview: {}, high: { subframes: 8 }, cinematic: { subframes: 16 } }, post: { bloom: 0.02, vignette: 0, ca: 0, grain: 0 },
  shots: {
    furnace: { duration: 1, post: { tonemap: 'linear', bloom: 0 }, camera: cam([0, 0, 24], [0, 0, 0], 24) },
    materials: { duration: 1, camera: cam([0, 4.2, 15], [0, 0.85, 0], 26) },
    mirror: { duration: 1, camera: cam([0, 4.2, 15], [0, 0.4, 0], 26) },
    reflect: { duration: 1, post: { tonemap: 'linear', bloom: 0 }, camera: cam([0, 1.5, 10], [0, 0, 0], 34) },
    penumbra: { duration: 1, post: { tonemap: 'linear', bloom: 0 }, camera: () => ({ eye: [3, 10, 0], target: [3, 0, 0], up: [0, 0, -1], fov: 40, near: 0.1, far: 50 }) },
    readme: { duration: 1, camera: cam([0, 2.2, 7], [0.6, 0.4, 0], 34) },
    features: { duration: 4, camera: cam([0, 4.5, 14], [0, 1.2, 0], 34) },
    shadows: { duration: 1, camera: cam([5, 6, 12], [0, 0.8, 0], 34) },
  },
  async create({ gpu, view, width, height, shotName, q }) {
    const r = new SceneRenderer(gpu, { width, height, denoise: +(q.denoise ?? 1) }), ball = r.mesh(shapes.sphere({ radius: 0.9, segments: 96, rings: 48 })); let measure = null; r.testView = view;
    if (shotName === 'readme') { // the snippets from README.md, verbatim
      r.opts.planar = { height: 0 };
      r.setEnvironment(new Environment(gpu, { code: `
#include <studio>
fn env(d: vec3f) -> vec3f { return studioEnv(d) * 0.5; }` }));
      r.background = { color: [0.002, 0.002, 0.003] };
      r.lights = [{ type: 'spot', position: [6, 9, -12], target: [0, 0, 0], color: [0.8, 0.9, 1], intensity: 600, angle: 28, radius: 0.4 }];
      r.fog = { density: 0.01, falloff: 0.2 };
      const brass = r.material({ albedo: [0.88, 0.62, 0.3], metallic: 1, roughness: 0.25 }), floor = r.material({ albedo: [0.03, 0.03, 0.035], roughness: 0.12 });
      r.add({ mesh: shapes.plane({ size: [200, 200] }), material: floor, reflect: false });
      r.add({ mesh: shapes.torus({ radius: 0.5, tube: 0.18 }), material: brass, instances: [{ position: [0, 0.18, 0] }, { position: [2, 0.18, -1], rotation: [0, 0.38, 0, 0.92], scale: 1.4, color: [1, 0.8, 0.7] }] });
const rock = r.material({
  uniforms: { wet: ['f32', 0.6] },
  wgsl: /* wgsl */`
fn deform(v: ptr<function, Vertex>) {                 // object space, before the instance transform
  (*v).position += (*v).normal * 0.05 * gnoise((*v).position * 3.0 + (*v).seed * 40.0);   // update .normal yourself if it matters
}
fn material(in: Frag, s: ptr<function, Surface>) {    // runs per pixel; s arrives filled from the base fields
  let n = gnoised(in.local * 9.0);                    // xyz gradient, w value
  (*s).albedo = mix(vec3f(0.05), vec3f(0.2, 0.17, 0.14), n.w * 0.5 + 0.5) * in.tint.rgb;
  (*s).normal = bumpNormal(in.normal, localToWorldDir(in, n.xyz) * 0.1 * detailFade(in.footprint, 0.1));
  applyWetness(s, mat.wet, 0.8, in.normal);
}` });
rock.set({ wet: 1 });
      r.add({ mesh: shapes.sphere({ radius: 0.6, segments: 128, rings: 64 }), material: rock, instances: [{ position: [-1.5, 0.6, 0] }] }); r.add({ mesh: shapes.cylinder({ radius: 0.3, height: 0.9 }), material: { albedo: [0.5, 0.5, 0.5] }, instances: [{ position: [1.1, 0.45, 0.9] }] });
    } else if (shotName === 'reflect') { // an emitter over a perfect mirror must reflect at full radiance, by either technique
      r.opts.ao = false; r.setEnvironment(null); r.add({ mesh: ball, material: r.material({ albedo: [0, 0, 0], emission: [0.6, 0.6, 0.6], ior: 1 }), instances: [{ position: [0, 1.1, 0] }] }); r.add({ mesh: shapes.plane({ size: [30, 30] }), material: r.material({ albedo: [1, 1, 1], metallic: 1, roughness: 0.03 }), reflect: false });
      const px = (p) => { const m = view.values.viewProj, c = [0, 1, 3].map((i) => m[i] * p[0] + m[4 + i] * p[1] + m[8 + i] * p[2] + m[12 + i]); return [Math.round((c[0] / c[2] * 0.5 + 0.5) * width) - 4, Math.round((0.5 - c[1] / c[2] * 0.5) * height) - 4]; };
      measure = async (tex, again) => { for (const [n, p] of [['planar', { height: 0 }], ['screen-space', null]]) { r.opts.planar = p; again(); const a = await meanOf(gpu, tex, ...px([0, 1.1, 0])), b = await meanOf(gpu, tex, ...px([0, -1.1, 0])); console.log(`REFLECT ${n}: emitter ${a[1].toFixed(4)} mirror image ${b[1].toFixed(4)} ratio ${(b[1] / a[1]).toFixed(4)}`); } };
    } else if (shotName === 'penumbra') { // straight edge 2 m above the floor, source of 3 degrees angular radius
      r.opts.ao = r.opts.ssr = false; r.setEnvironment(null); r.opts.shadowTaps = 64; r.opts.blockerTaps = 32; r.lights = [{ type: 'directional', direction: [0, -1, 0], intensity: 2, angularRadius: 3, shadowExtent: 5, maxBlur: 0.6 }];
      r.add({ mesh: shapes.plane({ size: [30, 30] }), material: r.material({ albedo: [0.8, 0.8, 0.8], roughness: 1 }) }); r.add({ mesh: shapes.roundedBox({ size: [3, 0.02, 8], radius: 0.002 }), material: r.material({}), instances: [{ position: [-1.5, 2, 0] }] });
      measure = async (tex) => { const k = height / 2 / Math.tan(20 * Math.PI / 180) / 10, L = []; for (let x = -0.24; x <= 0.24; x += 0.02) { let m = 0; for (let j = 0; j < 12; j++) m += (await meanOf(gpu, tex, Math.round(width / 2 + (x - 3) * k), height / 2 - 60 + j * 10, 2))[1] / 12; L.push([x, m]); }
        const hi = (await meanOf(gpu, tex, Math.round(width / 2 - 2 * k), height / 2))[1], cross = (f) => { for (let i = 1; i < L.length; i++) if (L[i - 1][1] < f * hi && L[i][1] >= f * hi) return L[i - 1][0] + (f * hi - L[i - 1][1]) / (L[i][1] - L[i - 1][1]) * 0.02; return NaN; }, w = cross(0.9) - cross(0.1); console.log(`PENUMBRA 10-90% width ${w.toFixed(4)} m, analytic disc source ${(1.374 * 2 * Math.tan(3 * Math.PI / 180)).toFixed(4)} m, centre at ${cross(0.5).toFixed(4)} m (expected 0)`); };
    } else if (shotName === 'furnace') {
      r.opts.ao = r.opts.ssr = false; r.setEnvironment(new Environment(gpu, { width: 128, samples: 512, code: 'fn env(d: vec3f) -> vec3f { return vec3f(0.5); }' })); r.background = { color: [0, 0, 0], env: 1 };
      const rows = [{ metallic: 1, albedo: [1, 1, 1] }, { metallic: 0, albedo: [1, 1, 1] }, { metallic: 0, albedo: [1, 1, 1], clearcoat: 1 }, { metallic: 1, albedo: [0.5, 0.5, 0.5] }];
      const names = ['metal', 'dielectric', 'clearcoat', 'control(albedo .5)'], P = []; rows.forEach((m, j) => { for (let i = 0; i < 6; i++) { const x = (i - 2.5) * 2, y = (1.5 - j) * 2.1; r.add({ mesh: ball, material: r.material({ ...m, roughness: [0.05, 0.2, 0.4, 0.6, 0.8, 1][i] }), instances: [{ position: [x, y, 0] }] }); P.push([names[j], i, x, y]); } });
      measure = async (tex) => { const k = height / 2 / Math.tan(12 * Math.PI / 180) / 24; let worst = 0, out = ''; for (const [n, i, x, y] of P) for (const off of [0, 0.72]) { const m = await meanOf(gpu, tex, Math.round(width / 2 + (x + off) * k) - 4, Math.round(height / 2 - y * k) - 4); const e = m[1] / 0.5; if (n[0] !== 'c' || n === 'clearcoat') worst = Math.max(worst, Math.abs(e - 1)); out += `${off ? '/' : ' ' + n + i + '='}${e.toFixed(3)}`; } console.log('FURNACE reflectance centre/limb (1 = lossless):' + out + '\nworst deviation ' + (worst * 100).toFixed(2) + '%'); await lobes(gpu, r); };
    } else {
      r.setEnvironment(new Environment(gpu, { code: studio })); r.background = { color: [0.004, 0.0045, 0.006] };
      r.lights = [{ type: 'spot', position: [-6, 9, 5], target: [0, 0, 0], color: [1, 0.93, 0.84], intensity: 160, angle: 28, radius: 0.5 }, { type: 'spot', position: [7, 5, -8], target: [0, 0.5, 0], color: [0.7, 0.85, 1], intensity: 220, angle: 26, radius: 0.35 }];
      const floor = r.material({ albedo: [0.03, 0.031, 0.034], roughness: 0.35, wgsl: `fn material(in: Frag, s: ptr<function, Surface>) { let w = ${shotName === 'mirror' ? '1.0' : 'smoothstep(-0.25, 0.25, fbm(in.world * vec3f(0.5), 4))'}; (*s).roughness = mix(0.42, 0.06, w); }` });
      r.add({ mesh: shapes.plane({ size: [80, 80] }), material: floor, reflect: false }); r.opts.planar = { height: 0 };
      if (shotName === 'features') features(gpu, r, view, width, height); else if (shotName === 'materials' || shotName === 'mirror') {
        const L = [{ albedo: [0.95, 0.72, 0.36], metallic: 1, roughness: 0.18 }, { albedo: [0.6, 0.61, 0.63], metallic: 1, roughness: 0.32, anisotropy: 0.85 }, { albedo: [0.5, 0.01, 0.015], roughness: 0.45, metallic: 0.3, clearcoat: 1, clearcoatRoughness: 0.04 }, { albedo: [0.09, 0.02, 0.05], roughness: 0.9, sheen: [0.9, 0.45, 0.6], sheenRoughness: 0.35 }, { albedo: [0.6, 0.5, 0.34], roughness: 0.4, translucency: [0.9, 0.4, 0.14], scatterDistance: 0.35 }, { albedo: [0.75, 0.75, 0.73], roughness: 0.6 }, { albedo: [0.03, 0.03, 0.03], roughness: 0.5, emission: [6, 2.2, 0.5] }];
        L.forEach((m, i) => r.add({ mesh: ball, material: r.material(m), instances: [{ position: [(i - 3) * 2.02, 0.9, 0] }] }));
        const kn = shapes.tube((t) => { const a = t * 2 * Math.PI, q = 0.5 * (2 + Math.cos(3 * a)); return [q * Math.cos(2 * a) * 0.55, q * Math.sin(2 * a) * 0.55, 0.45 * Math.sin(3 * a)]; }, { radius: 0.2, segments: 300, sides: 24, closed: true });
        L.slice(0, 5).forEach((m, i) => r.add({ mesh: kn, material: r.material(m), instances: [{ position: [(i - 2) * 2.7, 1.02, -3.2] }] }));
      } else {
        r.lights = [{ type: 'point', position: [-3, 5, 2], color: [1, 0.85, 0.7], intensity: 90, radius: 0.35 }, { type: 'directional', direction: [-0.6, -0.7, -0.5], intensity: 0.8, color: [0.6, 0.75, 1], angularRadius: 1.5, shadowExtent: 9 }]; const m = r.material({ albedo: [0.7, 0.68, 0.64], roughness: 0.6 });
        r.opts.planar = null; r.envIntensity = 0.12; floor.set({ albedo: [0.4, 0.4, 0.4] }); const box = r.mesh(shapes.roundedBox({ size: [0.3, 5, 0.3], radius: 0.03 })); for (let i = 0; i < 6; i++) r.add({ mesh: box, material: m, instances: [{ position: [i * 0.9 - 2, 2.5, -1.5] }] });
        r.add({ mesh: ball, material: m, instances: [{ position: [0, 0.9, 1.5] }, { position: [2.4, 1.6, 1.5] }] }); r.add({ mesh: shapes.polyhedron('icosa', 0.9), material: m, instances: [{ position: [-2.6, 0.75, 1.5] }] }); r.add({ mesh: shapes.radial({ outer: (a) => 1 + 0.12 * Math.sign(Math.sin(a * 16)), inner: 0.5, segments: 256 }), material: m, instances: [{ position: [4, 0.12, 2] }] });
      }
    }
    return { lens: 'global', async render({ target, time, sub, camera }) { r.beforeTest?.(time); r.render({ view, target, time, sub, camera, afterOpaque: r.afterTest }); if (measure && sub === 0) { await measure(target, () => r.render({ view, target, time, sub, camera })); measure = null; } }, dispose() { r.destroy(); } };
  },
};
