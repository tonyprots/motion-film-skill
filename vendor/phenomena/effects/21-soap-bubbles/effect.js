import { orbit, ease, drift, sstep, lerp, V } from '../../core/math.js';
import { FixedStep } from '../../core/runner.js';
import { FilmFlow, chartWGSL, fieldWGSL } from './filmflow.js';
import { plateauCluster, foamUniforms, foamWGSL, FOAM_FIELDS, MAX_BUBBLES } from './foam.js';
import { bakeFilmLUT, filmLutWGSL } from './iridescence.js';
import { bakeRoom, roomWGSL } from './room.js';
import { Rupture, ruptureWGSL, RUPTURE_FIELDS } from './rupture.js';

const FIELDS = { ...FOAM_FIELDS, film: `vec4f[${MAX_BUBBLES}]`, ...RUPTURE_FIELDS, filmM: 'u32', filmN: 'u32', lag: 'f32', ghost: 'u32', border: 'f32', light: 'f32', spp: 'u32', filmSpp: 'u32', dofSpp: 'u32', hits: 'u32', wave: 'f32', time: 'f32', backdrop: 'f32' };
const shader = (U) => /* wgsl */`
#include <view>
#include <noise>
${U.wgsl}
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<uniform> p: Scene;
@group(0) @binding(2) var<storage, read> hBuf: array<f32>;
@group(0) @binding(3) var<storage, read> vel: array<vec2f>;
@group(0) @binding(4) var<storage, read> arrival: array<f32>;
@group(0) @binding(5) var lut: texture_2d<f32>;
@group(0) @binding(6) var room: texture_2d<f32>;
@group(0) @binding(7) var linS: sampler;
@group(0) @binding(8) var envS: sampler;
${chartWGSL} ${fieldWGSL('hS', 'hBuf', 'p.filmM')} ${fieldWGSL('vS', 'vel', 'p.filmN', 'vec2f')} ${filmLutWGSL} ${roomWGSL} ${foamWGSL} ${ruptureWGSL}
var<private> coA: Coefs; var<private> coB: Coefs;

fn roomAt(d: vec3f, lod: f32) -> vec3f { return textureSampleLevel(room, envS, roomUV(d), lod).rgb * p.light; }
// Out-of-focus films are sampled sparsely across the lens: read the room at the mip whose texels span the gap between neighbouring samples (filtered sampling), so soft bubbles stay smooth instead of grainy.
var<private> lensGap: f32 = 0.0; // spacing of lens samples as a fraction of the lens radius
fn cocAt(z: f32) -> f32 { return view.aperture * abs(z - view.focus) / view.focus; } // radius of the circle of confusion, metres, at depth z
fn defocusLod(x: vec3f, r: f32, cosi: f32) -> f32 { let spread = 2.0 * cocAt(dot(x - view.eye, view.fwd)) * lensGap / (r * max(cosi, 0.2)); return clamp(log2(max(spread * 652.0, 1.0)), 0.0, 6.0); }
// What the camera sees behind the bubbles: the unlit end of the room, far out of focus. A doorway, a dim blue window, a table edge, a few practicals.
fn blurBox(q: vec2f, h: vec2f, e: f32) -> f32 { let s = smoothstep(h + e, h - e, abs(q)); return s.x * s.y; }
fn backdrop(d: vec3f) -> vec3f {
  let q = d.xy / max(-d.z, 0.05); var c = vec3f(0.0060, 0.0066, 0.0072) * (1.0 + 0.6 * q.y);
  c += vec3f(0.034, 0.022, 0.013) * blurBox(q - vec2f(0.46, 0.0), vec2f(0.06, 0.17), 0.10) * (1.0 + 1.5 * q.y) + vec3f(0.012, 0.008, 0.005) * exp(-dot(q - vec2f(0.44, 0.0), q - vec2f(0.44, 0.0)) * 9.0);
  c += vec3f(0.012, 0.021, 0.030) * blurBox(q - vec2f(-0.62, 0.16), vec2f(0.16, 0.17), 0.08);
  c *= mix(1.0, 0.35, smoothstep(-0.15, -0.23, q.y)); c += vec3f(0.014, 0.009, 0.006) * exp(-pow((q.y + 0.18) * 22.0, 2.0)) * (0.4 + smoothstep(-0.6, 0.5, q.x));
  for (var i = 0; i < 6; i++) { let h = hash33(vec3i(i, 4, 23)); let o = vec2f((h.x - 0.5) * 1.7, -0.13 + 0.20 * h.y); let r = 0.012 + 0.010 * h.z; let l = length(q - o); c += vec3f(1.0, 0.56, 0.24) * (0.03 + 0.07 * h.y * h.z) * smoothstep(r, r * 0.8, l) * (0.75 + 0.25 * smoothstep(0.5 * r, r, l)); }
  return c * p.backdrop; }

fn owner(a: u32, b: u32) -> u32 { return min(a, b); } // OUT is the largest index, so this is always a bubble
fn thickness(i: u32, x: vec3f, fine: bool) -> f32 { let e = normalize(x - p.bub[i].xyz); let a = p.quad2[i].w; let ca = cos(a); let sa = sin(a); let c = chartOf(vec3f(ca * e.x + sa * e.z, e.y, ca * e.z - sa * e.x));
  let b = chartHome(c.c, c.p - vSLin(c.c, c.p) * p.lag); var h = 0.0; if (fine) { h = hS(b.c, b.p); } else { h = hSLin(b.c, b.p); } return h * p.film[i].x + p.film[i].y; }
fn filmNormal(x: vec3f, a: u32, b: u32) -> vec3f { var n = normalize(foamGrad(a, x) - foamGrad(b, x)); let i = owner(a, b); // small capillary waves on top of the l = 2 wobble
  let e = (x - p.bub[i].xyz) / p.bub[i].w; let w = p.wave * p.film[i].z; let t = p.time; return normalize(n + w * vec3f(sin(e.y * 4.1 + t * 5.3 + p.film[i].w), sin(e.z * 3.7 - t * 6.1 + p.film[i].w), sin(e.x * 4.4 + t * 4.7)) + 0.5 * w * vec3f(sin(e.z * 8.3 - t * 9.0), sin(e.x * 7.7 + t * 8.1), sin(e.y * 9.1 - t * 10.3))); }
// Has the popping film already retracted here? returns (direction to the hole, distance to the rim in metres); negative = gone
fn rimAt(x: vec3f, a: u32, b: u32) -> vec4f { if (p.clock <= 0.0 || a + b != p.ghost + OUT) { return vec4f(0.0, 0.0, 0.0, 1e3); } let r = ruptureAt(normalize(x - p.rCentre.xyz)); return vec4f(r.xyz, (r.w - p.clock) * 10.95); }

// Reflected light: follow the ray through any further films (each dims it and adds its own reflection), then into the room.
fn reflected(o: vec3f, d: vec3f, cell0: u32, lod: f32) -> vec3f {
  foamCoefs(&coB, o, d); var cur = cell0; var t = 1e-5; var T = vec3f(1.0); var c = vec3f(0.0);
  for (var k = 0; k < 6; k++) { let n = foamNext(&coB, cur, t); if (n.t > 1e8) { break; } let x = o + d * n.t; t = n.t;
    if (rimAt(x, cur, n.cell).w > 0.0) { let nn = filmNormal(x, cur, n.cell); let R = filmR(lut, linS, thickness(owner(cur, n.cell), x, false), abs(dot(d, nn))); c += T * R * roomAt(reflect(d, nn), lod); T *= 1.0 - R; }
    cur = n.cell; }
  return c + T * roomAt(d, lod); }
struct Bent { d: vec3f, c: vec3f, T: f32 }
// A lens of water (Plateau border or retracting rim) whose faces slope by 'slope' towards e: two refractions and two Fresnel reflections.
fn waterLens(d: vec3f, nf: vec3f, e: vec3f, slope: f32) -> Bent { let n1 = normalize(nf - e * slope); let n2 = normalize(-nf - e * slope); let i = refract(d, n1, 1.0 / 1.333); var o = refract(i, -n2, 1.333); if (dot(o, o) < 0.5) { o = reflect(i, -n2); }
  let F = 0.02 + 0.98 * pow(1.0 - clamp(-dot(d, n1), 0.0, 1.0), 5.0); return Bent(normalize(o), F * roomAt(reflect(d, n1), 4.5) + 0.03 * roomAt(reflect(d, -n2), 4.5), 1.0 - F); }

fn trace(o0: vec3f, d0: vec3f) -> vec3f {
  var o = o0; var d = d0; foamCoefs(&coA, o, d); var cur = foamCell(o); var t = 1e-5; var T = vec3f(1.0); var c = vec3f(0.0); var lens = vec3f(1e3);
  for (var k = 0u; k < p.hits; k++) {
    let n = foamNext(&coA, cur, t); if (n.t > 1e8) { break; } let x = o + d * n.t; t = n.t; let rim = rimAt(x, cur, n.cell);
    if (rim.w > 0.0 && distance(x, lens) > 3.0 * p.border) { // one lens per border: the ray is already inside its liquid
      var nn = filmNormal(x, cur, n.cell); nn = select(-nn, nn, dot(nn, d) < 0.0); let bd = foamBorder(x, nn, cur, n.cell);
      var slope = 0.0; var e = bd.xyz; if (bd.w < p.border) { slope = 1.6 * (1.0 - bd.w / p.border); }
      if (rim.w < p.rim) { let u = rim.w / p.rim * 2.0 - 1.0; slope = u / sqrt(max(1.0 - u * u, 0.05)); e = rim.xyz; }
      if (rim.w < p.rim) { let b = 0.5 + 0.6 * gnoise(x * 1500.0); c += T * vec3f(0.95, 0.98, 1.05) * p.drops * 0.42 * b * b * (1.0 - pow(abs(rim.w / p.rim * 2.0 - 1.0), 2.0)); } // liquid beads along the corrugated rim, too small to refract individually
      if (slope != 0.0) { let b = waterLens(d, nn, e, slope); c += T * b.c; T *= b.T; o = x; lens = x; d = b.d; t = 1e-5; foamCoefs(&coA, o, d); }
      else { let i = owner(cur, n.cell); let ci = -dot(d, nn); let R = filmR(lut, linS, thickness(i, x, true), ci); c += T * R * reflected(x, reflect(d, nn), cur, defocusLod(x, p.bub[i].w, ci)); T *= 1.0 - R; }
    }
    cur = n.cell; }
  return c + T * backdrop(d); }

@fragment fn fs(in: FsIn) -> @location(0) vec4f { let px = vec2u(in.pos.xy); let r0 = hash33(vec3i(vec2i(px), 71)).xy; var c = vec3f(0.0);
  // samples go where the film is, and most of them where a visibly defocused bubble covers the pixel
  let mid = cameraRay(view, in.uv, vec2f(0.5)); let pix = view.resolution.y / (2.0 * view.tanHalfFov); var n = p.spp;
  for (var i = 0u; i < p.count; i++) { let v = p.bub[i].xyz - mid.o; let z = dot(v, view.fwd); let coc = cocAt(z); if (z <= 0.0 || length(cross(v, mid.d)) > p.bub[i].w * 1.05 + coc) { continue; }
    let soft = cocAt(view.focus + max(abs(z - view.focus) - p.bub[i].w, 0.0)) * pix / z > 3.0; n = max(n, select(p.filmSpp, p.dofSpp, soft)); }
  lensGap = 1.8 / sqrt(f32(n * view.subCount));
  for (var i = 0u; i < n; i++) { let k = f32(view.sub * n + i + view.frame * 7u); let ray = cameraRay(view, in.uv, fract(r0 + k * vec2f(0.7548777, 0.5698403))); c += min(trace(ray.o, ray.d), vec3f(60.0)); }
  return vec4f(c / f32(n), 1.0); }`;

