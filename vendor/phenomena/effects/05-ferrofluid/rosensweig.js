/**
 * Rosensweig-instability solver: a magnetic liquid layer on an arbitrary heightfield substrate.
 * The free surface is X(p) = (p.x, substrate(p), p.y) + h(p) D(p). Units are CGS (cm, g, s, dyn).
 *
 * The host supplies the scene as WGSL (it may read its own uniform block, bound as `scene`):
 *   fn substrate(p: vec2f) -> f32                      height of the solid
 *   fn wettable(p: vec2f) -> f32                       1 where liquid may exist
 *   fn appliedField(X: vec3f, p: vec2f) -> f32         applied normal field, relative to the reference strength
 *   fn growthDir(p: vec2f) -> vec3f                    unit direction the layer thickens along (field lines)
 *
 * Every step: magnetic traction by multilevel summation of surface charges, exact curvature, damped inertial
 * lubrication flux, FFT-preconditioned semi-implicit update, exact volume restoration. See README.md.
 */
import { FFT2D } from './fft2d.js';

const LEVELS = 8, RADIUS = 5;
const lerpS = (t) => { t = Math.min(1, Math.max(0, (t - 0.35) / 0.65)); return 1 - t * t * (3 - 2 * t); };
function taps() {
  const out = [];
  for (let l = 0; l < LEVELS; l++) for (let y = -RADIUS; y <= RADIUS; y++) for (let x = -RADIUS; x <= RADIUS; x++) {
    const r = Math.hypot(x, y); if (!r) continue; const w = lerpS(r / RADIUS) - (l ? lerpS((2 * r) / RADIUS) : 0); if (w > 1e-4) out.push(x, y, w, l);
  }
  return new Float32Array(out);
}

