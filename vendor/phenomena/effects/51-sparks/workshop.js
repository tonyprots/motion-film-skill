/**
 * effects/51-sparks/workshop.js — the place: a cut-off saw biting into an I-beam on the wet floor of a dark steel shop.
 * Builds geometry, materials and lights for lib/raster. Dimensions in metres; the disc lies in the XY plane.
 */
import { Environment, shapes } from '../../lib/raster/index.js';
import { Q, V } from '../../core/math.js';

export const SAW = { wheel: [0, 0.29, 0], radius: 0.19, contact: 0.40 };
/** Solids the sparks bounce off (beam, saw base). */
export const SOLIDS = [{ min: [-0.075, 0.05, -2], max: [0.072, 0.205, 2] }, { min: [-0.42, 0, -0.17], max: [0.30, 0.049, 0.17] }];

const steelWGSL = /* wgsl */`
// data: x roughness, y rust, z heat glow (1 = the cut), w brushed
fn material(in: Frag, s: ptr<function, Surface>) {
  let p = in.world; let big = fbm(p * 5.0 + in.data.y * 7.0, 4); let mid = fbm(p * vec3f(38.0, 38.0, 24.0), 4); let drawn = gnoised(p * vec3f(310.0, 310.0, 5.0)); let grit = gnoised(p * 340.0); let ff = detailFade(in.footprint, 0.0032); let fg = detailFade(in.footprint, 0.003);
  // blue-grey mill scale, rolled along the length, flaking to rust
  let rust = smoothstep(0.0, 0.55, big + 0.7 * mid + 0.12 * grit.w * fg + in.data.y - 0.60); let flake = smoothstep(0.02, 0.30, mid + 0.5 * big);
  (*s).albedo = mix((*s).albedo * mix(vec3f(0.60, 0.64, 0.70), vec3f(1.1, 1.07, 1.03), flake) * (0.95 + 0.25 * drawn.w * ff), vec3f(0.085, 0.036, 0.018) * (0.8 + 0.7 * mid + 0.4 * grit.w * fg), rust * 0.85); (*s).metallic *= 1.0 - 0.8 * rust; (*s).roughness = clamp(in.data.x + 0.12 * flake + 0.05 * drawn.w * ff + 0.28 * rust, 0.12, 0.9);
  (*s).normal = bumpNormal(in.normal, vec3f(1.0, 1.0, 0.0) * 0.022 * drawn.xyz * ff + 0.11 * grit.xyz * fg * rust);
  if (in.data.z > 0.0) { let q = p - vec3f(0.075, 0.116, 0.0); let r = length(q * vec3f(1.0, 0.75, 1.5)); let T = 1900.0 * exp(-r * 30.0); (*s).emission = vec3f(1.0, 0.30, 0.05) * exp(14.0 * (T / 1900.0 - 1.0)) * 30.0 * mat.hot + vec3f(1.0, 0.33, 0.05) * 22.0 * exp(-abs(p.z) * 420.0 - max(r - 0.004, 0.0) * 120.0) * mat.hot; (*s).albedo = mix((*s).albedo, vec3f(0.16, 0.13, 0.22), 0.6 * exp(-r * 16.0)); }
}`;
const paintWGSL = /* wgsl */`
fn material(in: Frag, s: ptr<function, Surface>) {
  let p = in.local * 1.0 + in.data.y * 13.0; let w = in.world; let n = fbm(w * 11.0 + in.data.y * 5.0, 4); let f = gnoised(w * 95.0); let ff = detailFade(in.footprint, 0.0105);
  let chip = smoothstep(0.24, 0.30, n + 0.10 * f.w * ff); let dust = smoothstep(0.2, 1.0, in.normal.y) * 0.5 * (0.6 + n);
  (*s).albedo = mix(mix((*s).albedo, vec3f(0.35), chip), vec3f(0.10, 0.09, 0.08), dust); (*s).metallic = chip * (1.0 - dust); (*s).roughness = mix(in.data.x + 0.15 * n, 0.45, chip) + 0.25 * dust; (*s).normal = bumpNormal(in.normal, f.xyz * 0.035 * ff);
}`;
const discWGSL = /* wgsl */`
fn material(in: Frag, s: ptr<function, Surface>) {
  let r = length(in.local.xz); let a = atan2(in.local.z, in.local.x); let ff = detailFade(in.footprint, 0.004); let g = gnoised(in.local * 420.0); let mesh = 0.5 + 0.5 * sin(in.local.x * 900.0) * sin(in.local.z * 900.0);
  let paper = smoothstep(0.102, 0.101, r); let band = smoothstep(0.004, 0.003, abs(r - 0.094)); let text = step(0.55, fract(a * 4.7746 + 0.3)) * smoothstep(0.012, 0.011, abs(r - 0.072));
  let label = mix(vec3f(0.30, 0.035, 0.02), vec3f(0.55, 0.52, 0.46), max(band, text)); let rim = smoothstep(0.170, 0.190, r);
  (*s).albedo = mix(vec3f(0.095, 0.084, 0.075) * (0.6 + 0.35 * mesh * ff + 0.7 * g.w * ff), label, paper) * (0.8 + 0.3 * sin(r * 700.0) * 0.4); (*s).roughness = mix(0.62, 0.42, paper); (*s).normal = bumpNormal(in.normal, localToWorldDir(in, g.xyz) * 0.16 * ff * (1.0 - paper));
  // the rim glows where it has just left the cut (world angle, so the glow stays put while the disc turns)
  let q = in.world - mat.axle; let phi = atan2(q.x, -q.y); let since = fract((phi - 0.40) / 6.2831853) * 6.2831853; (*s).emission = vec3f(1.0, 0.32, 0.05) * 7.0 * rim * rim * exp(-since * 3.0) * mat.hot;
}`;
const floorWGSL = /* wgsl */`
fn material(in: Frag, s: ptr<function, Surface>) {
  let p = vec3f(in.world.x, 0.0, in.world.z); let fp = in.footprint; let big = fbm(p * 0.75 + 5.3, 5); let mid = gnoised(p * 4.3 + 1.0); let fine = gnoised(p * 26.0); let grit = gnoised(p * 130.0); let sand = gnoised(p * 520.0);
  let f1 = detailFade(fp, 0.038); let f2 = detailFade(fp, 0.0077); let f3 = detailFade(fp, 0.0019);
  let slab = abs(fract(vec2f(p.x + 0.55, p.z + 1.25) / 3.0) - 0.5) * 3.0;
  let stain = smoothstep(-0.25, 0.4, fbm(p * 1.9 + 20.0, 4));
  (*s).albedo = mix(vec3f(0.050, 0.049, 0.047), vec3f(0.115, 0.108, 0.098), stain) * (0.8 + 0.35 * mid.w + 0.35 * fine.w * f1 + 0.5 * grit.w * f2 + 0.35 * sand.w * f3) * mix(0.25, 1.0, smoothstep(0.0, 0.006, 1.5 - max(slab.x, slab.y)));
  (*s).roughness = 0.62 + 0.2 * fine.w * f1;
  let n0 = bumpNormal(in.normal, vec3f(1.0, 0.0, 1.0) * (0.02 * mid.xyz + 0.03 * fine.xyz * f1 + 0.05 * grit.xyz * f2 + 0.05 * sand.xyz * f3)); (*s).normal = n0;
  // height of the concrete against the water level: puddles with damp margins
  let level = big + 0.20 * mid.w + 0.05 * fine.w * f1 + 0.05 * grit.w * f2 + 0.02 * sand.w * f3; let w = 1.0 - smoothstep(mat.water - 0.03, mat.water + 0.22, level); let pool = 1.0 - smoothstep(mat.water - 0.02, mat.water + 0.02, level);
  let calm = gnoised(vec3f(p.x * 3.0, in.time * 0.5, p.z * 3.0)); let nw = bumpNormal(in.normal, vec3f(calm.x, 0.0, calm.z) * 0.0025);
  applyWetness(s, 0.40 + 0.60 * w, 0.8, nw); let nr = normalize(mix((*s).normal, nw, pool));
  if (pool > 0.5) { (*s).normal = nw; }
  // light of the sparks: diffuse from the floor map, mirror from the reflected spark image, spread by the local roughness
  let muv = (p.xz - mat.mapArea.xy) / mat.mapArea.z + 0.5; if (all(muv > vec2f(0.0)) && all(muv < vec2f(1.0))) { (*s).emission += (*s).albedo / PI * textureSampleLevel(irrTex, linSmp, muv, 0.0).rgb * mix(0.7, 1.0, clamp(dot(nr, vec3f(0.0, 1.0, 0.0)), 0.0, 1.0)); }
  // and the higher part of the jet as three soft sources, diffuse only
  for (var i = 0; i < 3; i++) { let j = array<vec4f, 3>(mat.jet0, mat.jet1, mat.jet2)[i]; let d = j.xyz - in.world; let r2 = dot(d, d) + 0.03; (*s).emission += (*s).albedo / PI * vec3f(1.0, 0.42, 0.10) * j.w * max(dot(normalize(d), nr), 0.0) / r2 * mix(1.0, 0.5, pool); }
  // light of the cut itself, blocked by the tube beside it
  { let d = mat.cut.xyz - in.world; let r2 = dot(d, d) + 0.002; let yh = mat.cut.y * (1.0 - (mat.cut.x - 0.075) / max(mat.cut.x - in.world.x, 0.09)); let open = 1.0 - smoothstep(0.045, 0.06, yh) * step(in.world.x, 0.075); (*s).emission += (*s).albedo / PI * vec3f(1.0, 0.47, 0.13) * mat.cut.w * open * max(dot(normalize(d), nr), 0.0) / r2 * mix(1.0, 0.5, pool); }
  var rng = seedPixel(vec2u(in.pixel), cam.seed + 977u); let v = in.viewDir; let uv0 = in.pixel / cam.resolution; let m0 = textureSampleLevel(mirTex, linSmp, uv0 + (rand2(&rng) + rand2(&rng) - 1.0) * 16.0 / cam.resolution, 3.0); let h = clamp((m0.a + 0.0015) / (luma(m0.rgb) + 0.01), 0.004, 0.5);
  let rough = mix(mix(0.30, 0.16, w), 0.03, pool); let a2 = rough * rough; var sum = vec3f(0.0); let N = 5;
  for (var i = 0; i < N; i++) { let u = rand2(&rng); let t = a2 * sqrt(u.x / max(1.0 - u.x, 0.04)); let an = 6.2831853 * u.y; let n = normalize(nr + vec3f(cos(an), 0.0, sin(an)) * t); let r = reflect(-v, n); if (r.y < 0.01) { continue; }
    let q = in.world + vec3f(r.x, -r.y, r.z) * (h / max(r.y, 0.04)); let c = cam.viewProj * vec4f(q, 1.0); let uv = c.xy / c.w * vec2f(0.5, -0.5) + 0.5; let F = 0.02 + 0.98 * pow(1.0 - clamp(dot(v, normalize(v + r)), 0.0, 1.0), 5.0);
    sum += min(textureSampleLevel(mirTex, linSmp, uv, mix(2.5, 0.0, pool)).rgb, vec3f(300.0)) * F; }
  (*s).emission += sum / f32(N) * mix(0.75, 1.0, pool);
}`;
const envWGSL = /* wgsl */`
#include <studio>
fn env(d: vec3f) -> vec3f {
  var c = mix(vec3f(0.0010, 0.0013, 0.0018), vec3f(0.006, 0.008, 0.012), smoothstep(-0.1, 1.0, d.y));
  for (var i = 0; i < 4; i++) { c += vec3f(0.30, 0.52, 0.95) * 0.12 * softbox(d, normalize(vec3f(-0.75 + 0.5 * f32(i), 0.42, -1.0)), vec3f(0.0, 1.0, 0.0), vec2f(0.13, 0.17), 0.03); }
  return c + vec3f(0.35, 0.5, 0.8) * 0.05 * softbox(d, normalize(vec3f(0.9, 0.7, 0.5)), vec3f(0.0, 1.0, 0.0), vec2f(0.5, 0.3), 0.2);
}`;

