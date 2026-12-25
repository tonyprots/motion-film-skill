/** Demo renderer: a dusty industrial hall. One hard sun plus several sky directions per sub-frame, each with its own shadow map, so a finished frame integrates 24-96 real shadowed light directions. */
import { M, V, rng } from '../../../core/math.js';
import '../render.js';
const S = 2048, NL = 7;
const shade = /* wgsl */`
#include <view>
#include <pbr>
#include <noise>
#include <color>
#include <rigid>
fn hall(d: vec3f, rough: f32) -> vec3f { // analytic surroundings for reflections
  let f = 0.03 + rough * 0.35; var c = mix(st.ground.rgb * 0.5, st.zenith.rgb, smoothstep(-0.25 - f, 0.4 + f, d.y));
  let b = normalize(st.windowDir.xyz); let r = normalize(cross(vec3f(0.0, 1.0, 0.0), b)); let u = cross(b, r); let z = dot(d, b); let p = vec2f(dot(d, r), dot(d, u)) / max(z, 0.02);
  let q = smoothstep(vec2f(st.windowDir.w, 0.42) + f, vec2f(st.windowDir.w, 0.42) - f, abs(p)); let bars = mix(smoothstep(0.02, 0.05 + f, abs(fract(p.x * 2.5) - 0.5)), 1.0, saturate(rough * 3.0));
  if (z > 0.0) { c += st.window.rgb * q.x * q.y * bars; } return c; }
fn shadowTap(i: i32, w: vec3f, n: vec3f, s: ptr<function, u32>) -> f32 {
  let q = lights.m[i] * vec4f(w + n * lights.bias, 1.0); let uv = q.xy * vec2f(0.5, -0.5) + 0.5; if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0)) || q.z >= 1.0) { return 1.0; }
  var v = 0.0; for (var k = 0; k < 3; k++) { let o = (rand2(s) - 0.5) * 2.6 / ${S}.0; v += textureSampleCompareLevel(shadowTex, shadowSmp, uv + o, i, q.z); } return v / 3.0; }
struct Surf { albedo: vec3f, rough: f32, metal: f32, n: vec3f, occ: f32 }
fn light(w: vec3f, ng: vec3f, m: Surf, v: vec3f, s: ptr<function, u32>) -> vec3f {
  var c = vec3f(0.0); var vis = 0.0;
  for (var i = 0; i < ${NL}; i++) { let l = lights.d[i].xyz; let g = dot(ng, l); if (g <= 0.0 || dot(m.n, l) <= 0.0) { continue; } let sh = shadowTap(i, w, ng, s); if (i > 0) { vis += sh * g; } c += lights.c[i].rgb * sh * brdf(m.n, v, l, m.albedo, m.metal, max(m.rough, select(0.35, 0.12, i == 0))) * select(m.occ, 1.0, i == 0); }
  let ao = saturate(vis / ${NL - 1}.0 * 2.0); let amb = (st.ground.rgb * (0.65 - 0.35 * m.n.y) + st.zenith.rgb * 0.12) * mix(0.25, 1.0, ao) * m.occ; c += m.albedo * (1.0 - m.metal) * amb;
  let r = reflect(-v, m.n); let f0 = mix(vec3f(0.04), m.albedo, m.metal); return c + hall(r, m.rough) * envBRDF(f0, m.rough, max(dot(m.n, v), 0.02)) * mix(0.15, 1.0, ao) * m.occ; }
fn haze(c: vec3f, w: vec3f) -> vec3f { let d = length(w - view.eye); let t = exp(-max(d - st.fog.w, 0.0) * st.fogDensity); return mix(st.fog.rgb, c, t); }
fn bump(n: vec3f, g: vec3f, k: f32) -> vec3f { return normalize(n - k * (g - n * dot(g, n))); }
`;
const fields = { zenith: 'vec4f', ground: 'vec4f', window: 'vec4f', windowDir: 'vec4f', fog: 'vec4f', fogDensity: 'f32', dustDensity: 'f32', time: 'f32', dustOn: 'f32', boxLo: 'vec3f', steps: 'f32', boxSize: 'vec3f', floorScale: 'f32', dustTint: 'vec4f', floorTone: 'f32', floorRough: 'f32' };

