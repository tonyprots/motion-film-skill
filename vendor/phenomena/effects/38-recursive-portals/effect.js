import { FixedStep } from '../../core/runner.js';
import { ease, lerp, orbit, track } from '../../core/math.js';
import { makePortal, packPortals, portals, PORTAL_FIELDS } from './portals.js';
import { FallingBall } from './passage.js';
import { salon, SALON_FIELDS } from './salon.js';
import { Gather } from './gather.js';
import { SalonLight, salonLight, LIGHT_FIELDS } from './salon-light.js';

const MAXP = 8;
const sceneCode = (U) => /* wgsl */`
${U.wgsl}
@group(0) @binding(0) var<uniform> P: Scene;
${portals}
${salon}
${salonLight}
fn luma3(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
`;
const shader = (U) => /* wgsl */`
#include <view>
@group(0) @binding(6) var<uniform> view: View;
@group(0) @binding(1) var volR: texture_3d<f32>; @group(0) @binding(2) var volG: texture_3d<f32>; @group(0) @binding(3) var volB: texture_3d<f32>; @group(0) @binding(4) var volV: texture_3d<f32>; @group(0) @binding(5) var volS: sampler;
${sceneCode(U)}
struct Out { @location(0) clean: vec4f, @location(1) diffuse: vec4f, @location(2) specular: vec4f, @location(3) guide: vec4f }
// Additive recurrence, evenly spread over the sub-frames of a picture and rotated per pixel.
fn seq(i: u32, a: vec3f, o: vec3f) -> vec3f { return fract(o + f32(i & 4095u) * a); }
@fragment fn fs(in: FsIn) -> Out {
  let px = vec2u(in.pos.xy); var s = seedPixel(px, view.seed); let n0 = view.frame * view.subCount + view.sub;
  let uWin = seq(n0, vec3f(0.8191725134, 0.6710436067, 0.5497004779), hash33(vec3i(vec2i(px), 11))); let uGloss = seq(n0, vec3f(0.7548776662, 0.5698402910, 0.0), hash33(vec3i(vec2i(px), 23))).xy;
  let ray = cameraRay(view, in.uv, rand2(&s)); var p = ray.o; var d = ray.d; let pix = 2.0 * view.tanHalfFov / view.resolution.y; gLate = rand(&s) * view.dt * 0.5 / f32(view.subCount) * select(0.0, 1.0, view.subCount > 1u); gTime = P.time + gLate;
  var clean = vec3f(0.0); var diffuse = vec3f(0.0); var gloss = vec3f(0.0); var guide = vec4f(0.0); var wGloss = 0.0; // exact, sampled at the first surface, sampled through reflections
  var T = vec3f(1.0); var dist = 0.0; var level = 0; var bounce = 0; var steps = P.steps;
  loop {
    // ---- one leg inside the room: march to the nearest of wall, ball and portal
    let g = gateHit(p, d, 40.0); let b = ballHit(p, d, g.t); let tEnd = b.w; var t = 0.0; var m = -1.0;
    while (steps > 0) { steps -= 1; let h = map(p + d * t); if (h.x < max(0.0004, 0.35 * pix * (dist + t))) { m = h.y; break; } t += h.x; if (t >= tEnd) { break; } }
    var n = vec3f(0.0, 1.0, 0.0); var q = p + d * min(t, tEnd); var dark = false;
    if (bounce == 0 && P.haze > 0.0) { clean += T * dustLight(p, d, min(t, tEnd), seq(n0, vec3f(0.6180339887), hash33(vec3i(vec2i(px), 31))).x); }
    if (m < 0.0) {
      if (steps <= 0) { dark = true; }
      else if (b.w < g.t) { m = M_LACQUER; n = b.xyz; t = b.w; }
      else if (g.i >= 0) {
        if (!gateOpen(g)) { m = M_BACKING; n = P.pn[g.i].xyz * select(1.0, -1.0, dot(d, P.pn[g.i].xyz) > 0.0); t = g.t; }
        else { let k = gateScale(g); dist = (dist + g.t) * k; gTime += gateDelay(g); p = gatePoint(g, q); d = normalize(gateVec(g, d)); level += 1; if (level < P.levels && dist * pix < 1.5) { continue; } q = vec3f(0.0, 3.0, 0.0); dark = true; }
      } else { break; }
    }
    if (dark) { let c = T * shAt(q).a * 0.8; if (bounce > 0) { gloss += c; } else { clean += c; } break; }
    let fw = pix * (dist + t); let v = -d;
    if (m == M_GLASS) { let c = T * skyRad(d) * (0.93 + 0.07 * gnoise(q * vec3f(1.0, 2.2, 5.0))); if (bounce > 0) { gloss += c; } else { clean += c; guide.z = -2.0; } break; }
    if (m != M_LACQUER && m != M_BACKING) { n = mapNormal(q, max(0.0006, fw)); }
    var su = surface(q, n, m, fw); let ng = n; n = normalize(n + su.bump - n * dot(su.bump, n)); if (dot(n, v) < 0.03) { n = normalize(n + v * (0.03 - dot(n, v))); }
    // ---- light
    let o = q + ng * max(0.004, fw); var ao = 0.0; var w = 1.0; for (var i = 1; i <= 5; i++) { let r = 0.011 * f32(i * i); ao += w * max(r - map(q + ng * r).x, 0.0) / r; w *= 0.72; } ao = clamp(1.0 - ao * 0.42, 0.0, 1.0); let bs = ballShade(q, ng);
    let kd = su.albedo * (1.0 - su.metal); let nv = max(dot(n, v), 0.02); let f0 = mix(vec3f(0.04 * su.spec), su.albedo, su.metal);
    var c = kd * shEval(shAt(q + ng * 0.10), n, 2.0) * P.gi * ao * bs; let velvet = su.sheen * pow(1.0 - nv, 2.5);
    c += velvet * su.albedo * 3.0 * shEval(shAt(q + ng * 0.10), n, 1.0) * ao;
    let mirror = su.rough < 0.5 && bounce < 2 && su.spec > 0.6;
    { let l = sunJitter(rand2(&s)); let nl = dot(n, l); if (nl > 0.0) { let k = sunMask(o, P.sunDir); if (k > 0.002) { let e = SUN * P.sun * k * sunClear(o, l, 90); c += (brdf(n, v, l, su.albedo, su.metal, max(su.rough, 0.12)) + velvet * su.albedo * nl * 0.6) * e; } } }
    // Windows: the diffuse part by sampling their solid angle; polished surfaces find them with the reflected ray instead.
    let ws = windowLight(o, n, select(rand3(&s), uWin, bounce == 0), 70); let nl = max(dot(n, ws.l), 0.0); var e = kd / PI * nl * ws.e; if (!mirror) { e = (brdf(n, v, ws.l, su.albedo, su.metal, max(su.rough, 0.3)) + velvet * su.albedo * nl * 0.6) * ws.e; }
    if (bounce == 0) { for (var i = 0; i < P.pN; i++) { for (var j = 0; j < 2; j++) { let ps = portalSun(o, n, i, j); if (ps.e.x > 0.0) { c += brdf(n, v, ps.l, su.albedo, su.metal, max(su.rough, 0.15)) * ps.e; } } } }
    if (!mirror) { c += envBRDF(f0, su.rough, nv) * shEval(shAt(q + ng * 0.12), reflect(-v, n), 2.0) * ao; }
    if (bounce > 0) { gloss += T * min(c + e, vec3f(6.0)); }
    else { clean += c; diffuse = e; guide = vec4f(dot(n, vec3f(0.8, 0.36, 0.48)), dot(n, vec3f(-0.6, 0.48, 0.64)), m * 0.37 + f32(level) * 0.71, max(luma3(kd), 0.004)); }
    if (!mirror) { break; }
    // ---- polished surfaces: follow one glossy reflection, through portals too
    if (bounce == 0) { wGloss = luma3(fresnelSchlick(nv, f0)) * mix(ao, 1.0, 0.4); }
    let fr = onb(n); let ve = v * fr; let a = su.rough * su.rough; let hv = sampleVNDF(ve, a, select(rand2(&s), uGloss, bounce == 0)); let rl = fr * reflect(-ve, hv); if (dot(rl, ng) <= 0.0) { break; }
    T *= fresnelSchlick(max(dot(ve, hv), 0.0), f0) * smithG1(max(dot(rl, n), 1e-3), a) * mix(ao, 1.0, 0.4); if (max(T.r, max(T.g, T.b)) < 0.008) { break; }
    // The reflected lobe is wide: march and shade it with a footprint to match.
    dist += t + su.rough * 0.012 / pix; p = o; d = rl; bounce += 1; steps = min(steps, 90);
  }
  let ld = luma3(diffuse); let lg = luma3(gloss);
  return Out(vec4f(clean, wGloss), vec4f(diffuse, ld * ld / max(guide.w, 1e-4)), vec4f(gloss, lg * lg / max(wGloss, 1e-4)), guide);
}`;

