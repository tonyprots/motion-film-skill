/**
 * renderer.js: draws the lake, the mountains, the cloth of night and the daylight behind it.
 * Night is not painted: the sky shader only knows a bright morning. Cloth transmits a few percent of it per layer (Beer's law on the summed optical
 * depth), stars are pinholes that pass it unfiltered, and the moon is the sun seen through the weave.
 */
import { M } from '../../core/math.js';
import { SkyLight } from './sky-light.js';

const skyJS = (d, sun) => { const e = Math.max(d[1], 0), c = Math.max(d[0] * sun[0] + d[1] * sun[1] + d[2] * sun[2], 0), g = 0.40 * c ** 6 + 0.9 * c ** 50; const S = [[1.25, 0.58, 0.34], [0.60, 0.68, 0.76], [0.045, 0.22, 0.58]], a = Math.min(e / 0.17, 1), b = Math.min(Math.max((e - 0.12) / 0.75, 0), 1) ** 0.7, s = a * a * (3 - 2 * a); return [0, 1, 2].map((i) => { const m = S[0][i] + (S[1][i] - S[0][i]) * s; return m + (S[2][i] - m) * b + g * [1, 0.72, 0.40][i]; }); };

export class NightRenderer {
  constructor(gpu, { cloth, terrain, view, width, height, q, rng, sunDir, seam }) {
    Object.assign(this, { gpu, cloth, terrain, view, width, height, q, sunDir }); const T = terrain, f = (x) => Number(x).toFixed(5), W = cloth.o.width, L = cloth.length;
    this.light = new SkyLight(gpu, { size: q.shadow, dirs: q.dirs, min: [-20, -0.6, -20.5], max: [20, 14.5, 1], radiance: (d) => { const c = skyJS(d, sunDir); return d[2] > -0.3 || d[1] > -0.75 * d[2] ? c.map((x) => x * this.open) : c; }, sun: { dir: sunDir, irradiance: [6.2, 5.6, 4.7], angle: 0.02 } });
    this.C = gpu.uniforms('Cam', { vp: 'mat4x4f', eye: 'vec3f', mirror: 'f32', res: 'vec2f', px: 'f32', pad: 'f32' });
    this.G = gpu.uniforms('Scene', { sun: 'vec3f', time: 'f32', sigma: 'vec3f', open: 'f32', figure: 'vec3f', figureH: 'f32', hand: 'vec3f', pull: 'f32', stars: 'f32', ember: 'f32', haze: 'f32', sheen: 'f32', breeze: 'f32', threadLen: 'f32', knot: 'u32', thread: 'f32', cloud: 'f32', wind: 'f32' });
    const common = /* wgsl */`
#include <view>
#include <noise>
#include <color>
#include <sdf>
${this.C.wgsl}${this.G.wgsl}
@group(0) @binding(0) var<uniform> view: View; @group(0) @binding(1) var<uniform> cam: Cam; @group(0) @binding(2) var<uniform> G: Scene; @group(0) @binding(3) var smp: sampler;
${this.light.wgsl(0, 4)}
${T.wgsl(0, 7)}
@group(0) @binding(8) var<storage, read> surf: array<vec4f>; @group(0) @binding(9) var weave: texture_2d<f32>;
@group(0) @binding(10) var<storage, read> pos: array<vec4f>; @group(0) @binding(11) var<storage, read> nrm: array<vec4f>; @group(0) @binding(12) var<storage, read> uvs: array<vec2f>;
const CW = ${f(W)}; const CL = ${f(L)}; const CN = ${cloth.count}u; const SEAM = ${f(seam)};
fn skyBase(d: vec3f) -> vec3f { let e = max(d.y, 0.0); let c = max(dot(d, G.sun), 0.0); let g = 0.40 * pow(c, 6.0) + 0.9 * pow(c, 50.0); return mix(mix(vec3f(1.25, 0.58, 0.34), vec3f(0.60, 0.68, 0.76), smoothstep(0.0, 0.17, e)), vec3f(0.045, 0.22, 0.58), pow(saturate((e - 0.12) / 0.75), 0.7)) + g * vec3f(1.0, 0.72, 0.40); }
fn skyDay(d: vec3f) -> vec3f {
  var c = skyBase(d); let y = max(d.y, 0.0) + 0.06; let p = vec3f(d.x / y * 0.55 + G.time * 0.004, d.z / y * 1.5, 2.0); let w = fbm(p * 0.7, 3);
  let cir = smoothstep(-0.05, 0.75, fbm(p * vec3f(0.6, 1.2, 1.0) + w * 1.6, 6) + 0.06) * smoothstep(0.02, 0.22, d.y); let s = max(dot(d, G.sun), 0.0);
  c = mix(c, vec3f(1.0, 0.80, 0.74) * (0.75 + 1.3 * pow(s, 14.0)), cir * 0.7 * G.cloud);
  return c + vec3f(1.0, 0.75, 0.45) * (1.6 * pow(s, 700.0) + 3.0 * pow(s, 5000.0)) + vec3f(1.0, 0.90, 0.72) * 80.0 * smoothstep(0.99980, 0.999855, dot(d, G.sun));
}
fn tint() -> vec3f { return exp(-G.sigma); }
fn matCoord(i: u32) -> vec2f { let u = uvs[i]; return vec2f(select(1.0, -1.0, i < CN) * u.x * CW, u.y * CL); }
fn weaveUV(m: vec2f) -> vec2f { return vec2f(m.x / CW * 0.5 + 0.5, m.y / CL); }
fn irradiance(p: vec3f, n: vec3f, px: vec2f) -> vec3f { var e = vec3f(0.0); var s = seedPixel(vec2u(px), view.seed);
  for (var k = 0u; k < lights.count; k++) { let c = dot(n, lights.dir[k].xyz); let j = rand2(&s) - 0.5; if (c <= 0.0) { continue; } let v = lightVis(k, p + n * 0.03, j * 2.0, vec2f(0.03 + 0.05 * (1.0 - c), 0.04)); e += lights.rad[k].rgb * c * v.x * mix(tint(), vec3f(1.0), v.y); }
  return e / 3.14159; }
fn mirrorClip(y: f32) -> bool { return cam.mirror > 0.5 && y < 0.0; }
`;
    const col = 'rgba16float', S = (label, code, targets = [col]) => gpu.screen({ label, targets, code: common + code }), R = (o) => gpu.raster({ ...o, code: common + o.code });
    /* ---- light cameras ---- */
    const shadow = (label, body, extra = '') => gpu.raster({ label, fs: null, targets: [], depth: true, code: this.light.L.wgsl + /* wgsl */`@group(0) @binding(0) var<uniform> lc: LightCam; ${extra} @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { ${body} }` });
    this.shCloth = shadow('shadow cloth', 'return lc.vp * vec4f(pos[i].xyz, 1.0);', '@group(0) @binding(1) var<storage, read> pos: array<vec4f>;');
    this.shLand = shadow('shadow land', 'let c = vec2i(i32(i % u32(TN.x)), i32(i / u32(TN.x))); let p = TMIN + vec2f(c) / vec2f(TN - 1) * (TMAX - TMIN); return lc.vp * vec4f(p.x, terrainAt(c), p.y, 1.0);', T.wgsl(0, 1));
    const grid = (s) => { const a = [], nx = Math.floor((T.nx - 1) / s), nz = Math.floor((T.nz - 1) / s), o = new Uint32Array(nx * nz * 6); let k = 0; for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) { const p = (j * T.nx + i) * s, r = p + s, d = p + s * T.nx, e = d + s; o.set([p, d, r, r, d, e], k); k += 6; } return { buffer: gpu.buffer(o), count: o.length, a }; };
    this.land = grid(1); this.landLow = grid(2);
    /* ---- opaque world ---- */
    this.sky = S('sky', /* wgsl */`@fragment fn fs(in: FsIn) -> @location(0) vec4f { var d = cameraRay(view, in.uv, vec2f(0.5)).d; if (cam.mirror > 0.5) { d.y = -d.y; if (d.y < -0.004) { return vec4f(0.0, 0.0, 0.0, 1.0); } } return vec4f(skyDay(normalize(vec3f(d.x, max(d.y, 0.0), d.z))), 1.0); }`);
    this.landP = R({ label: 'land', targets: [col], depth: true, code: /* wgsl */`
struct O { @builtin(position) p: vec4f, @location(0) w: vec3f, @location(1) s: vec4f }
@vertex fn vs(@builtin(vertex_index) i: u32) -> O { let c = vec2i(i32(i % u32(TN.x)), i32(i / u32(TN.x))); let g = TMIN + vec2f(c) / vec2f(TN - 1) * (TMAX - TMIN); var o: O; o.w = vec3f(g.x, terrainAt(c), g.y); o.p = cam.vp * vec4f(o.w, 1.0); o.s = surf[i]; return o; }
@fragment fn fs(in: O) -> @location(0) vec4f {
  if (mirrorClip(in.w.y + 0.05)) { discard; } let dist = distance(in.w, cam.eye); let fp = dist * cam.px; var n = normalize(in.s.xyz); let near = smoothstep(4.5, 3.0, dist);
  var bump = vec3f(0.0); var fr = 9.0; var am = 0.55; for (var o = 0; o < 6; o++) { let fade = 1.0 - smoothstep(0.25, 0.6, fr * fp); if (fade <= 0.0) { break; } bump += am * fade * gnoised(in.w * fr + f32(o) * 7.0).xyz; fr *= 2.1; am *= 0.72; }
  let rough = 1.0 - smoothstep(0.62, 0.86, n.y); n = normalize(n - (bump - n * dot(bump, n)) * mix(0.10, 0.34, rough));
  let patchy = 0.5 * gnoise(in.w * 3.1) + 0.3 * gnoise(in.w * 9.0); let snow = smoothstep(0.60, 0.74, mix(in.s.y, n.y, 0.35) + 0.10 * patchy + 0.10 * (in.w.y - 0.7) + 0.16 * in.s.w) * smoothstep(0.06, 0.34, in.w.y + 0.12 * patchy) * (1.0 - near);
  let strata = 0.5 + 0.5 * gnoise(vec3f(in.w.x * 0.6, in.w.y * 14.0 + gnoise(in.w * 1.5) * 1.5, in.w.z * 0.6));
  var alb = mix(vec3f(0.055, 0.058, 0.066), vec3f(0.15, 0.145, 0.145), strata) ; alb = mix(alb, vec3f(0.035, 0.036, 0.04), near); alb = mix(alb, vec3f(0.80, 0.84, 0.90), snow);
  let wet = smoothstep(0.05, 0.0, in.w.y); alb *= mix(1.0, 0.4, wet);
  return vec4f(alb * irradiance(in.w, n, in.p.xy), 1.0); }` });
    this.water = R({ label: 'water', targets: [col], depth: true, code: /* wgsl */`
@group(1) @binding(0) var refl: texture_2d<f32>;
struct O { @builtin(position) p: vec4f, @location(0) w: vec3f }
@vertex fn vs(@builtin(vertex_index) i: u32) -> O { let q = array<vec2f, 6>(vec2f(-60.0, -40.0), vec2f(-60.0, 8.0), vec2f(60.0, -40.0), vec2f(60.0, -40.0), vec2f(-60.0, 8.0), vec2f(60.0, 8.0))[i]; var o: O; o.w = vec3f(q.x, 0.0, q.y); o.p = cam.vp * vec4f(o.w, 1.0); return o; }
@fragment fn fs(in: O) -> @location(0) vec4f {
  let v = cam.eye - in.w; let dist = length(v); let V = v / dist; var g = vec2f(0.0); var fr = 2.2; var am = 0.010; let fp = dist * cam.px / max(V.y, 0.05);
  let gust = 0.35 + 0.65 * smoothstep(-0.2, 0.5, gnoise(vec3f(in.w.xz * 0.45 - G.time * vec2f(0.05, -0.12), 4.0)));
  for (var o = 0; o < 6; o++) { let fade = 1.0 - smoothstep(0.2, 0.7, fr * fp); let a = f32(o) * 1.9; let r = vec2f(in.w.x * cos(a) - in.w.z * sin(a), in.w.x * sin(a) + in.w.z * cos(a)); let d = gnoised(vec3f(r * fr, G.time * (0.35 + 0.16 * f32(o)) + f32(o) * 9.0)).xy; g += am * fade * vec2f(d.x * cos(a) + d.y * sin(a), -d.x * sin(a) + d.y * cos(a)); fr *= 1.9; am *= 0.86; }
  g *= G.breeze * gust; let n = normalize(vec3f(-g.x, 1.0, -g.y)); let c = max(dot(n, V), 0.02); let F = 0.02 + 0.98 * pow(1.0 - c, 5.0);
  let uv = in.p.xy / cam.res + vec2f(g.x, -g.y * 1.6 - abs(g.y) * 0.4) * vec2f(0.55, 0.9);
  let rf = textureSampleLevel(refl, smp, clamp(uv, vec2f(0.002), vec2f(0.998)), 0.0).rgb;
  let body = vec3f(0.006, 0.020, 0.026) * irradiance(in.w, vec3f(0.0, 1.0, 0.0), in.p.xy) * 3.0; return vec4f(mix(body, rf, F), 1.0); }` });
    this.figure = R({ label: 'figure', targets: [col], depth: true, code: /* wgsl */`
struct O { @builtin(position) p: vec4f, @location(0) w: vec3f }
struct F { @location(0) c: vec4f, @builtin(frag_depth) z: f32 }
@vertex fn vs(@builtin(vertex_index) i: u32) -> O { let q = array<vec2f, 6>(vec2f(-1.0, 0.0), vec2f(1.0, 0.0), vec2f(-1.0, 1.0), vec2f(-1.0, 1.0), vec2f(1.0, 0.0), vec2f(1.0, 1.0))[i]; let c = G.figure; let r = normalize(cross(vec3f(0.0, 1.0, 0.0), cam.eye - c)); var o: O; o.w = c + (r * q.x * 0.6 + vec3f(0.0, q.y * 1.45 - 0.08, 0.0)) * G.figureH; o.p = cam.vp * vec4f(o.w, 1.0); return o; }
fn scarfAt(p: vec3f) -> f32 { let w = G.wind; var s = p - vec3f(-0.02, 0.86, 0.045); s = vec3f(-s.x * 0.86 + s.z * 0.5, s.y, s.x * 0.5 + s.z * 0.86); let sl = clamp(s.x / 0.50, 0.0, 1.0); s.y += 0.62 * sl * (1.0 - w) * 0.36 + 0.05 * sl; s.y -= 0.045 * sin(sl * 8.0 - G.time * 6.0) * sl * w; s.z -= 0.05 * sin(sl * 6.0 - G.time * 5.0) * sl * w;
  return sdBox(s - vec3f(0.25, 0.0, 0.0), vec3f(0.25, 0.026 * (1.0 - 0.45 * sl), 0.004)) * 0.6 - 0.002; }
fn person(p0: vec3f) -> f32 { // unit height, facing -z; k = how far the thread has been pulled
  let k = G.pull; var p = p0; let bend = 0.10 * k; p.z -= bend * p.y * p.y; let w = G.wind; let fl = sin(p.y * 9.0 - G.time * 5.0 + p.x * 4.0);
  let hem = clamp((0.80 - p.y) / 0.48, 0.0, 1.0); var q = p; q.z -= w * 0.10 * hem * hem * (1.0 + 0.25 * fl); q.x -= 0.018 * w * hem * fl; let r = mix(0.092, 0.158, pow(hem, 1.3)) + 0.006 * sin(atan2(q.x, q.z) * 9.0) * hem;
  var d = smax(length(vec2f(q.x, q.z * 1.35)) - r, abs(q.y - 0.575) - 0.245, 0.05) * 0.75;
  d = smin(d, sdCapsule(p, vec3f(-0.075, 0.795, 0.0), vec3f(0.075, 0.795, 0.0), 0.048), 0.06);
  d = smin(d, sdCapsule(p, vec3f(0.0, 0.82, 0.0), vec3f(0.0, 0.88, -0.005), 0.032), 0.03); d = smin(d, length((p - vec3f(0.0, 0.935, -0.008)) * vec3f(1.12, 0.92, 1.0)) - 0.064, 0.012); d = smin(d, length(p - vec3f(0.0, 0.965, 0.058)) - 0.034, 0.015);
  let st = 0.06 + 0.05 * k; d = min(d, sdCapsule(p, vec3f(-0.05, 0.40, 0.0), vec3f(-0.058, 0.03, -st), 0.033)); d = min(d, sdCapsule(p, vec3f(0.05, 0.40, 0.0), vec3f(0.062, 0.03, st), 0.033));
  d = min(d, sdCapsule(p, vec3f(-0.058, 0.02, -st), vec3f(-0.062, 0.015, -st - 0.075), 0.022)); d = min(d, sdCapsule(p, vec3f(0.062, 0.02, st), vec3f(0.075, 0.015, st - 0.07), 0.022));
  let h = mix(vec3f(0.17, 1.20, -0.06), vec3f(0.24, 0.66, -0.10), k); let e1 = mix(vec3f(0.155, 0.99, -0.02), vec3f(0.215, 0.70, 0.05), k); let e2 = mix(vec3f(-0.13, 0.62, 0.0), vec3f(-0.15, 0.61, 0.0), k); let h2 = vec3f(-0.15, 0.45, -0.03);
  let arm = min(min(sdCapsule(p, vec3f(0.09, 0.795, 0.0), e1, 0.034), sdCapsule(p, e1, h, 0.026)), min(sdCapsule(p, vec3f(-0.09, 0.795, 0.0), e2, 0.034), sdCapsule(p, e2, h2, 0.026))); d = smin(d, arm, 0.03);
  let so = scarfAt(p); d = min(d, so); d = smin(d, sdTorus(p - vec3f(0.0, 0.862, 0.0), vec2f(0.042, 0.024)), 0.01);
  return d; }
@fragment fn fs(in: O) -> F { let o = (cam.eye - G.figure) / G.figureH; let d = normalize(in.w - cam.eye); var t = max(distance(in.w, cam.eye) / G.figureH - 0.7, 0.0); var hit = false; for (var i = 0; i < 90; i++) { let s = person(o + d * t); if (s < 0.0008) { hit = true; break; } t += s * 0.8; if (t > length(o) + 1.2) { break; } } if (!hit) { discard; }
  let p = o + d * t; let e = vec2f(0.002, -0.002); let n = normalize(e.xyy * person(p + e.xyy) + e.yyx * person(p + e.yyx) + e.yxy * person(p + e.yxy) + e.xxx * person(p + e.xxx)); let w = G.figure + p * G.figureH; if (mirrorClip(w.y)) { discard; }
  let b = vec3f(p.xy, p.z - 0.10 * G.pull * p.y * p.y); let scarf = f32(sdTorus(b - vec3f(0.0, 0.862, 0.0), vec2f(0.042, 0.027)) < 0.004 || scarfAt(b) < 0.004); let alb = mix(vec3f(0.030, 0.032, 0.040), vec3f(0.55, 0.05, 0.04), scarf); let rim = pow(1.0 - abs(dot(n, d)), 3.0); let q = cam.vp * vec4f(w, 1.0); return F(vec4f((alb + 0.10 * rim) * irradiance(w, n, in.p.xy) + scarf * vec3f(0.50, 0.03, 0.015) * irradiance(w, -n, in.p.xy), 1.0), q.z / q.w); }` });
    /* ---- cloth ---- */
    const clothVS = /* wgsl */`
struct O { @builtin(position) p: vec4f, @location(0) w: vec3f, @location(1) n: vec3f, @location(2) m: vec2f }
@vertex fn vs(@builtin(vertex_index) i: u32) -> O { var o: O; o.w = pos[i].xyz; o.p = cam.vp * vec4f(o.w, 1.0); o.n = nrm[i].xyz; o.m = matCoord(i); return o; }
fn threads(m: vec2f, dist: f32) -> f32 { let f = 46.0; let k = 1.0 - smoothstep(0.12, 0.42, dist * cam.px * f / 3.14); if (k <= 0.0) { return 0.0; } let q = m * f; let c = vec2f(sin(q.x), sin(q.y)); let over = sin(q.x * 0.5) * sin(q.y * 0.5); return k * (0.10 * (c.x * c.x + c.y * c.y - 1.0) + 0.06 * sign(over) * c.x * c.y + 0.10 * gnoise(vec3f(m.x * 38.0, m.y * 1.1, 1.0)) + 0.10 * gnoise(vec3f(m.x * 1.1, m.y * 38.0, 2.0))); }
fn tauOf(m: vec2f, n: vec3f, v: vec3f, dist: f32) -> f32 { let t = textureSampleLevel(weave, smp, weaveUV(m), 0.0).x; return t * (1.0 + threads(m, dist)) / max(abs(dot(normalize(n), v)), 0.22); }
`;
    this.layers = R({ label: 'cloth layers', targets: [{ format: 'r16float', blend: 'add' }], depth: { write: false }, code: clothVS + /* wgsl */`@fragment fn fs(in: O) -> @location(0) f32 { return tauOf(in.m, in.n, normalize(cam.eye - in.w), distance(cam.eye, in.w)); }` });
    this.clothP = R({ label: 'cloth', targets: [col], depth: true, code: clothVS + /* wgsl */`
@fragment fn fs(in: O) -> @location(0) vec4f {
  let V = normalize(cam.eye - in.w); var n = normalize(in.n); n = select(-n, n, dot(n, V) > 0.0); let nv = max(dot(n, V), 0.03); var s = seedPixel(vec2u(in.p.xy), view.seed);
  let mw = textureSampleLevel(weave, smp, weaveUV(in.m), 0.0); let dye = mix(vec3f(0.009, 0.020, 0.070), vec3f(0.06, 0.08, 0.17), mw.y); var c = vec3f(0.0);
  for (var k = 0u; k < lights.count; k++) { let l = lights.dir[k].xyz; let nl = dot(n, l); let a = abs(nl); let j = rand2(&s) - 0.5; let sd = select(-1.0, 1.0, nl > 0.0);
    let vis = lightVis(k, in.w + n * sd * 0.035, j * 2.5, vec2f(0.05, 0.05 + 0.07 * (1.0 - a))); let E = lights.rad[k].rgb * vis.x * mix(tint(), vec3f(1.0), vis.y);
    if (nl > 0.0) { let h = normalize(l + V); let nh = max(dot(n, h), 0.0); let sh = sqrt(max(1.0 - nh * nh, 0.0)); let fuzz = pow(sh, 2.6) / (4.0 * (nl + nv - nl * nv)) * 0.73; let a2 = 0.09; let q = nh * nh * (a2 - 1.0) + 1.0; let satin = a2 / (3.14159 * q * q) * 0.25 * (0.04 + 0.96 * pow(1.0 - max(dot(h, V), 0.0), 5.0)) / max(nl, nv);
      c += E * nl * (dye / 3.14159 + G.sheen * (vec3f(0.018, 0.034, 0.10) * fuzz + vec3f(0.14, 0.22, 0.45) * min(satin, 1.5))); }
    else { c += E * a * tint() * vec3f(0.55, 0.6, 0.7) / 3.14159 / max(mw.x, 0.3); } }
  c += mw.y * mw.y * vec3f(0.07, 0.10, 0.19) * G.ember * nv; return vec4f(c, 1.0); }` });
    /* ---- composite: Beer's law through all layers, then light scattered by the air ---- */
    this.comp = S('composite', /* wgsl */`
@group(1) @binding(0) var world: texture_2d<f32>; @group(1) @binding(1) var clothC: texture_2d<f32>; @group(1) @binding(2) var tau: texture_2d<f32>; @group(1) @binding(3) var depth: texture_depth_2d;
@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  let px = vec2i(in.pos.xy); let a = textureLoad(world, px, 0).rgb; let b = textureLoad(clothC, px, 0); let t = textureLoad(tau, px, 0).x; var c = a * exp(-G.sigma * t) + b.rgb;
  let z = textureLoad(depth, px, 0); var ro = cam.eye; var rd = cameraRay(view, in.uv, vec2f(0.5)).d; if (cam.mirror > 0.5) { rd.y = -rd.y; }
  let far = select(linearDepth(view, z) / max(dot(cameraRay(view, in.uv, vec2f(0.5)).d, view.fwd), 0.1), 26.0, z >= 1.0); let len = min(far, 26.0);
  var s = seedPixel(vec2u(in.pos.xy), view.seed); const N = 18; let j = rand(&s); var T = 1.0; var L = vec3f(0.0); let cs = dot(rd, G.sun); let ph = 0.05 + 0.20 * pow(max(cs, 0.0), 8.0) + 0.5 * pow(max(cs, 0.0), 80.0); let pick = 1u + min(u32(rand(&s) * f32(lights.count - 1u)), lights.count - 2u);
  for (var i = 0; i < N; i++) { let x0 = f32(i) / f32(N); let x1 = f32(i + 1) / f32(N); let t0 = len * x0 * x0; let t1 = len * x1 * x1; let p = ro + rd * mix(t0, t1, j); if (p.y < 0.0) { continue; }
    let w = 0.5 + 0.8 * gnoise(vec3f(p.x * 0.5 + G.time * 0.05, p.y * 1.6, p.z * 0.5)); let rho = G.haze * (0.16 * exp(-p.y * 0.22) + 1.5 * w * exp(-max(p.y, 0.0) * 5.5) * smoothstep(-3.0, -6.0, p.z)); let st = rho * (t1 - t0) * 0.1; if (st <= 0.0) { continue; }
    let vs = lightVis(0u, p, rand2(&s) - 0.5, vec2f(0.02)); let vk = lightVis(pick, p, vec2f(0.0), vec2f(0.02)); let k = exp(-st);
    L += T * (1.0 - k) * (lights.rad[0].rgb * vs.x * mix(tint(), vec3f(1.0), vs.y) * ph + lights.rad[pick].rgb * f32(lights.count - 1u) * vk.x * mix(tint(), vec3f(1.0), vk.y) * 0.08); T *= k; }
  c = c * T + L; return vec4f(select(vec3f(0.0), c, c == c), 1.0); }`);
    /* ---- stars: pinholes riding on the simulated cloth ---- */
    this.starP = R({ label: 'stars', targets: [{ format: col, blend: 'add' }], code: /* wgsl */`
struct Star { cell: u32, fx: f32, fy: f32, flux: f32, rgb: vec3f, seed: f32 }
@group(1) @binding(0) var<storage, read> stars: array<Star>; @group(1) @binding(1) var world: texture_2d<f32>; @group(1) @binding(2) var tau: texture_2d<f32>; @group(1) @binding(3) var depth: texture_depth_2d; @group(1) @binding(4) var landZ: texture_depth_2d;
struct O { @builtin(position) p: vec4f, @location(0) q: vec2f, @location(1) c: vec3f }
@vertex fn vs(@builtin(vertex_index) i: u32, @builtin(instance_index) id: u32) -> O { let s = stars[id]; let a = s.cell; let nu = ${cloth.o.nu}u; var o: O; o.p = vec4f(0.0, 0.0, -2.0, 1.0); o.q = vec2f(0.0); o.c = vec3f(0.0);
  let w = mix(mix(pos[a].xyz, pos[a + 1u].xyz, s.fx), mix(pos[a + nu].xyz, pos[a + nu + 1u].xyz, s.fx), s.fy); let n = normalize(nrm[a].xyz + 1e-6); if (mirrorClip(w.y)) { return o; }
  let c = cam.vp * vec4f(w, 1.0); if (c.w < 0.1 || any(abs(c.xy) > vec2f(c.w))) { return o; } let ndc = c.xyz / c.w; let uv = ndc.xy * vec2f(0.5, -0.5) + 0.5; let px = vec2i(uv * cam.res);
  if (textureLoad(landZ, px, 0) < ndc.z - 1e-5) { return o; } let V = normalize(cam.eye - w); let nv = abs(dot(n, V));
  let own = textureLoad(weave, vec2i(weaveUV(matCoord(a)) * vec2f(textureDimensions(weave))), 0).x / max(nv, 0.22); let rest = max(textureLoad(tau, px, 0).x - own, 0.0);
  let raw = textureLoad(world, px, 0).rgb; let behind = min(raw, vec3f(1.6)) * f32(raw.x < 8.0); var col = behind * exp(-G.sigma * rest) * G.stars * sqrt(nv);
  let zc = linearDepth(view, textureLoad(depth, px, 0)); if (c.w < zc + 0.06) { col += vec3f(0.62, 0.78, 1.0) * G.ember * sqrt(nv / max(s.flux, 0.08)) * 0.7; }
  let tw = 1.0 + 0.25 * sin(G.time * (2.0 + 5.0 * s.seed) + s.seed * 80.0); let r = (0.66 + 0.44 * min(sqrt(s.flux), 2.6)) * max(1.0, 0.36 / view.tanHalfFov * 0.55) * cam.res.y / 1080.0; let R = max(r, 0.75) * 2.4; o.q = (vec2f(f32(i & 1u), f32(i >> 1u)) * 2.0 - 1.0) * 2.4;
  o.p = vec4f(ndc.xy + o.q / 2.4 * R / cam.res * 2.0, 0.0, 1.0); o.c = col * s.rgb * s.flux * tw * (r * r) / pow(max(r, 0.75), 2.0); return o; }
@fragment fn fs(in: O) -> @location(0) vec4f { return vec4f(in.c * exp(-dot(in.q, in.q)), 1.0); }`, topology: 'triangle-strip' });
    /* ---- the thread ---- */
    this.threadP = R({ label: 'thread', targets: [{ format: col, blend: 'premultiplied' }], depth: { write: false }, topology: 'triangle-strip', code: /* wgsl */`
struct O { @builtin(position) p: vec4f, @location(0) w: vec3f, @location(1) a: f32 }
fn at(t: f32) -> vec3f { let b = pos[G.knot].xyz; let d = distance(G.hand, b); let slack = sqrt(max(G.threadLen * G.threadLen - d * d, 0.0)) * 0.55; var p = mix(G.hand, b, t); p.y -= (slack * 4.0 + 0.25 * (1.0 - G.pull)) * t * (1.0 - t); let g = max(terrainHeight(p.xz), 0.0) + 0.006; p.y = -smin(-p.y, -g, 0.10); return p; }
@vertex fn vs(@builtin(vertex_index) i: u32) -> O { let t = f32(i >> 1u) / 159.0; let u = t * t; let p = at(u); let c = cam.vp * vec4f(p, 1.0); let e = cam.vp * vec4f(at(u + 0.004), 1.0); let d = normalize((e.xy / e.w - c.xy / c.w) * vec2f(cam.res.x / cam.res.y, 1.0) + 1e-7); let px = 0.0016 / (c.w * cam.px); let w = max(px, 0.62);
  var o: O; o.w = p; o.a = min(px / w, 1.0); o.p = c + vec4f(vec2f(-d.y, d.x) * (f32(i & 1u) * 2.0 - 1.0) * w / cam.res * 2.0 * c.w, 0.0, 0.0); return o; }
@fragment fn fs(in: O) -> @location(0) vec4f { if (mirrorClip(in.w.y)) { discard; } let e = irradiance(in.w, normalize(vec3f(0.0, 0.6, 0.5)), in.p.xy) + irradiance(in.w, normalize(vec3f(0.0, 0.5, -0.7)), in.p.xy); let a = in.a * G.thread; return vec4f((e * 0.5 + vec3f(0.045, 0.05, 0.06)) * a, a); }` });
    this._bake(common, rng, W, L); this._targets(); this.open = 0;
  }
  _targets() {
    const { gpu, width: w, height: h, q } = this, make = (w, h) => ({ w, h, world: gpu.texture({ size: [w, h] }), cloth: gpu.texture({ size: [w, h] }), tau: gpu.texture({ size: [w, h], format: 'r16float' }), landZ: gpu.texture({ size: [w, h], format: 'depth32float' }), z: gpu.texture({ size: [w, h], format: 'depth32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST }) });
    this.main = make(w, h); const m = q.mirror || 0.5; this.refl = make(Math.round(w * m), Math.round(h * m)); this.refl.out = gpu.texture({ size: [this.refl.w, this.refl.h] });
  }
  /** Weave map (x = optical depth, y = Milky Way brightness) and the star list in cloth coordinates. */
  _bake(common, rng, W, L) {
    const gpu = this.gpu, { nu, nv } = this.cloth.o; this.weave = gpu.texture({ size: [2048, 1200], format: 'rgba16float' });
    const band = (x, s) => { const c = (x - (s - 8.6) * 0.95 - 0.8 * Math.sin(s * 0.5)) / 1.38; return Math.exp(-c * c / 3.2); };
    gpu.kernel({ label: 'weave', code: /* wgsl */`#include <noise>
@group(0) @binding(0) var dst: texture_storage_2d<rgba16float, write>; @compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) g: vec3u) { let d = vec2f(textureDimensions(dst)); if (any(vec2f(g.xy) >= d)) { return; } let u = (vec2f(g.xy) + 0.5) / d; let m = vec2f((u.x * 2.0 - 1.0) * ${W.toFixed(4)}, u.y * ${L.toFixed(4)});
  let wq = vec2f(fbm(vec3f(m * 0.35, 1.0), 4), fbm(vec3f(m * 0.35, 9.0), 4)); let c = (m.x - (m.y - 8.6) * 0.95 - 0.8 * sin(m.y * 0.5)) / 1.38 + wq.x * 0.9; let b = exp(-c * c / 3.2); let cloud = 0.5 + 0.7 * fbm(vec3f(m * 0.8 + wq * 1.2, 5.0), 6);
  let dust = smoothstep(0.05, 0.55, ridged(vec3f(m * 0.42 + wq * 0.9, 3.0), 5) * exp(-(c - 0.15) * (c - 0.15) / 0.9)); let mw = clamp(b * cloud * (1.0 - 0.85 * dust), 0.0, 1.5);
  let tau = 1.0 - 0.46 * mw + 0.10 * dust * b + 0.05 * fbm(vec3f(m * 1.4, 7.0), 4); textureStore(dst, g.xy, vec4f(tau, mw, dust, 1.0)); }` }).over({ dst: this.weave }, 2048, 1200);
    const n = (this.starCount = this.q.stars), d = new ArrayBuffer(n * 32), F = new Float32Array(d), U = new Uint32Array(d); let k = 0;
    while (k < n) { const x = rng.range(-W, W), s = rng.range(0, L), b = band(x, s); if (rng() > 0.24 + 0.76 * b) continue; const u = Math.abs(x) / W * (nu - 1), v = s / L * (nv - 1), i = Math.min(nu - 2, Math.floor(u)), j = Math.min(nv - 2, Math.floor(v)), T = rng();
      let fl = 0.05 * (1 - rng()) ** (-1 / 1.15); fl = Math.min(fl, 7); const o = k * 8; U[o] = (x > 0 ? nu * nv : 0) + j * nu + i; F[o + 1] = u - i; F[o + 2] = v - j; F[o + 3] = fl; F.set(T < 0.12 ? [1.15, 0.92, 0.72] : T < 0.5 ? [1, 0.98, 0.95] : [0.82, 0.92, 1.18], o + 4); F[o + 7] = rng(); k++; }
    this.stars = gpu.buffer(F);
  }
  _view(t, out, mirror, binds) {
    const { gpu, cloth } = this, s = cloth.solver, v = this.view.values, flip = new Float32Array([1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); const e = v.eye;
    this.C.set({ vp: mirror ? M.mul(v.viewProj, flip) : v.viewProj, eye: mirror ? [e[0], -e[1], e[2]] : e, mirror: mirror ? 1 : 0, res: [t.w, t.h], px: 2 * v.tanHalfFov / t.h });
    this.sky.full(binds, t.world, { clear: [0, 0, 0, 1] });
    let p = gpu.pass(t.world, { load: true, depth: t.landZ }); this.landP.drawIndexed(p, binds, this.land.buffer, this.land.count); this.figure.draw(p, binds, 6); if (!mirror) this.water.draw(p, { ...binds, refl: this.refl.out }, 6); p.end();
    gpu.enc.copyTextureToTexture({ texture: t.landZ.handle }, { texture: t.z.handle }, [t.w, t.h]);
    p = gpu.pass(t.tau, { depth: t.landZ, depthReadOnly: true }); this.layers.drawIndexed(p, binds, s.index, s.indexCount); p.end();
    p = gpu.pass(t.cloth, { depth: t.z, depthLoad: true }); this.clothP.drawIndexed(p, binds, s.index, s.indexCount); p.end();
    this.comp.full({ ...binds, world: t.world, clothC: t.cloth, tau: t.tau, depth: t.z }, out);
    p = gpu.pass(out, { load: true }); this.starP.draw(p, { ...binds, stars: this.stars, world: t.world, tau: t.tau, depth: t.z, landZ: t.landZ }, 4, this.starCount); p.end();
    p = gpu.pass(out, { load: true, depth: t.z, depthReadOnly: true }); this.threadP.draw(p, binds, 320); p.end();
  }
  /** @param scene values for the Scene uniform (see constructor); `open` = how much of the unseen sky behind the viewer is uncovered */
  render(target, sub, subs, scene) {
    const { gpu, cloth } = this, s = cloth.solver; this.open = scene.open; this.G.set({ sun: this.sunDir, ...scene });
    this.light.render(sub, subs, (p, isCloth, lc) => { if (isCloth) this.shCloth.drawIndexed(p, { lc, pos: cloth.vertices }, s.index, s.indexCount); else this.shLand.drawIndexed(p, { lc, terrainH: this.terrain.height }, this.landLow.buffer, this.landLow.count); });
    const binds = { view: this.view, cam: this.C, G: this.G, smp: gpu.samplers.linear, ...this.light.binds, terrainH: this.terrain.height, surf: this.terrain.surface, weave: this.weave, pos: cloth.vertices, nrm: s.normal, uvs: s.uv };
    this._view(this.refl, this.refl.out, true, binds); this._view(this.main, target, false, binds);
  }
  dispose() { for (const t of [this.main, this.refl]) for (const k of ['world', 'cloth', 'tau', 'landZ', 'z', 'out']) t[k]?.destroy(); this.weave.destroy(); for (const b of [this.stars, this.land.buffer, this.landLow.buffer]) b.destroy(); this.light.dispose(); this.C.destroy(); this.G.destroy(); }
}