export class Stage {
  constructor(gpu, o) {
    this.gpu = gpu; this.o = { center: [0, 1, 0], radius: 6, sun: [0.55, 0.62, -0.56], sunColor: [11, 9.2, 7], sunSize: 0.02, zenith: [0.30, 0.36, 0.46], ground: [0.05, 0.045, 0.04], window: [3, 3.3, 3.8], windowDir: [-0.7, 0.35, -0.75, 0.9], fog: [0.02, 0.022, 0.026], fogStart: 8, fogDensity: 0.05, dust: null, ...o };
    this.U = gpu.uniforms('StageU', { ...fields }); this.L = gpu.uniforms('LightsU', { m: 'mat4x4f[7]'.replace('mat4x4f[7]', 'vec4f[28]'), d: 'vec4f[7]', c: 'vec4f[7]', bias: 'f32' }); this.LW = this.L.wgsl.replace('m: array<vec4f, 28>', 'm: array<mat4x4f, 7>');
    this.smU = gpu.uniforms('SmU', { vp: 'mat4x4f', seed: 'u32' }); this.sm = gpu.texture({ label: 'shadows', size: [S, S, NL], format: 'depth32float', array: true });
    const binds = this.U.wgsl + this.LW + /* wgsl */`
@group(0) @binding(0) var<uniform> view: View; @group(0) @binding(1) var<uniform> st: StageU; @group(0) @binding(2) var<uniform> lights: LightsU; @group(0) @binding(3) var shadowTex: texture_depth_2d_array; @group(0) @binding(4) var shadowSmp: sampler_comparison;
@group(0) @binding(5) var<storage, read> rigidVerts: array<RigidVertex>; @group(0) @binding(6) var<storage, read> rigidXf: array<RigidXf>; @group(0) @binding(7) var<storage, read> matOf: array<u32>;
struct VO { @builtin(position) pos: vec4f, @location(0) w: vec3f, @location(1) n: vec3f, @location(2) rest: vec3f, @location(3) @interpolate(flat) piece: u32, @location(4) kind: f32, @location(5) edge: f32 }
@vertex fn vs(@builtin(vertex_index) i: u32) -> VO { let v = rigidVerts[i]; let x = rigidXf[v.piece]; var o: VO; o.w = rigidPoint(x, v.pos); o.n = rigidRotate(x.rot, v.normal); o.rest = v.rest; o.piece = v.piece; o.kind = v.kind; o.edge = v.edge; o.pos = view.viewProj * vec4f(o.w, 1.0); return o; }
`;
    const solid = /* wgsl */`
fn concrete(i: VO, rot: vec4f) -> Surf {
  var m: Surf; m.metal = 0.0; m.occ = 1.0; let r = i.rest / st.floorScale; let n = normalize(i.n); let inv = vec4f(-rot.xyz, rot.w); let tone = hash11(i.piece * 7u + 3u);
  let big = fbm(r * 0.9, 4); let mid = fbm(r * 5.0 + 7.0, 4); let g1 = gnoised(r * 26.0); let g2 = gnoised(r * 90.0);
  if (i.kind > -0.5) { // cast surface: shutter-board lines, stains, pin holes
    let streak = fbm(vec3f(r.x * 3.0, r.y * 0.35, r.z * 3.0), 4); m.albedo = vec3f(0.36, 0.345, 0.32) * (1.0 + 0.45 * big + 0.28 * mid - 0.35 * saturate(streak * 1.6)); m.rough = 0.78 + 0.1 * mid;
    let pores = worley(r * 13.0); let hole = smoothstep(0.17, 0.09, pores.x) * step(0.62, pores.z); let y = r.y / 0.42; let seam = smoothstep(0.022, 0.006, abs(fract(y) - 0.5) ) * step(abs(i.kind - 4.5), 1.0); m.albedo *= (1.0 - 0.62 * hole) * (1.0 - 0.35 * seam); m.occ = 1.0 - 0.5 * hole - 0.25 * seam;
    m.n = bump(n, rigidRotate(rot, g1.xyz * 0.035 + g2.xyz * 0.05), 1.0);
  } else { // broken face: pale matrix with aggregate
    let a = worley(r * 21.0); let stone = smoothstep(0.52, 0.42, a.x) * step(0.35, a.z); let b = worley(r * 52.0 + 5.0); let grit = smoothstep(0.42, 0.3, b.x) * step(0.4, b.z);
    let sc = mix(mix(vec3f(0.17, 0.155, 0.145), vec3f(0.36, 0.30, 0.235), fract(a.z * 7.3)), vec3f(0.42, 0.40, 0.38), step(0.72, fract(a.z * 13.1))); m.albedo = vec3f(0.50, 0.475, 0.44) * (0.94 + 0.3 * mid + 0.22 * g2.w); m.albedo = mix(m.albedo, sc, stone * 0.85); m.albedo = mix(m.albedo, vec3f(0.28, 0.26, 0.24), grit * 0.5 * (1.0 - stone)); m.rough = mix(0.95, 0.62, stone); m.occ = mix(0.72 + 0.28 * saturate(a.x * 1.8), 1.0, stone);
    m.n = bump(n, rigidRotate(rot, g1.xyz * 0.12 + g2.xyz * 0.16 * (1.0 - stone)), 1.0);
  }
  m.albedo *= 0.94 + 0.1 * tone * step(i.kind, -0.5); return m; }
fn brick(i: VO, rot: vec4f) -> Surf { var m: Surf; m.metal = 0.0; m.occ = 1.0; let r = i.rest; let n = normalize(i.n); let t = hash11(i.piece * 11u); let t2 = hash11(i.piece * 5u + 1u); let g1 = gnoised(r * 60.0); let g2 = gnoised(r * 190.0); let f = fbm(r * 22.0, 4);
  m.albedo = mix(vec3f(0.33, 0.105, 0.06), mix(vec3f(0.42, 0.19, 0.1), vec3f(0.17, 0.08, 0.065), step(0.72, t)), t2) * (1.0 + 0.55 * f + 0.2 * g2.w); let lime = smoothstep(0.1, 0.45, fbm(r * 7.0 + t * 9.0, 4)); m.albedo = mix(m.albedo, vec3f(0.48, 0.45, 0.41), 0.5 * lime + 0.35 * smoothstep(0.006, 0.0, i.edge)); m.rough = 0.88; m.n = bump(n, rigidRotate(rot, g1.xyz * 0.12 + g2.xyz * 0.12), 1.0); return m; }
fn iron(i: VO, rot: vec4f) -> Surf { var m: Surf; m.occ = 1.0; let r = i.rest * 2.2; let n = normalize(i.n); let rust = smoothstep(-0.05, 0.4, fbm(r * 2.2 + 3.0, 5)); let g = gnoised(r * 14.0); let sc = gnoised(r * vec3f(60.0, 9.0, 60.0));
  m.albedo = mix(vec3f(0.34, 0.33, 0.32), vec3f(0.17, 0.07, 0.032) * (1.0 + 0.6 * g.w), rust); m.metal = 1.0 - rust * 0.92; m.rough = mix(0.34 + 0.12 * sc.w, 0.85, rust); m.n = bump(n, rigidRotate(rot, g.xyz * (0.03 + 0.07 * rust) + sc.xyz * 0.015), 1.0); return m; }
@fragment fn fs(i: VO, @builtin(front_facing) ff: bool) -> @location(0) vec4f {
  let mat = matOf[i.piece]; if (mat == 2u) { discard; } var s = seedPixel(vec2u(i.pos.xy), view.seed); let x = rigidXf[i.piece]; let ng = normalize(i.n); let v = normalize(view.eye - i.w); var m: Surf;
  if (mat == 0u) { m = concrete(i, x.rot); } else if (mat == 1u) { m = iron(i, x.rot); } else if (mat == 4u) { m = brick(i, x.rot); } else { m.albedo = vec3f(0.035, 0.037, 0.04); m.rough = 0.42; m.metal = 0.0; m.n = ng; m.occ = 1.0; }
  // settled dust on upward faces of everything that has been lying around broken concrete
  if (mat < 2u && st.dustOn > 0.0) { let k = smoothstep(0.35, 0.95, m.n.y) * 0.5 * saturate(x.age * 0.4) * (0.6 + 0.6 * fbm(i.w * 9.0, 3)); m.albedo = mix(m.albedo, vec3f(0.47, 0.44, 0.40), saturate(k)); m.metal *= 1.0 - saturate(k); m.rough = mix(m.rough, 0.95, saturate(k)); }
  return vec4f(haze(light(i.w, ng, m, v, &s), i.w), 1.0); }`;
    const floor = /* wgsl */`
struct FO { @builtin(position) pos: vec4f, @location(0) w: vec3f }
@vertex fn fvs(@builtin(vertex_index) i: u32) -> FO { let q = vec2f(f32(i32(i / 2u % 3u) != 0), f32(i % 2u)); var c = array<vec2f, 6>(vec2f(-1.0, -1.0), vec2f(-1.0, 1.0), vec2f(1.0, 1.0), vec2f(-1.0, -1.0), vec2f(1.0, 1.0), vec2f(1.0, -1.0)); var o: FO; o.w = vec3f(c[i].x * 90.0 * st.floorScale, q.x * 0.0, c[i].y * 90.0 * st.floorScale); o.pos = view.viewProj * vec4f(o.w, 1.0); return o; }
@fragment fn ffs(i: FO) -> @location(0) vec4f { var s = seedPixel(vec2u(i.pos.xy), view.seed); let p = i.w / st.floorScale; let v = normalize(view.eye - i.w); let far = 1.0 / (1.0 + 0.08 * length(view.eye - i.w) / st.floorScale); let a = fbm(p * 0.45, 4); let b = fbm(p * 2.6 + 3.0, 4); let g = gnoised(p * 21.0); let h = gnoised(p * 75.0); let jp = abs(fract(p.xz / 3.2 + vec2f(0.5, 0.18)) - 0.5) * 3.2; let j = smoothstep(0.012, 0.004, min(jp.x, jp.y));
  let cr = smoothstep(0.018, 0.004, abs(gnoise(p * 0.62 + 0.35 * b) + 0.06)) * smoothstep(0.1, 0.4, a + 0.25); let damp = smoothstep(0.05, 0.42, a - 0.3 * b); var m: Surf; m.metal = 0.0; m.albedo = st.floorTone * vec3f(0.19, 0.18, 0.168) * (1.0 + 0.5 * a + 0.4 * b + 0.16 * h.w * far) * (1.0 - 0.7 * j) * (1.0 - 0.55 * cr) * mix(1.0, 0.55, damp); m.rough = max(mix(0.62 + 0.18 * b, 0.27, damp), st.floorRough); m.occ = 1.0 - 0.5 * j; m.n = bump(vec3f(0.0, 1.0, 0.0), (g.xyz * 0.03 + h.xyz * 0.035) * far * (1.0 - 0.8 * damp), 1.0);
  return vec4f(haze(light(i.w, vec3f(0.0, 1.0, 0.0), m, v, &s), i.w), 1.0); }`;
    const glass = /* wgsl */`
@fragment fn gfs(i: VO) -> @location(0) vec4f { if (matOf[i.piece] != 2u) { discard; } var s = seedPixel(vec2u(i.pos.xy), view.seed); var n = normalize(i.n); let v = normalize(view.eye - i.w); if (dot(n, v) < 0.0) { n = -n; } let nv = max(dot(n, v), 0.001); let x = rigidXf[i.piece];
  if (i.kind < -0.5 && x.age == -1.0) { discard; }
  if (abs(i.kind - 4.5) < 1.0) { let wob = gnoised(i.rest * 3.0).xyz * 0.004 + (hash33(vec3i(i32(i.piece), 1, 2)) - 0.5) * 0.004; let nn = normalize(n + rigidRotate(x.rot, wob)); let F = fresnelDielectric(nv, 1.52); let rr = reflect(-v, nn); let sb = rr.x * 0.55 + rr.y * 0.85; let soft = smoothstep(0.0, 0.05, sb - 0.10) * smoothstep(0.34, 0.26, sb) * (1.0 - 0.8 * smoothstep(0.012, 0.004, abs(sb - 0.2))) * step(0.0, rr.z); var c = (hall(rr, 0.02) + st.window.rgb * 0.16 * soft) * F; /* softbox behind the camera */ let smudge = 0.002 + 0.002 * smoothstep(-0.4, 0.6, fbm(i.rest * 6.0, 3)); let sun = shadowTap(0, i.w, n, &s); c += lights.c[0].rgb * sun * smudge * 0.35 + lights.c[0].rgb * sun * brdf(nn, v, lights.d[0].xyz, vec3f(0.0), 0.0, 0.09);
    let chip = smoothstep(0.0025, 0.0, i.edge) * step(0.5, abs(x.age + 1.0)); c += chip * (0.35 * lights.c[0].rgb * sun * 0.12 + hall(n, 0.6) * 0.25); return vec4f(c, saturate(F + 0.012 + smudge + chip * 0.35)); }
  // broken edge: light is trapped and leaves here; long green absorption path, conchoidal ripples
  let rip = gnoised(i.rest * vec3f(90.0, 90.0, 260.0)); let nn = normalize(n + 0.35 * rigidRotate(x.rot, rip.xyz)); let F = fresnelDielectric(max(dot(nn, v), 0.02), 1.52); let t1 = refract(-v, nn, 1.0 / 1.52); let t2 = normalize(reflect(t1, x.rot.xyz * 0.0 + rigidRotate(x.rot, vec3f(0.0, 0.0, 1.0)))); let body = (hall(t1, 0.15) + hall(t2, 0.15)) * 0.42 * vec3f(0.42, 0.80, 0.68); let sun = shadowTap(0, i.w, n, &s); return vec4f(body + hall(reflect(-v, nn), 0.08) * F + lights.c[0].rgb * sun * (0.03 + 0.10 * saturate(dot(nn, lights.d[0].xyz))) * vec3f(0.7, 1.0, 0.9), 0.82); }`;
    const D = { depth: { write: true, format: 'depth32float' } }; const head = shade.replace('#include <view>', '#include <view>'); const code = head + binds + solid + floor + glass;
    this.solid = gpu.raster({ label: 'rigid-solid', code, vs: 'vs', fs: 'fs', ...D, cull: 'back' }); this.floorP = gpu.raster({ label: 'floor', code, vs: 'fvs', fs: 'ffs', ...D }); this.glassP = gpu.raster({ label: 'glass', code, vs: 'vs', fs: 'gfs', targets: [{ format: 'rgba16float', blend: 'premultiplied' }], depth: { write: false, format: 'depth32float' } });
    this.shadow = gpu.raster({ label: 'rigid-shadow', targets: [], vs: 'vs', fs: 'fs', depth: { format: 'depth32float', bias: 1, slope: 1.6 }, code: `#include <rigid>\n#include <hash>\n${this.smU.wgsl}
@group(0) @binding(0) var<uniform> sm: SmU; @group(0) @binding(5) var<storage, read> rigidVerts: array<RigidVertex>; @group(0) @binding(6) var<storage, read> rigidXf: array<RigidXf>; @group(0) @binding(7) var<storage, read> matOf: array<u32>;
struct SO { @builtin(position) pos: vec4f, @location(0) @interpolate(flat) g: f32 }
@vertex fn vs(@builtin(vertex_index) i: u32) -> SO { let v = rigidVerts[i]; var o: SO; o.pos = sm.vp * vec4f(rigidPoint(rigidXf[v.piece], v.pos), 1.0); o.g = select(1.0, select(0.6, 0.1, v.kind > -0.5), matOf[v.piece] == 2u); return o; }
@fragment fn fs(i: SO) { if (i.g < 1.0 && ign(i.pos.xy, sm.seed) > i.g) { discard; } }` });
    this.vol = this.o.dust ? gpu.screen({ label: 'dust', targets: [{ format: 'rgba16float', blend: 'premultiplied' }], code: head + this.U.wgsl + this.LW + /* wgsl */`
@group(0) @binding(0) var<uniform> view: View; @group(0) @binding(1) var<uniform> st: StageU; @group(0) @binding(2) var<uniform> lights: LightsU; @group(0) @binding(3) var shadowTex: texture_depth_2d_array; @group(0) @binding(4) var shadowSmp: sampler_comparison; @group(0) @binding(5) var depthTex: texture_depth_2d; @group(0) @binding(6) var dust: texture_3d<f32>; @group(0) @binding(7) var lin: sampler;
#include <phase>
fn coarse(p: vec3f) -> f32 { let q = (p - st.boxLo) / st.boxSize; if (any(q < vec3f(0.0)) || any(q > vec3f(1.0))) { return 0.0; } return textureSampleLevel(dust, lin, q, 0.0).r; }
fn dens(p: vec3f) -> f32 { let c = coarse(p); if (c < 1e-4) { return 0.0; } let q = p / st.floorScale; let w = fbm(q * 2.3 + vec3f(0.0, -st.time * 0.10, st.time * 0.05), 4); return c * max(0.0, 0.55 + 1.9 * w) + c * c * 0.12; }
@fragment fn fs(in: FsIn) -> @location(0) vec4f { var s = seedPixel(vec2u(in.pos.xy), view.seed + 77u); let ray = cameraRay(view, in.uv, vec2f(0.5)); let d0 = textureLoad(depthTex, vec2i(in.pos.xy), 0); let hit = select(length(worldFromDepth(view, in.uv, d0) - ray.o), 200.0 * st.floorScale, d0 >= 1.0);
  let a = (st.boxLo - ray.o) / ray.d; let b = (st.boxLo + st.boxSize - ray.o) / ray.d; let t0 = max(max(max(min(a.x, b.x), min(a.y, b.y)), min(a.z, b.z)), 0.02); let t1 = min(min(min(max(a.x, b.x), max(a.y, b.y)), max(a.z, b.z)), hit); if (t1 <= t0) { return vec4f(0.0); }
  let n = i32(st.steps); let dt = (t1 - t0) / f32(n); var T = 1.0; var c = vec3f(0.0); let cs = dot(ray.d, lights.d[0].xyz); let ph = phaseDual(cs, 0.62, -0.15, 0.35); let j = rand(&s);
  for (var i = 0; i < n; i++) { let p = ray.o + ray.d * (t0 + (f32(i) + j) * dt); let r = dens(p) * st.dustDensity; if (r < 1e-3) { continue; } var od = 0.0; let ls = 0.16 * st.floorScale; for (var k = 0; k < 4; k++) { od += coarse(p + lights.d[0].xyz * ls * (f32(k * k) + rand(&s))) * ls * f32(2 * k + 1); } od *= st.dustDensity;
    let q = lights.m[0] * vec4f(p, 1.0); let uv = q.xy * vec2f(0.5, -0.5) + 0.5; var sh = 1.0; if (all(uv > vec2f(0.0)) && all(uv < vec2f(1.0))) { sh = textureSampleCompareLevel(shadowTex, shadowSmp, uv, 0, q.z); }
    let li = lights.c[0].rgb * sh * (exp(-od) * ph + 0.10 * exp(-od * 0.25) * 0.25) + (st.zenith.rgb * 0.55 + st.ground.rgb) * exp(-od * 0.35) * 0.6; let e = exp(-r * dt); c += T * (1.0 - e) * li * st.dustTint.rgb; T *= e; if (T < 0.01) { break; } }
  return vec4f(c, 1.0 - T); }` }) : null;
    if (this.o.dust) { const [x, y, z] = this.o.dust.res; this.dustBuf = gpu.buffer(4 * x * y * z); this.dustTex = gpu.texture({ size: [x, y, z], format: 'rgba16float' }); this.up = gpu.kernel({ label: 'dust-upload', code: `@group(0) @binding(0) var<storage, read> src: array<f32>; @group(0) @binding(1) var dst: texture_storage_3d<rgba16float, write>; @compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) i: vec3u) { let s = textureDimensions(dst); if (any(i >= s)) { return; } textureStore(dst, i, vec4f(src[i.x + s.x * (i.y + s.y * i.z)])); }` }); }
  }
  lights(view, sub, N) {
    const o = this.o, R = o.radius, dirs = [], cols = [], ms = [], norm = V.norm, c = o.center, scl = o.scale || 1; const j = (sub + 0.5) / N, a = sub * 2.39996, q = o.sunSize * Math.sqrt(j), s0 = norm(o.sun), t = norm(V.cross(s0, [0, 1, 0])), b = V.cross(s0, t); dirs.push(norm(V.add(s0, V.add(V.mul(t, q * Math.cos(a)), V.mul(b, q * Math.sin(a)))))); cols.push(o.sunColor);
    const K = N * (NL - 1), win = norm(o.windowDir.slice(0, 3)); for (let k = 0; k < NL - 1; k++) { const i = k * N + sub, u = (i + 0.5) / K, f = (i * 0.7548776662466927 + 0.31) % 1, r = Math.sqrt(u * 0.96), p = f * 2 * Math.PI, d = [r * Math.cos(p), Math.sqrt(1 - r * r), r * Math.sin(p)], w = Math.max(0, V.dot(d, win)) ** 6, L = o.zenith.map((z, m) => (z + o.window[m] * 0.55 * w) * Math.PI / (NL - 1)); dirs.push(d); cols.push(L); }
    // brdf() already contains n·l, and directions are cosine-distributed about +y, so divide by d.y
    for (let i = 0; i < NL; i++) { const d = dirs[i]; if (i) cols[i] = cols[i].map((x) => x / Math.max(d[1], 0.2)); ms.push(M.mul(M.ortho(-R, R, -R, R, 0, 4 * R), M.lookAt(V.mad(c, d, 2 * R), c, Math.abs(d[1]) > 0.95 ? [1, 0, 0] : [0, 1, 0]))); }
    this.ms = ms; this.L.set({ m: ms.flatMap((x) => Array.from(x)), d: dirs.map((d) => [...d, 0]).flat(), c: cols.map((x) => [...x, 0]).flat(), bias: 0.004 * scl + 2.5 * R / S }); void view;
  }
  render({ target, view, sub, subCount, buffers, mats, time, dustGrid }) {
    const g = this.gpu, o = this.o; if (!this.depth || this.depth.width !== target.width) this.depth = g.texture({ size: [target.width, target.height], format: 'depth32float' });
    this.lights(view, sub, subCount); this.U.set({ zenith: [...o.zenith, 0], ground: [...o.ground, 0], window: [...o.window, 0], windowDir: o.windowDir, fog: [...o.fog, o.fogStart], fogDensity: o.fogDensity, floorTone: o.floorTone ?? 1, floorRough: o.floorRough ?? 0, time, dustOn: o.dust ? 1 : 0, floorScale: o.scale || 1, ...(o.dust ? { boxLo: o.dust.lo, boxSize: o.dust.size, steps: o.dust.steps || 40, dustDensity: o.dust.density, dustTint: [...(o.dust.tint || [0.90, 0.875, 0.84]), 0] } : {}) });
    for (let i = 0; i < NL; i++) { this.smU.set({ vp: this.ms[i], seed: sub * 7 + i }); const p = g.pass([], { depth: this.sm.view({ layer: i, mip: 0 }) }); buffers.draw(p, this.shadow, { sm: this.smU, matOf: mats }); p.end(); }
    const B = { view, st: this.U, lights: this.L, shadowTex: this.sm, shadowSmp: g.samplers.shadow, matOf: mats }; let p = g.pass(target, { clear: [...o.fog, 1], depth: this.depth }); buffers.draw(p, this.solid, B); this.floorP.draw(p, B, 6); p.end();
    if (o.glass) { p = g.pass(target, { load: true, depth: this.depth, depthReadOnly: true }); buffers.draw(p, this.glassP, B); p.end(); }
    if (this.vol && dustGrid) { g.flush(); g.write(this.dustBuf, dustGrid); this.up.over({ src: this.dustBuf, dst: this.dustTex }, this.dustTex.size); this.vol.full({ view, st: this.U, lights: this.L, shadowTex: this.sm, shadowSmp: g.samplers.shadow, depthTex: this.depth, dust: this.dustTex, lin: g.samplers.linear }, target, { load: true }); }
  }
  dispose() { for (const x of [this.U, this.L, this.smU, this.sm, this.depth, this.dustBuf, this.dustTex]) x?.destroy(); }
}