/* ------------------------------------------------------------------ hero: one frame, the same room inside it, 2.3 times larger and rolled */
const K = 2.3, ROLL = 30, PERIOD = 2.5, BOUNCE = 1.0;
const heroPortal = () => makePortal({ center: [0.35, 1.72, -1.6], normal: [0, 0, 1], half: [0.80, 1.06], trim: 0.25,
  front: { center: [-0.1, 3.2, 4.7], forward: [0, 0, -1], roll: ROLL, k: K, delay: 0.5 * BOUNCE }, back: { center: [0.1, 3.2, -4.7], forward: [0, 0, 1], roll: -ROLL, k: K, delay: 0.4 } });
/** Endless flight: one period is one level of the nest. The eye is carried through the portal the moment it crosses the plane, and its clock with it. */
const fly = (portal, { eye, look }) => {
  const X = portal.front.X, F = X.flight(), n = portal.n, c = portal.center;
  return (t) => {
    const s = t / PERIOD, lap = Math.floor(s), f = s - lap; let e = F.point(eye, f), d = F.vector(look, f), up = F.vector([0, 1, 0], f), laps = lap;
    if (n[0] * (e[0] - c[0]) + n[1] * (e[1] - c[1]) + n[2] * (e[2] - c[2]) < 0) { e = X.point(e); d = X.vector(d); up = X.vector(up); laps++; }
    return { eye: e, target: e.map((x, i) => x + d[i] / Math.hypot(...d)), up, delay: laps * portal.front.delay };
  };
};