const box = (r = 0.03) => shapes.roundedBox({ size: [1, 1, 1], radius: r, steps: 2 });
const turn = (m, q) => { const f = (a) => { const o = new Float32Array(a.length); for (let i = 0; i < a.length; i += 3) o.set(Q.rot(q, [a[i], a[i + 1], a[i + 2]]), i); return o; }; return { ...m, positions: f(m.positions), normals: f(m.normals) }; };
const X90 = Q.axis([1, 0, 0], Math.PI / 2), beamBetween = (a, b, w, d = w) => { const v = V.sub(b, a), L = V.len(v), n = V.mul(v, 1 / L), c = V.cross([0, 1, 0], n), s = V.len(c); return { position: V.mul(V.add(a, b), 0.5), scale: [w, L, d], rotation: s < 1e-5 ? [0, 0, 0, 1] : Q.axis(V.mul(c, 1 / s), Math.atan2(s, n[1])) }; };

/** Fill `r` (SceneRenderer) with the shop. Returns handles for the moving parts. */
export function buildWorkshop(gpu, r, { sparks, mirror }) {
  const env = new Environment(gpu, { width: 512, code: envWGSL }); r.setEnvironment(env); r.background = { color: [0.0010, 0.0013, 0.0018] };
  const steel = r.material({ albedo: [0.20, 0.195, 0.19], metallic: 1, wgsl: steelWGSL, uniforms: { hot: ['f32', 1] } }), paint = r.material({ albedo: [1, 1, 1], wgsl: paintWGSL }), disc = r.material({ wgsl: discWGSL, uniforms: { axle: ['vec3f', SAW.wheel], hot: ['f32', 1] } }), dark = r.material({ albedo: [0.05, 0.052, 0.055], roughness: 0.75 }), rubber = r.material({ albedo: [0.015, 0.015, 0.016], roughness: 0.55 });
  const glass = r.material({ albedo: [0, 0, 0], roughness: 0.9, uniforms: { sky: ['vec3f', [0, 0, 0]] }, wgsl: /* wgsl */`fn material(in: Frag, s: ptr<function, Surface>) { // dirty panes against the last of the sky
  let p = in.world; let pane = hash21(vec2i(floor(vec2f(p.x / 0.575, (p.y - 1.35) / 0.7375)))); let grime = 0.5 + 0.5 * fbm(vec3f(p.xy * 1.3, 2.0), 4); (*s).emission = mat.sky * mix(1.5, 0.45, smoothstep(1.3, 4.4, p.y)) * (0.55 + 0.6 * pane) * (0.6 + 0.7 * grime) * mix(vec3f(1.0), vec3f(1.5, 1.05, 0.72), 0.6 * smoothstep(2.6, 1.2, p.y)); }` });
  const floor = r.material({ wgsl: floorWGSL, declarations: '@group(1) @binding(1) var mirTex: texture_2d<f32>; @group(1) @binding(2) var irrTex: texture_2d<f32>;',
    uniforms: { water: ['f32', 0], cut: ['vec4f', [0, 1, 0, 0]], jet0: ['vec4f', [0, 1, 0, 0]], jet1: ['vec4f', [0, 1, 0, 0]], jet2: ['vec4f', [0, 1, 0, 0]], mapArea: ['vec4f', [...sparks.map, 0]] }, bindings: { mirTex: mirror, irrTex: sparks.irradiance } });
  r.add({ mesh: { positions: new Float32Array([-30, 0, -30, -30, 0, 30, 30, 0, -30, 30, 0, 30]), normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2, 2, 1, 3]) }, material: floor, reflect: false, castShadow: false });

  // the work: a heavy square tube in two halves with the kerf between them, on skids
  const half = (z) => ({ position: [0, 0.1275, z * 0.952], data: [0.42, 0.42, 1, 0] });
  r.add({ mesh: shapes.roundedBox({ size: [0.15, 0.155, 1.9], radius: 0.0035, steps: 3 }), material: steel, instances: [half(1), half(-1)] }); r.add({ mesh: box(0.012), material: steel, instances: [1.45, -1.45].map((z) => ({ position: [0, 0.025, z], scale: [0.4, 0.05, 0.09], data: [0.6, 0.7, 0, 0] })) });
  // disc, flange and arbor
  const flat = { rotation: X90 }, W = SAW.wheel; const wheel = r.add({ mesh: shapes.cylinder({ radius: SAW.radius, height: 0.0034, bevel: 0.0008, segments: 160 }), material: disc, instances: [{ position: W, ...flat }], castShadow: true });
  const bolt = r.add({ mesh: shapes.merge(shapes.cylinder({ radius: 0.034, height: 0.022, bevel: 0.003 }), { mesh: shapes.cylinder({ radius: 0.017, height: 0.022, bevel: 0.002, segments: 6 }), offset: [0, 0.018, 0] }), material: steel, instances: [{ position: [W[0], W[1], 0.004], ...flat, data: [0.25, 0.1, 0, 0] }] });
  // guard: a shell over the upper half
  const N = 60, a0 = 0.62, a1 = Math.PI * 1.36; const P = (a, R, z) => [W[0] + Math.sin(a) * R, W[1] - Math.cos(a) * R, z];
  let guard; { const pos = [], idx = []; const prof = [[0.206, 0.030], [0.206, -0.030], [0.198, -0.034], [0.05, -0.034], [0.05, -0.030], [0.200, -0.030], [0.202, 0.026], [0.13, 0.030], [0.13, 0.034], [0.198, 0.034]], m = prof.length;
    for (let i = 0; i <= N; i++) for (const [R, z] of prof) pos.push(...P(a0 + 0.75 + (a1 - a0 - 0.75) * i / N, R, z)); for (let i = 0; i < N; i++) for (let j = 0; j < m; j++) { const a = i * m + j, b = i * m + (j + 1) % m, c = a + m, d = b + m; idx.push(a, b, c, c, b, d); }
    guard = shapes.creaseNormals({ positions: new Float32Array(pos), indices: new Uint32Array(idx) }, 40); }
  const orange = [0.40, 0.085, 0.012], grey = [0.06, 0.066, 0.07]; r.add({ mesh: guard, material: r.material({ wgsl: paintWGSL, albedo: orange, doubleSided: true }), instances: [{ data: [0.34, 0.2, 0, 0] }] });
  // motor behind the disc, arm, base, handle, spring
  const cyl = shapes.cylinder({ radius: 1, height: 1, bevel: 0.06, segments: 64 }), M0 = [W[0] - 0.02, W[1] + 0.03]; const rib = Array.from({ length: 11 }, (_, i) => ({ position: [M0[0], M0[1], -0.10 - i * 0.013], ...flat, scale: [0.086, 0.007, 0.086], color: grey, data: [0.45, 0.6, 0, 0] }));
  r.add({ mesh: cyl, material: paint, instances: [{ position: [M0[0], M0[1], -0.165], ...flat, scale: [0.078, 0.17, 0.078], color: grey, data: [0.42, 0.3, 0, 0] }, { position: [M0[0], M0[1], -0.265], ...flat, scale: [0.082, 0.035, 0.082], color: orange, data: [0.35, 0.8, 0, 0] }, { position: [W[0], W[1], -0.06], ...flat, scale: [0.055, 0.06, 0.055], color: grey, data: [0.4, 0.9, 0, 0] }, ...rib,
    { position: [-0.36, 0.13, -0.07], ...flat, scale: [0.030, 0.17, 0.030], color: grey, data: [0.4, 0.1, 0, 0] }, { ...beamBetween([-0.10, 0.44, -0.055], [0.16, 0.60, -0.055], 0.016), scale: [0.016, 0.31, 0.016], color: [0.03, 0.03, 0.03], data: [0.5, 0.2, 0, 0] }, { ...beamBetween([0.10, 0.565, -0.055], [0.23, 0.645, -0.055], 0.022), scale: [0.021, 0.14, 0.021], color: [0.012, 0.012, 0.012], data: [0.6, 0.4, 0, 0] }] });
  r.add({ mesh: box(0.05), material: paint, instances: [{ position: [-0.06, 0.0245, 0], scale: [0.72, 0.049, 0.34], color: grey, data: [0.45, 0.1, 0, 0] }, { ...beamBetween([-0.38, 0.12, -0.07], [-0.02, 0.36, -0.07], 0.06, 0.045), color: orange, data: [0.36, 0.5, 0, 0] }, { position: [-0.36, 0.08, -0.02], scale: [0.05, 0.14, 0.014], color: grey, data: [0.4, 0.4, 0, 0] }, { position: [-0.36, 0.08, -0.12], scale: [0.05, 0.14, 0.014], color: grey, data: [0.4, 0.5, 0, 0] },
    { position: [-0.115, 0.115, 0.075], scale: [0.03, 0.14, 0.13], color: grey, data: [0.4, 0.55, 0, 0] }] });
  r.add({ mesh: shapes.tube((t) => { const a = t * Math.PI * 2 * 9; return [-0.24 + 0.022 * Math.cos(a), 0.05 + 0.14 * t, -0.07 + 0.022 * Math.sin(a)]; }, { radius: 0.0035, segments: 260, sides: 8 }), material: steel, instances: [{ data: [0.3, 0.2, 0, 0] }] });
  r.add({ mesh: shapes.tube((t) => [-0.05 - 0.9 * t - 0.25 * Math.sin(t * 5), 0.32 * Math.max(0, 1 - t * 3.2) ** 2 + 0.008, -0.27 - 1.2 * t + 0.35 * Math.sin(t * 7) * t], { radius: 0.007, segments: 120, sides: 10 }), material: rubber });

  // the shop: a far wall with mullioned windows, columns, trusses, racks of stock, chains
  const walls = [], bars = [], Z = -7.5, sill = 1.35, top = 4.3, cols = [-7.6, -4.4, -1.2, 2.0, 5.2, 8.4], ww = 2.3;
  walls.push({ position: [0, sill / 2, Z], scale: [26, sill, 0.35] }, { position: [0, top + 1.2, Z], scale: [26, 2.4, 0.35] }, { position: [-10.4, (sill + top) / 2, Z], scale: [3.2, top - sill, 0.35] }, { position: [0, 3, 12], scale: [26, 7, 0.3] }, { position: [-11, 3, 2], scale: [0.3, 7, 20] }, { position: [11, 3, 2], scale: [0.3, 7, 20] }, { position: [0, 6.7, 2], scale: [26, 0.2, 20] });
  cols.forEach((x, i) => { const n = cols[i + 1]; if (n != null) walls.push({ position: [(x + n) / 2, (sill + top) / 2, Z], scale: [n - x - ww, top - sill, 0.35] }); for (let k = -2; k <= 2; k++) bars.push({ position: [x + k * ww / 4, (sill + top) / 2, Z], scale: [k % 2 ? 0.035 : 0.06, top - sill, 0.06], data: [0.6, 0.6, 0, 0] }); for (let k = 0; k <= 4; k++) bars.push({ position: [x, sill + k * (top - sill) / 4, Z], scale: [ww, 0.04, 0.06], data: [0.6, 0.6, 0, 0] }); });
  for (const [x, z] of [[-3.1, -3.6], [1.35, -4.6], [4.6, -3.2], [-6, -5]]) { bars.push({ position: [x, 3.3, z], scale: [0.02, 6.6, 0.24], data: [0.5, 0.6, 0, 0] }, { position: [x - 0.12, 3.3, z], scale: [0.02, 6.6, 0.26], data: [0.5, 0.6, 0, 0] }, { position: [x + 0.12, 3.3, z], scale: [0.02, 6.6, 0.26], data: [0.5, 0.6, 0, 0] }, { position: [x, 0.02, z], scale: [0.45, 0.04, 0.45], data: [0.5, 0.6, 0, 0] }); }
  for (const z of [-3.6, -6]) { bars.push({ position: [0, 5.2, z], scale: [22, 0.16, 0.14], data: [0.6, 0.6, 0, 0] }, { position: [0, 6.1, z], scale: [22, 0.1, 0.1], data: [0.6, 0.6, 0, 0] }); for (let i = -9; i < 9; i++) bars.push({ ...beamBetween([i * 1.2, 5.2, z], [(i + 1) * 1.2, 6.1, z], 0.06), data: [0.6, 0.6, 0, 0] }); }
  for (const [x, z] of [[-1.7, -5.6], [3.1, -6.0]]) { for (const dx of [-0.95, 0.95]) for (const dz of [-0.25, 0.25]) bars.push({ position: [x + dx, 0.95, z + dz], scale: [0.06, 1.9, 0.06], data: [0.55, 0.6, 0, 0] }); for (let k = 0; k < 4; k++) { bars.push({ position: [x, 0.3 + k * 0.5, z], scale: [2, 0.05, 0.55], data: [0.55, 0.6, 0, 0] }); for (let j = 0; j < 7; j++) bars.push({ position: [x + Math.sin(j * 5.1 + k) * 0.3, 0.36 + k * 0.5 + 0.05 * (j % 3), z - 0.2 + j * 0.065], scale: [2.6 + 0.5 * Math.sin(j * 3.7 + k * 2), 0.055, 0.055], data: [0.4, 0.3, 0, 0] }); } }
  r.add({ mesh: box(0.004), material: dark, instances: walls, reflect: true }); r.add({ mesh: box(0.02), material: steel, instances: bars });
  r.add({ mesh: shapes.plane({ size: [1, 1] }), material: glass, instances: [{ position: [0, (sill + top) / 2, Z - 0.4], rotation: X90, scale: [26, 1, 3.6] }], castShadow: false });
  const link = shapes.torus({ radius: 0.026, tube: 0.007, segments: 20, sides: 8 }), links = []; for (const [x, z, y0, n] of [[-0.75, -2.3, 1.15, 90], [2.35, -2.9, 0.8, 100], [0.7, -3.4, 1.7, 80]]) for (let i = 0; i < n; i++) links.push({ position: [x + 0.01 * Math.sin(i * 0.1), y0 + i * 0.043, z], rotation: Q.mul(Q.axis([0, 1, 0], i % 2 ? Math.PI / 2 : 0.1), X90), data: [0.35, 0.3, 0, 0] }); r.add({ mesh: link, material: steel, instances: links });

  // light: blue evening through the windows, the cut itself, and three points standing in for the glowing jet
  const dusk = { type: 'spot', position: [-3.4, 8.2, -17], target: [0.9, 0.2, 0.3], color: [0.42, 0.66, 1], angle: 24, penumbra: 0.4, radius: 0.22, near: 5, far: 32, volumetric: 1 };
  const cut = { type: 'point', position: [0.165, 0.15, 0], color: [1, 0.47, 0.13], radius: 0.02, near: 0.02, far: 14, volumetric: 1 }, jet = [[0.55, 0.30], [1.05, 0.30], [1.6, 0.10]].map(([x, y]) => ({ type: 'point', position: [x, y, 0], color: [1, 0.42, 0.10], radius: 0.14, shadow: false, volumetric: 4000 }));
  const glow = { type: 'point', position: [0.42, 0.27, 0.30], color: [1, 0.44, 0.12], radius: 0.05, near: 0.02, far: 14, volumetric: 0 }; // near side of the spray: shows the face of the saw
  const fill = { type: 'spot', position: [-1.6, 2.6, 2.4], target: [0, 0.25, 0], color: [0.55, 0.74, 1], angle: 22, penumbra: 0.8, radius: 0.3, near: 0.8, far: 8, volumetric: 0.2 };
  // The floor sees the real sparks (mirror image and light map), so the point lights must not leave round highlights in the puddles: a plate that exists only for them, in their shadow passes, keeps them off it.
  r.add({ mesh: shapes.plane({ size: [16, 16] }), material: r.material({ doubleSided: true, wgsl: 'fn deform(v: ptr<function, Vertex>) { if (distance(cam.eye, cam.mainEye) < 1e-4 || cam.eye.y > 1.0 || cam.eye.y < 0.0 || cam.clip.w > -0.5) { (*v).position = vec3f(0.0, -5.0, 0.0); } }' }), instances: [{ position: [0, 0.043, 0] }], reflect: false });
  r.lights = [dusk, cut, glow, fill, ...jet];
  return { floor, steel, disc, glass, dusk, cut, glow, fill, jet, setAngle(a) { const q = Q.mul(Q.axis([0, 0, 1], a), X90); wheel.setInstances([{ position: W, rotation: q }]); bolt.setInstances([{ position: [W[0], W[1], 0.004], rotation: q, data: [0.25, 0.1, 0, 0] }]); }, destroy() { env.destroy(); } };
}