/* ---- scenes: bubbles in metres, camera on the +Z (window) side ---- */
const TAU = Math.PI * 2;
// Quadrupole ringing: two traceless modes at the capillary frequency of the bubble
const wobble = (t, r, amp, ph) => { const w = 9 * (0.05 / r) ** 1.5, a = amp * Math.sin(w * t + ph) , b = amp * 0.7 * Math.sin(w * 1.07 * t + ph * 2.3 + 1), c = amp * 0.6 * Math.sin(w * 0.94 * t + ph * 1.7); return [a, -0.5 * a + b, -0.5 * a - b, c, 0.5 * c, -0.7 * c]; };
const SCENES = {
  hero: (t) => [
    { c: [0.012 * Math.sin(t * 0.6), 0.004 * Math.sin(t * 0.9), 0], r: 0.09, strain: wobble(t, 0.09, 0.035, 0), yaw: 0.05 * t, scale: 1, offset: 0, wave: 1 },
    { c: [-0.17, -0.075 + 0.006 * t, 0.16], r: 0.03, strain: wobble(t, 0.03, 0.03, 1), yaw: 1.3, scale: 0.8, offset: 0, wave: 1 },
    { c: [0.21, 0.055 + 0.004 * t, -0.24], r: 0.045, strain: wobble(t, 0.045, 0.03, 2), yaw: 2.6, scale: 0.9, offset: 60, wave: 1 },
    { c: [-0.30, 0.10 + 0.005 * t, -0.42], r: 0.032, strain: wobble(t, 0.032, 0.03, 3), yaw: 4.1, scale: 1.1, offset: 0, wave: 1 },
    { c: [0.40, -0.14 + 0.006 * t, -0.55], r: 0.04, strain: wobble(t, 0.04, 0.03, 4), yaw: 5.2, scale: 0.7, offset: 0, wave: 1 },
  ],
  macro: (t) => [{ c: [0, 0, 0], r: 0.09, strain: wobble(t, 0.09, 0.012, 0), yaw: 0.04 * t, scale: 1, offset: 0, wave: 0.5 }],
};
const CLUSTER = plateauCluster([{ r: 0.040 }, { r: 0.034, on: [0], dir: [1, 0.25, 0.1] }, { r: 0.036, on: [0, 1], side: [0.1, 1, 0.3] }, { r: 0.026, on: [0, 1, 2] }, { r: 0.022, on: [0, 1, 2], flip: true }, { r: 0.020, on: [0, 1, 3], flip: true }]);
const POP = 2; // index of the bubble that bursts
/* Speed ramp of the burst: real time, then ~1/300 while the film retracts (about 8 ms), then ~1/22 while the neighbours spring back. */
const T_POP = 1.25, RATE = [[0, 1], [0.75, 1], [1.1, 0.0034], [3.3, 0.0034], [3.7, 0.045], [9, 0.045]];
const filmTime = (t) => { let s = 0; for (let i = 0; i < RATE.length - 1; i++) { const [a, x] = RATE[i], [b, y] = RATE[i + 1], u = Math.min(1, Math.max(0, (t - a) / (b - a))); s += (b - a) * (x * u + (y - x) * (u * u * u - u * u * u * u / 2)); } return s + Math.max(0, t - 9) * 0.045 + Math.min(t, 0); };