/* ------------------------------------------------------------------ gallery: frames hang in the air, each opens on the same room from elsewhere */
const gallery = () => [
  makePortal({ center: [0.0, 2.35, 0.2], normal: [0, 0, 1], half: [0.86, 1.12], trim: 0.27, front: { center: [-0.1, 3.2, 4.6], forward: [0, 0, -1], roll: ROLL, k: K, delay: 0.35 }, back: { center: [2.6, 2.6, 4.9], forward: [-0.45, -0.1, -1], roll: -90, k: 1.6, delay: 0.7 } }),
  makePortal({ center: [2.25, 3.7, -1.6], normal: [-0.35, -0.12, 1], roll: 14, half: [0.62, 0.62], trim: 0.19, front: { center: [0, 6.0, 0], forward: [0, -1, 0.001], up: [0, 0, -1], k: 2.6, delay: 0.2 }, back: { center: [0, 5.9, 0], forward: [0, -1, 0.001], up: [0, 0, -1], roll: 45, k: 2.6 } }),
  makePortal({ center: [-1.95, 3.55, -2.3], normal: [0.3, -0.1, 1], roll: -11, half: [0.5, 0.72], trim: 0.17, front: { center: [3.4, 1.5, 3.4], forward: [-1, 0.05, -0.55], roll: 180, k: 1.4, delay: 0.5 }, back: { center: [3.4, 1.5, 3.4], forward: [-1, 0.05, -0.55], k: 1.4 } }),
  makePortal({ center: [1.75, 1.45, -0.9], normal: [-0.5, 0.08, 1], roll: -8, half: [0.44, 0.58], trim: 0.15, front: { center: [-2.6, 0.5, 1.2], forward: [1, 0.12, -0.9], k: 0.35, delay: 0.8 }, back: { center: [-2.6, 0.5, 1.2], forward: [1, 0.12, -0.9], k: 0.35 } }),
  makePortal({ center: [-1.75, 1.35, -0.6], normal: [0.55, 0.05, 1], roll: 9, half: [0.58, 0.42], trim: 0.15, front: { center: [0, 3.0, -5.0], forward: [0, 0, 1], roll: 90, k: 3.2, delay: 0.1 }, back: { center: [0, 3.0, -5.0], forward: [0, 0, 1], roll: 90, k: 3.2 } }),
];
/* ------------------------------------------------------------------ passage: the floor frame leads to the ceiling frame, 1.6 times larger */
const well = () => {
  const a = [0.3, 0.55, -0.6], b = [0.3, 5.75, -0.6], k = 1.6, up = [0, 0, -1];
  const A = makePortal({ center: a, normal: [0, 1, 0], up, half: [0.6, 0.6], trim: 0.2, front: { center: b, forward: [0, -1, 0], up, k } });
  return [A, makePortal({ center: b, normal: [0, -1, 0], up: A.v, half: [0.6 * k, 0.6 * k], trim: 0.2 * k, front: { center: a, forward: [0, 1, 0], up, k: 1 / k } })];
};