export class Rosensweig {
  /** scene: { wgsl, uniforms }, size: domain edge in cm, N: grid (power of two, <= 1024). */
  constructor(gpu, { N = 1024, size = 12.8, scene, liquid = {}, initial = '0.35 - substrate(p)', seed = 1 }) {
    this.gpu = gpu; this.N = N; this.size = size; this.scene = scene; const dx = size / N;
    this.liquid = { rho: 1.2, sigma: 27, nu: 0.06, damping: 9, field: 0, chi: 0.6, gather: 1, ...liquid };
    const tex = (format, mips = 1) => gpu.texture({ size: [N, N], format, mips });
    const fp = gpu.device.features.has('float32-filterable') ? 'rgba32float' : 'rgba16float';
    this.h = { read: tex('r32float'), write: tex('r32float') }; this.q = { read: tex('rg32float'), write: tex('rg32float') };
    this.base = tex('rgba32float'); this.dir = tex('rgba32float'); this.X = tex(fp, LEVELS); this.p = tex('rgba32float'); this.mass = gpu.buffer(16); this.rowSum = gpu.buffer(N * 8); this.fs = gpu.buffer(N * N * 8);
    const T = taps(); this.taps = gpu.buffer(T);
    this.u = gpu.uniforms('Ferro', { dt: 'f32', rho: 'f32', sigma: 'f32', nu: 'f32', damping: 'f32', m0: 'f32', chi: 'f32', gather: 'f32', field: 'f32', seed: 'f32' }, { seed });
    this.fft = new FFT2D(gpu, N);
    const head = /* wgsl */`
#include <noise>
${this.u.wgsl}
${scene.uniforms.wgsl}
const N = ${N}; const DX = ${dx}; const G = 981.0; const FILM = 0.003; const HREF = 1.6;
@group(0) @binding(0) var<uniform> u: Ferro;
@group(0) @binding(1) var<uniform> scene: ${scene.uniforms.name};
@group(0) @binding(2) var hT: texture_2d<f32>;
@group(0) @binding(3) var baseT: texture_2d<f32>;
@group(0) @binding(4) var dirT: texture_2d<f32>;
@group(0) @binding(5) var xT: texture_2d<f32>;
@group(0) @binding(6) var smp: sampler;
@group(0) @binding(7) var pT: texture_2d<f32>;
@group(0) @binding(8) var qT: texture_2d<f32>;
@group(0) @binding(9) var<storage, read_write> mass: array<f32>; // current, target, wet area
@group(0) @binding(10) var<storage, read_write> spec: array<vec2f>;
@group(0) @binding(11) var<storage, read> taps: array<vec4f>;
@group(0) @binding(12) var outR: texture_storage_2d<r32float, write>;
@group(0) @binding(13) var outRG: texture_storage_2d<rg32float, write>;
@group(0) @binding(16) var<storage, read_write> rowSum: array<vec2f>;
@group(0) @binding(14) var out4: texture_storage_2d<rgba32float, write>;
${scene.wgsl}
fn at(i: vec2i) -> vec2f { return (vec2f(i) + 0.5 - 0.5 * f32(N)) * DX; }
fn cl(i: vec2i) -> vec2i { return clamp(i, vec2i(0), vec2i(N - 1)); }
fn hAt(i: vec2i) -> f32 { return textureLoad(hT, cl(i), 0).r; }
fn bAt(i: vec2i) -> vec4f { return textureLoad(baseT, cl(i), 0); }
fn xAt(i: vec2i) -> vec3f { let j = cl(i); let p = at(j); return vec3f(p.x, bAt(j).x, p.y) + hAt(j) * textureLoad(dirT, j, 0).xyz; }
fn px(i: vec2i) -> f32 { return textureLoad(pT, cl(i), 0).r; }
fn wrap(i: vec2i) -> i32 { let j = (i + N) % N; return j.y * N + j.x; }
// reference magnetisation: field = 1 is the linear onset, 2 pi M^2 = 2 sqrt(rho g sigma)
fn mag2() -> f32 { return u.field * sqrt(u.rho * G * u.sigma) / 3.14159265; }
`;
    const K = (entry, code) => gpu.kernel({ label: 'ferro:' + entry, entry, code: head + code });
    this.k = {
      init: K('initBase', /* wgsl */`@compute @workgroup_size(8,8) fn initBase(@builtin(global_invocation_id) g: vec3u) { let i = vec2i(g.xy); let p = at(i); let e = 0.5 * DX;
        textureStore(out4, i, vec4f(substrate(p), (substrate(p + vec2f(e, 0.0)) - substrate(p - vec2f(e, 0.0))) / DX, (substrate(p + vec2f(0.0, e)) - substrate(p - vec2f(0.0, e))) / DX, wettable(p))); }`),
      pour: K('pour', /* wgsl */`@compute @workgroup_size(8,8) fn pour(@builtin(global_invocation_id) g: vec3u) { let i = vec2i(g.xy); let p = at(i); let level = ${initial};
        let s = 0.02; let h = s * log(1.0 + exp(clamp(level / s, -40.0, 40.0))); let n = gnoise(vec3f(p * 2.1, u.seed)) + 0.6 * gnoise(vec3f(p * 5.3, u.seed + 9.0));
        textureStore(outR, i, vec4f((max(h * (1.0 + 0.004 * n), FILM)) * wettable(p))); }`),
      dir: K('dirs', /* wgsl */`@compute @workgroup_size(8,8) fn dirs(@builtin(global_invocation_id) g: vec3u) { let i = vec2i(g.xy); textureStore(out4, i, vec4f(growthDir(at(i)), 0.0)); }`),
      pressure: K('pressure', /* wgsl */`
fn smax2(a: f32) -> f32 { return a / sqrt(1.0 + a * a); }
@compute @workgroup_size(8,8) fn pressure(@builtin(global_invocation_id) g: vec3u) {
  let i = vec2i(g.xy); let b = bAt(i); if (b.w < 0.5) { textureStore(out4, i, vec4f(0.0)); return; }
  let X = xAt(i); let l = xAt(i - vec2i(1, 0)); let r = xAt(i + vec2i(1, 0)); let d = xAt(i - vec2i(0, 1)); let t = xAt(i + vec2i(0, 1));
  let xu = (r - l) * 0.5; let xv = (t - d) * 0.5; let xuu = r - 2.0 * X + l; let xvv = t - 2.0 * X + d;
  let xuv = 0.25 * (xAt(i + vec2i(1, 1)) - xAt(i + vec2i(-1, 1)) - xAt(i + vec2i(1, -1)) + xAt(i - vec2i(1, 1)));
  let n = normalize(cross(xv, xu)); let E = dot(xu, xu); let F = dot(xu, xv); let H = dot(xv, xv);
  let kappa = -(E * dot(xvv, n) - 2.0 * F * dot(xuv, n) + H * dot(xuu, n)) / max(E * H - F * F, 1e-14);
  let D = textureLoad(dirT, i, 0).xyz; let h = hAt(i); let p2 = at(i);
  var hz = 0.0; let uv = (vec2f(i) + 0.5) / f32(N); let count = arrayLength(&taps);
  for (var k = 0u; k < count; k++) { let c = taps[k]; let s = exp2(c.w); let q = textureSampleLevel(xT, smp, uv + c.xy * s / f32(N), c.w);
    let v = X - q.xyz; let e = 0.6 * s * DX; let r2 = dot(v, v) + e * e; hz += q.w * c.z * s * s * dot(v, D) / (r2 * sqrt(r2)); }
  hz *= DX * DX; let f = appliedField(X, p2); let M0 = sqrt(mag2()) * f; let wet = 1.0 - exp(-h / 0.12);
  let M = M0 * (1.0 + u.chi * max(smax2(hz / (6.2832 * max(M0, 1e-3))), 0.0)) * wet;
  let pd = 20.0 * pow(FILM / max(h, FILM), 3.0);
  let p = u.rho * G * X.y + u.sigma * kappa - M * hz - u.gather * 3.14159 * M0 * M0 - pd;
  textureStore(out4, i, vec4f(select(0.0, clamp(p, -2e4, 2e4), abs(p) < 1e9), M, kappa, hz)); }`),
      charge: K('charge', /* wgsl */`@group(0) @binding(15) var outX: texture_storage_2d<${fp}, write>;
@compute @workgroup_size(8,8) fn charge(@builtin(global_invocation_id) g: vec3u) { let i = vec2i(g.xy); let X = xAt(i);
  let xu = (xAt(i + vec2i(1, 0)) - xAt(i - vec2i(1, 0))) * 0.5 / DX; let xv = (xAt(i + vec2i(0, 1)) - xAt(i - vec2i(0, 1))) * 0.5 / DX;
  textureStore(outX, i, vec4f(X, max(dot(cross(xv, xu), textureLoad(dirT, i, 0).xyz), 0.0) * textureLoad(pT, i, 0).g)); }`),
      flux: K('flux', /* wgsl */`
fn face(i: vec2i, j: vec2i, dpn: f32, dpt: f32, ax: f32, q0: f32) -> f32 {
  let a = bAt(i); let b = bAt(j); if (a.w * b.w < 0.5) { return 0.0; }
  let s = 0.5 * (a.yz + b.yz); let J = sqrt(1.0 + dot(s, s)); let sn = select(s.y, s.x, ax < 0.5); let st = select(s.x, s.y, ax < 0.5);
  let gp = J * ((1.0 - sn * sn / (J * J)) * dpn - sn * st / (J * J) * dpt);
  let h = select(hAt(j), hAt(i), gp < 0.0); let hc = clamp(h, 0.0, HREF);
  return (q0 - u.dt * hc / u.rho * gp) / (1.0 + u.dt * (u.damping + 3.0 * u.nu / max(hc * hc, 1e-7))); }
@compute @workgroup_size(8,8) fn flux(@builtin(global_invocation_id) g: vec3u) { let i = vec2i(g.xy); let q0 = textureLoad(qT, i, 0).xy; let e = vec2i(1, 0); let f = vec2i(0, 1); let c = px(i);
  let qx = face(i, i + e, (px(i + e) - c) / DX, (px(i + f) + px(i + e + f) - px(i - f) - px(i + e - f)) * 0.25 / DX, 0.0, q0.x);
  let qy = face(i, i + f, (px(i + f) - c) / DX, (px(i + e) + px(i + e + f) - px(i - e) - px(i - e + f)) * 0.25 / DX, 1.0, q0.y);
  textureStore(outRG, i, vec4f(qx, qy, 0.0, 0.0)); }`),
      load: K('load', /* wgsl */`@compute @workgroup_size(8,8) fn load(@builtin(global_invocation_id) g: vec3u) { let i = vec2i(g.xy); let b = bAt(i); let q = textureLoad(qT, i, 0).xy; let l = textureLoad(qT, cl(i - vec2i(1, 0)), 0).x; let d = textureLoad(qT, cl(i - vec2i(0, 1)), 0).y;
        spec[i.y * N + i.x] = vec2f(-u.dt * (q.x - l + q.y - d) / DX / sqrt(1.0 + dot(b.yz, b.yz)), 0.0); }`),
      solve: K('solve', /* wgsl */`@compute @workgroup_size(8,8) fn solve(@builtin(global_invocation_id) g: vec3u) { let s = sin(3.14159265 * vec2f(g.xy) / f32(N)); let k2 = 4.0 * dot(s, s) / (DX * DX);
        spec[g.y * u32(N) + g.x] *= 1.0 / (1.0 + u.dt * u.m0 * (u.rho * G * k2 + u.sigma * k2 * k2)) / f32(N * N); }`),
      correct: K('correct', /* wgsl */`
fn dl(i: vec2i) -> f32 { return spec[wrap(i)].x; }
fn pc(i: vec2i) -> f32 { let c = dl(i); let lap = (dl(i + vec2i(1, 0)) + dl(i - vec2i(1, 0)) + dl(i + vec2i(0, 1)) + dl(i - vec2i(0, 1)) - 4.0 * c) / (DX * DX); return u.rho * G * c - u.sigma * lap; }
@compute @workgroup_size(8,8) fn correct(@builtin(global_invocation_id) g: vec3u) { let i = vec2i(g.xy); var q = textureLoad(qT, i, 0).xy; let c = pc(i); let m = bAt(i).w; let k = u.m0 / DX;
  q -= k * vec2f(pc(i + vec2i(1, 0)) - c, pc(i + vec2i(0, 1)) - c); q *= vec2f(m * bAt(i + vec2i(1, 0)).w, m * bAt(i + vec2i(0, 1)).w); textureStore(outRG, i, vec4f(q, 0.0, 0.0)); }`),
      apply: K('advance', /* wgsl */`@compute @workgroup_size(8,8) fn advance(@builtin(global_invocation_id) g: vec3u) { let i = vec2i(g.xy); let b = bAt(i); let h = hAt(i); let wet = max(h - 2.0 * FILM, 0.0);
        let corr = clamp((mass[1] - mass[0]) / max(mass[2], 1e-3), -1e-3, 1e-3) * wet / (wet + 0.1); textureStore(outR, i, vec4f(max(h + spec[wrap(i)].x + corr, 0.5 * FILM) * b.w)); }`),
      rows: K('sumRows', /* wgsl */`@compute @workgroup_size(64) fn sumRows(@builtin(global_invocation_id) g: vec3u) { var s = vec2f(0.0); let y = i32(g.x); if (y >= N) { return; }
        for (var x = 0; x < N; x++) { let i = vec2i(x, y); let h = hAt(i); let b = bAt(i); let J = sqrt(1.0 + dot(b.yz, b.yz)); let w = max(h - 2.0 * FILM, 0.0); s += J * vec2f(h, w / (w + 0.1)); } rowSum[y] = s; }`),
      total: K('sumAll', /* wgsl */`@compute @workgroup_size(1) fn sumAll() { var s = vec2f(0.0); for (var y = 0; y < N; y++) { s += rowSum[y]; } s *= DX * DX; if (mass[1] == 0.0) { mass[1] = s.x; } mass[0] = s.x; mass[2] = s.y; }`),
    };
    this.set(); this.k.init.over({ scene: scene.uniforms, out4: this.base }, N, N); this.k.pour.over({ u: this.u, scene: scene.uniforms, outR: this.h.read }, N, N); gpu.copyTex(this.h.read, this.h.write); this.measure();
  }
  set(v = {}) { Object.assign(this.liquid, v); this.u.set({ ...this.liquid, ...v }); }
  /** Advance by dt seconds (1/480 is a good value). Update the scene uniforms before calling. `field` is in units of the linear threshold. */
  step(dt, v = {}) {
    const { gpu, N, k, u } = this, L = Object.assign(this.liquid, v), smp = gpu.samplers.linear, scene = this.scene.uniforms;
    u.set({ ...L, dt, m0: 1.3 * dt * 1.6 / L.rho / (1 + dt * L.damping) });
    const swap = (o) => { const t = o.read; o.read = o.write; o.write = t; }, geo = { u, scene, hT: this.h.read, baseT: this.base, dirT: this.dir };
    k.dir.over({ scene, out4: this.dir }, N, N);
    k.charge.over({ ...geo, pT: this.p, outX: this.X.view({ mip: 0 }) }, N, N); gpu.mips(this.X);
    k.pressure.over({ ...geo, xT: this.X, smp, taps: this.taps, out4: this.p }, N, N);
    k.flux.over({ u, hT: this.h.read, baseT: this.base, pT: this.p, qT: this.q.read, outRG: this.q.write }, N, N); swap(this.q);
    k.load.over({ u, baseT: this.base, qT: this.q.read, spec: this.fs }, N, N); this.fft.forward(this.fs); k.solve.over({ u, spec: this.fs }, N, N); this.fft.inverse(this.fs);
    k.correct.over({ u, baseT: this.base, qT: this.q.read, spec: this.fs, outRG: this.q.write }, N, N); swap(this.q);
    k.apply.over({ u, hT: this.h.read, baseT: this.base, spec: this.fs, mass: this.mass, outR: this.h.write }, N, N); swap(this.h); this.measure();
  }
  /** Liquid volume (cm^3) into mass[0]; the first call fixes the conserved target. */
  measure() { this.k.rows.over({ hT: this.h.read, baseT: this.base, rowSum: this.rowSum }, this.N); this.k.total.run({ rowSum: this.rowSum, mass: this.mass }); }
  /** Thickness now and one step ago (for interpolation). */
  get height() { return this.h.read; }
  get previous() { return this.h.write; }
  destroy() { for (const t of [this.h.read, this.h.write, this.q.read, this.q.write, this.base, this.dir, this.X, this.p, this.mass, this.rowSum, this.fs, this.taps, this.u, this.fft]) t.destroy(); }
}