export default {
  id: '21-soap-bubbles', number: 21, title: 'Iridescent Soap Bubbles', category: 'Optical and material',
  summary: 'Soap film flows on the sphere under gravity and stirring air; its thickness is turned into colour by spectral interference, and clusters obey Plateau\'s laws exactly until one bursts.',
  techniques: ['Vorticity flow on a sphere (conformal charts, multigrid)', 'Spectral thin-film interference', 'Exact Plateau foam ray tracing', 'Taylor-Culick film rupture'], seed: 21,
  params: {
    bottom: { label: 'Film thickness, bottom (nm)', value: 980, min: 200, max: 1500, step: 10 },
    top: { label: 'Film thickness, top (nm)', value: 90, min: 20, max: 600, step: 10 },
    gravity: { label: 'Thickness buoyancy', value: 5, min: 0, max: 20 },
    stir: { label: 'Air stirring', value: 5, min: 0, max: 20 },
    jets: { label: 'Banded shear', value: 5, min: 0, max: 20 },
    drain: { label: 'Drainage rate', value: 0.012, min: 0, max: 0.1, step: 0.001 },
    regen: { label: 'Marginal regeneration', value: 3, min: 0, max: 10 },
    black: { label: 'Black-film threshold (nm)', value: 62, min: 0, max: 120, step: 1 },
    light: { label: 'Window light', value: 1.6, min: 0.2, max: 5 },
    border: { label: 'Plateau border half-width (mm)', value: 0.35, min: 0.05, max: 1.5, step: 0.01 },
    wave: { label: 'Surface waves', value: 0.012, min: 0, max: 0.08, step: 0.001 },
    drops: { label: 'Spray brightness', value: 1.2, min: 0, max: 5 },
  },
  quality: { preview: { film: 1024, flow: 256, spp: 1, filmSpp: 1, dofSpp: 6, hits: 8, subframes: 1 }, high: { film: 2048, flow: 512, spp: 2, filmSpp: 5, dofSpp: 16, hits: 12, subframes: 4 }, cinematic: { film: 3072, flow: 512, spp: 3, filmSpp: 9, dofSpp: 24, hits: 14, subframes: 16 } },
  post: { exposure: 0.45, bloom: 0.03, bloomRadius: 0.5, halation: 0.006, vignette: 0.3, contrast: 1.18, saturation: 0.8, grain: 0.010 },
  film: ['hero', 'macro', 'cluster'],
  shots: {
    hero: { duration: 4.5, start: 14, room: { fill: 2.6, window: 1.8, warm: 0.6 }, params: { top: 60 }, camera: (t, { u }) => { const e = ease.inOut(u); return { eye: orbit([0, 0, 0], lerp(0.56, 0.47, e), lerp(-13, 5, e), lerp(-5, 3, e)), target: [lerp(0.045, 0.022, e), 0, 0], fov: 28, aperture: 0.005, focus: lerp(0.56, 0.47, e) - 0.075, near: 0.01, far: 50 }; } },
    macro: { duration: 4, start: 16, room: { silk: 1, fill: 0.4, warm: 0.5 }, params: { top: 26, black: 70, bottom: 900 }, post: { exposure: 0.3, contrast: 1.28 }, camera: (t, { u }) => { const e = ease.inOut(u); const eye = orbit([0, 0, 0], lerp(0.20, 0.185, e), lerp(-24, 8, e), lerp(12, 24, e)); return { eye, target: orbit([0, 0, 0], 0.085, lerp(-16, 12, e), lerp(22, 34, e)), fov: 24, roll: lerp(-6, 4, e), aperture: 0.0018, focus: lerp(0.115, 0.10, e), near: 0.01, far: 50 }; } },
    cluster: { duration: 5, start: 12, room: { fill: 1.6, wall: 3, window: 1.8, warm: 0.6 }, camera: (t, { u }) => { const e = ease.inOut(u); return { eye: orbit([0, 0, 0], lerp(0.33, 0.27, e), lerp(-18, 10, e), lerp(4, 9, e)), target: [0.004, 0.008, 0], fov: 30, aperture: 0.0022, focus: lerp(0.305, 0.245, e), near: 0.01, far: 50 }; } },
  },
  async create({ gpu, params, q, view, seed, shotName, shot }) {
    const cluster = shotName === 'cluster', start = shot.start || 0, U = gpu.uniforms('Scene', FIELDS), film = new FilmFlow(gpu, { m: q.film, n: q.flow, seed }), step = new FixedStep(1 / 60);
    const lut = bakeFilmLUT(gpu), room = bakeRoom(gpu, shot.room), rupture = new Rupture(gpu, U), draw = gpu.screen({ label: 'soap', code: shader(U) });
    const inner = (time) => (cluster && time > start ? start + filmTime(time - start) : time), popAt = start + filmTime(T_POP); let baked = false;
    // everything that depends on time only; the burst bubble dissolves (w: 1 -> 0) once its film is gone, letting neighbours bulge out to their new Plateau shapes
    const scene = (tf) => {
      if (!cluster) return { list: SCENES[shotName](tf - start), clock: 0, ghost: 99 };
      const s = tf - start, clock = tf - popAt, w = clock <= 0.005 ? 1 : 1 - sstep(0.005, 0.045, clock), kick = clock > 0.008 ? 0.09 * (1 - Math.exp(-(clock - 0.008) * 120)) * Math.exp(-(clock - 0.008) * 14) * Math.sin((clock - 0.008) * 95) : 0;
      const m = wobble(s, 0.06, 0.012, 0), strain = [m[0] + kick * 0.4, m[1] - kick, m[2] + kick * 0.6, m[3], m[4], m[5]], a = 0.12 * s, ca = Math.cos(a), sa = Math.sin(a), up = drift(s * 0.8, 3);
      let list = CLUSTER.map(({ c, r }, i) => ({ c: [ca * c[0] + sa * c[2] + 0.002 * up[0], c[1] + 0.002 * up[1], ca * c[2] - sa * c[0]], r, strain, yaw: i * 1.7 + a, w: i === POP ? Math.max(w, 0.001) : 1, scale: [0.9, 1.05, 0.95, 0.8, 1, 0.75][i], offset: [0, 0, 0, 40, 0, 0][i], wave: 1 + 30 * Math.abs(kick) }));
      const far = [[-0.17, 0.03, -0.22, 0.03], [0.20, -0.06, -0.30, 0.038], [0.235, 0.105, -0.42, 0.030]].map(([x, y, z, r], i) => ({ c: [x, y + 0.01 * s, z], r, strain: wobble(s, r, 0.03, i), yaw: i, scale: 0.9, offset: 0, wave: 1 })); return { list: [...list, ...far], clock, ghost: POP };
    };
    const push = (time, subCount) => { const tf = inner(time), blur = inner(time + 1 / (60 * subCount)) - tf, S = scene(tf), pad = (f) => Array.from({ length: MAX_BUBBLES }, (_, i) => (S.list[i] ? f(S.list[i], i) : [0, 0, 0, 0])), g = S.list[S.ghost];
      U.set({ ...foamUniforms(S.list), film: pad((b, i) => [b.scale, b.offset, b.wave, i * 2.1]), filmM: q.film, filmN: q.flow, lag: step.acc, ghost: S.ghost, clock: S.clock, border: params.border * 1e-3, light: params.light, spp: q.spp, filmSpp: q.filmSpp, dofSpp: q.dofSpp, hits: q.hits, wave: params.wave, time: tf, backdrop: 1, drops: params.drops, dropSize: 5e-5, dropBlur: blur, rim: 0.0002 + 0.0006 * Math.sqrt(Math.min(1, Math.max(0, S.clock) / 0.01)) });
      if (g) U.set({ rAxis: [...V.norm([-0.62, 0.62, 0.48]), S.ghost], rCentre: [...g.c, g.r], rFilm: [g.yaw, g.scale, g.offset, 0] }); return S; };
    return {
      update({ dt, time }) { film.set({ gravity: params.gravity, drag: 0.5, drain: params.drain, stir: params.stir, jets: params.jets, regen: params.regen, relax: 0.05, plume: 0.45 * params.bottom, top: params.top, bottom: params.bottom, black: params.black }); for (let n = step.steps(inner(time + dt) - inner(time)); n--;) film.step(step.h); },
      render({ target, time, subCount }) {
        const S = push(time, subCount); if (S.clock > 0 && !baked) { baked = true; rupture.bake({ p: U, hc: film.hc }); }
        draw.full({ view, p: U, hBuf: film.thickness, vel: film.vel, arrival: rupture.arrival, lut, room, linS: gpu.samplers.linear, envS: gpu.samplers.env }, target);
        if (S.clock > 0) rupture.drawDroplets(target, { p: U, view }, 14000);
      },
      dispose() { film.destroy(); rupture.destroy(); lut.destroy(); room.destroy(); U.destroy(); },
    };
  },
};