export default {
  id: '38-recursive-portals', number: 38, title: 'Recursive Spatial Portals', category: 'Geometry and mathematics',
  summary: 'A gilded frame stands in a green salon, and inside it stands the same salon, larger, turned and a moment later. Every ray really travels through.',
  techniques: ['Ray-traversed portals with scale, rotation and time offset', 'Self-similar (loxodromic) camera flight', 'Sunlight carried through portals', 'Irradiance volume baked through portals', 'Solid-angle window sampling', 'Variance-guided a-trous filter on the sampled light only'],
  seed: 38,
  params: {
    sun: { label: 'Sun', value: 45, min: 0, max: 200 },
    sky: { label: 'Skylight', value: 9, min: 0, max: 40 },
    gi: { label: 'Bounce light', value: 1, min: 0, max: 1.3, restart: true },
    haze: { label: 'Dust in the air', value: 0.010, min: 0, max: 0.06, help: 'scattering per metre' },
    sunTurn: { label: 'Sun azimuth', value: 20, min: -60, max: 60, step: 1, restart: true },
    sunHeight: { label: 'Sun height', value: 33, min: 10, max: 60, step: 1, restart: true },
  },
  quality: { preview: { steps: 160, levels: 7, bake: 12, rays: 16, scale: 0.75, subframes: 2 }, high: { steps: 260, levels: 10, bake: 20, rays: 32, subframes: 4 }, cinematic: { steps: 360, levels: 14, bake: 36, rays: 48, subframes: 32 } },
  post: { exposure: 0, bloom: 0.04, bloomRadius: 0.6, halation: 0.012, vignette: 0.3, contrast: 1.2, saturation: 1.05, grain: 0.012, ca: 0.0006 },
  film: ['descent', 'gallery', 'passage'],
  shots: {
    gallery: { duration: 4.5, portals: gallery, chair: [-0.9, 0, 1.6, 0.4], ball: [0.95, 0.9, 0.17, 1.5], camera: (t, { u }) => { const k = ease.inOutCubic(0.08 + 0.84 * u); return { eye: orbit([0, 1.9, 0], lerp(5.2, 4.3, k), lerp(30, -24, k), lerp(-6, 4, k)), target: [lerp(0.2, 0, k), 2.35, 0], fov: 50, near: 0.02 }; } },
    passage: { duration: 4.5, portals: well, chair: [-1.6, 0, -1.9, 0.6], fall: { position: [0.36, 4.4, -0.64], radius: 0.165 }, timeScale: 0.8, camera: (t, { u }) => { const k = ease.inOutCubic(u); return { eye: [lerp(1.2, 3.1, k), lerp(4.6, 1.35, k), lerp(0.9, 3.4, k)], target: [0.3, lerp(0.6, 2.5, k), -0.6], fov: lerp(58, 62, k), near: 0.02 }; } },
    descent: { duration: 5, portals: () => [heroPortal()], chair: [-1.5, 0, -0.6, 0.5], ball: [1.75, -0.9, 0.17, 1.5], camera: (t) => ({ ...fly(heroPortal(), { eye: [0.1, 2.0, 4.6], look: [0, -0.08, -1] })(t), fov: 58, near: 0.02 }) },
  },
  async create({ gpu, params, q, view, shot, width, height }) {
    const U = gpu.uniforms('Scene', { ...PORTAL_FIELDS(MAXP), ...SALON_FIELDS, ...LIGHT_FIELDS, steps: 'i32', levels: 'i32' });
    const light = new SalonLight(gpu, { scene: sceneCode(U), P: U }), draw = gpu.screen({ label: 'salon', code: shader(U), targets: Gather.targets }), film = new Gather(gpu, width, height);
    const a = params.sunTurn * Math.PI / 180, e = params.sunHeight * Math.PI / 180, B = shot.ball;
    const setup = { ...packPortals(shot.portals()), chair: shot.chair || [0, -9, 0, 0], sunDir: [-Math.cos(a) * Math.cos(e), Math.sin(e), -Math.sin(a) * Math.cos(e)], steps: q.steps, levels: q.levels, ...(B ? { bounce: [B[0], B[1], B[2], BOUNCE], bounceH: B[3] } : {}) };
    U.set({ ...params, ...setup }); await light.bake(q.bake, q.rays);
    const ps = shot.portals(), ball = shot.fall && new FallingBall({ A: ps[0], B: ps[1], ...shot.fall }), clock = new FixedStep(1 / 960, 4000);
    return {
      update({ dt }) { if (ball) for (let n = clock.steps(dt); n--;) ball.step(clock.h); },
      render({ target, time, sub, subCount, camera }) {
        if (ball) { const b = ball.spheres(clock.acc); U.set({ ballN: b.length, ball: b.map((x) => x.sphere), ballClip: b.map((x) => x.clip), ballVel: b.map((x) => [...x.velocity, 0]) }); }
        U.set({ ...params, time: time + (camera.delay || 0) }); film.add((pass) => draw.draw(pass, { view, P: U, ...light.binds() }, 3), sub, subCount, target);
      },
      dispose() { U.destroy(); light.dispose(); film.dispose(); },
    };
  },
};