/** Light-weight dust: particles born from break and hit events, splatted into a density grid. */
export class Dust {
  constructor({ lo, size, res, max = 5000, seed = 5, scale = 1, fade = 0.16, sink = 0.03 }) { Object.assign(this, { lo, size, res, max, scale, fade, sink }); this.r = rng(seed); this.p = []; this.grid = new Float32Array(res[0] * res[1] * res[2]); }
  emit(pos, vel, mass, radius) { if (this.p.length >= this.max) this.p.splice(0, 200); const r = this.r, s = r.sphere(), sp = r() * 0.5 * this.scale; this.p.push({ x: pos[0], y: pos[1], z: pos[2], u: vel[0] + s[0] * sp, v: vel[1] + Math.abs(s[1]) * sp, w: vel[2] + s[2] * sp, m: mass, r: radius * (0.7 + 0.6 * r()), a: 0, ph: r() * 100 }); }
  step(dt, time) { const k = Math.exp(-dt * 2.6), S = this.scale; for (const q of this.p) { q.a += dt; const f = 0.5 / S, X = q.x * f, Y = q.y * f, Z = q.z * f, t = time * 0.25; const cu = Math.sin(Y * 3.1 + t + q.ph * 0.01) + Math.cos(Z * 2.3 - t), cv = Math.sin(Z * 2.9 + t) + Math.cos(X * 3.3 + t), cw = Math.sin(X * 2.7 - t) + Math.cos(Y * 2.1 + t); q.u = q.u * k + cu * 0.11 * S * dt * 2; q.v = q.v * k + (cv * 0.08 - this.sink) * S * dt * 2; q.w = q.w * k + cw * 0.11 * S * dt * 2; q.x += q.u * dt; q.y += q.v * dt; q.z += q.w * dt; if (q.y < q.r * 0.3) { q.y = q.r * 0.3; q.v = Math.abs(q.v) * 0.1; q.u *= 1.0; } q.r += dt * 0.16 * S * Math.exp(-q.a * 0.5); } this.p = this.p.filter((q) => q.a < 14); }
  splat() { const { grid: G, res: [X, Y, Z], lo, size, fade } = this, hx = size[0] / X, hy = size[1] / Y, hz = size[2] / Z; G.fill(0); for (const q of this.p) { const r = Math.max(q.r, hx * 1.3), n = q.m * Math.min(1, q.a * 12) * Math.exp(-q.a * fade) / (r * r * r), x0 = Math.max(0, Math.floor((q.x - r - lo[0]) / hx)), x1 = Math.min(X - 1, Math.ceil((q.x + r - lo[0]) / hx)), y0 = Math.max(0, Math.floor((q.y - r - lo[1]) / hy)), y1 = Math.min(Y - 1, Math.ceil((q.y + r - lo[1]) / hy)), z0 = Math.max(0, Math.floor((q.z - r - lo[2]) / hz)), z1 = Math.min(Z - 1, Math.ceil((q.z + r - lo[2]) / hz)), i2 = 1 / (r * r); for (let z = z0; z <= z1; z++) { const c = lo[2] + (z + 0.5) * hz - q.z; for (let y = y0; y <= y1; y++) { const b = lo[1] + (y + 0.5) * hy - q.y, e = c * c + b * b; if (e * i2 > 1) continue; for (let x = x0; x <= x1; x++) { const a = lo[0] + (x + 0.5) * hx - q.x, d = (e + a * a) * i2; if (d < 1) G[x + X * (y + Y * z)] += n * (1 - d) * (1 - d); } } } } return G; }
}
