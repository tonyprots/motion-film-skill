import { ease, drift, lerp } from '../../core/math.js';
import { curvedSpace, cameraPose, sigmaForCubesPerEdge } from './curved-space.js';
import { cloister } from './cloister.js';
import { RoomLight, roomLight } from './room-light.js';

const scene = (U, LU) => /* wgsl */`
#include <view>
${cloister}
${U.wgsl}
${LU.wgsl}
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<uniform> c: Cam;
@group(0) @binding(2) var<uniform> L: Light;
@group(0) @binding(3) var volR: texture_3d<f32>; @group(0) @binding(4) var volG: texture_3d<f32>; @group(0) @binding(5) var volB: texture_3d<f32>; @group(0) @binding(6) var volV: texture_3d<f32>; @group(0) @binding(7) var volS: sampler;
${curvedSpace}
${roomLight}
// Which room is this ray in, and which of its openings are moon gates? Rooms on the main axis have an index; a side branch is hashed from where it left the axis.
// Every cube edge lies inside a pier, so two routes around a pier may lead to different rooms: the space is branched there, and nobody can see the seam.
struct Walk { room: i32, branch: u32, crossings: i32, gates: u32, turns: vec4i }
fn axisTurn(r: i32) -> i32 { if (r < -1 || r > 2) { return 0; } return i32(c.axisTurns[r + 1]); } // between rooms r and r + 1
fn openRoom(w: ptr<function, Walk>, entry: u32, entryGate: bool) {
  var g = 0u; var k = vec4i(0);
  for (var i = 0; i < 4; i++) {
    let axis = i32(i / 2) * 2; let bit = 1u << u32(axis + (i & 1)); if (bit == entry) { if (entryGate) { g |= bit; } continue; }
    if ((*w).branch == 0u && axis == 2) { k[i] = select(-axisTurn((*w).room - 1), axisTurn((*w).room), i == 2); }
    else if ((*w).branch == 0u && (*w).room == i32(c.home.x) && c.home.y >= 0.0) { k[i] = i32(select(c.home.z, c.home.y, i == 0)); }
    else { let h = hash21(vec2i(i32((*w).branch % 65521u) + 7 * ((*w).room + 50), i)); let h2 = fract(h * 17.31); if (h < c.gateOdds) { k[i] = 1 + i32(h2 * 2.999); } }
    if (k[i] != 0) { g |= bit; }
  }
  (*w).gates = g; (*w).turns = k;
}
fn stepRoom(w: ptr<function, Walk>, p: ptr<function, vec3f>, d: ptr<function, vec3f>, axis: i32, s: f32) {
  (*w).crossings += 1; var k = 0; var entry = 0u;
  if (axis != 1) { k = (*w).turns[axis + select(0, 1, s < 0.0)]; entry = sideBit(axis, -s); }
  if (axis == 2 && (*w).branch == 0u) { (*w).room += i32(s); }
  else { (*w).branch = max(1u, pcg((*w).branch * 7u + u32((*w).room + 64) * 131u + u32(axis * 2) + select(0u, 1u, s > 0.0))); }
  if (k != 0) { *p = quarterTurns(*p, axis, k); *d = quarterTurns(*d, axis, k); }
  openRoom(w, entry, k != 0);
}
fn roomSeed(w: Walk) -> f32 { return hash11(w.branch * 31u + u32(w.room + 640)); }
// One visitor per room at most: the lead stands or walks where the shot says, the others circle their wells.
fn placeFigure(w: Walk, seed: f32) {
  gFigure = false; var r = w.room; if (c.loop4 > 0.5) { r = ((r % 4) + 4) % 4; }
  if (w.branch == 0u && r == i32(c.lead.x)) { gFigure = c.figure.w >= 0.0; gFigureAt = c.figure; gStride = c.lead.y; return; }
  if (fract(seed * 91.7) >= c.crowd) { return; }
  let way = select(-1.0, 1.0, fract(seed * 37.3) > 0.5); let a = TAU * fract(seed * 13.7) + way * view.time * 0.30;
  gFigure = true; gFigureAt = vec4f(0.80 * sin(a), 0.80 * cos(a), a + way * 0.5 * PI, 1.0); gStride = view.time * 4.65 + seed * 40.0;
}

@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  var s = seedPixel(vec2u(in.pos.xy), view.seed);
  let ndc = (in.uv * 2.0 - 1.0) * vec2f(1.0, -1.0) + view.jitter;
  // pinhole tangent, then a thin lens: both lens point and focal point are reached by geodesics
  let W0 = c.fwd + c.right * (ndc.x * view.aspect * view.tanHalfFov) + c.up * (ndc.y * view.tanHalfFov); 
  let l2 = rand2(&s); let la = TAU * l2.y; let lr = view.aperture * sqrt(l2.x);
  let F = c.eye * c.cf + W0 * c.sf; let E = c.eye + (c.right * cos(la) + c.up * sin(la)) * lr;
  var p = E.yzw / E.x; var d = normalize((F.yzw * E.x - E.yzw * F.x));
  var walk = Walk(i32(c.room), 0u, 0, 0u, vec4i(0)); openRoom(&walk, 0u, false); var col = vec3f(0.0); var T = vec3f(1.0); var travelled = 0.0; var bounce = 0; var budget = c.cells; let pix = view.tanHalfFov * 2.0 / view.resolution.y;
  loop {
    if (budget <= 0) { col += T * shAt(vec3f(0.0)).a * 0.8; break; } budget -= 1;
    let seed = roomSeed(walk); placeFigure(walk, seed); gGates = walk.gates; let power = mix(1.0, 0.45 + 1.0 * seed, c.variety);
    let ex = faceExit(p, d); let base = distToSn(travelled); let ang0 = pix * max(base, 0.02);
    // sphere tracing along a straight line in the chart
    var t = 0.0; var hit = -1.0; var h = vec2f(1.0, 0.0);
    for (var i = 0; i < c.steps; i++) { h = map(p + d * t); if (h.x < max(0.00004, 0.5 * (ang0 + pix * t))) { hit = h.y; break; } t += h.x; if (t >= ex.x) { break; } }
    if (hit < 0.0 && t < ex.x) { hit = h.y; } // steps ran out while skimming a surface
    let tEnd = select(ex.x, t, hit >= 0.0); var q = p + d * tEnd; let segLen = geoDist(p, q);
    // haze: ambient in-scattering per segment, sun in-scattering only where the ray is inside the beam
    let mid = p + d * tEnd * (0.15 + 0.7 * rand(&s)); let tr = exp(-L.haze * segLen); let vdir = normalize(physFromChart(mid, d));
    col += T * (1.0 - tr) * shEval(shAt(mid), vdir, 1.2) * power * 0.6;
    { let k = L.sunDir.xz / L.sunDir.y; let q0 = beamCoord(p); let dq = d.xz - k * d.y; let A = dot(dq, dq); let B = dot(q0, dq); let C = dot(q0, q0) - WELL * WELL; let D = B * B - A * C;
      if (D > 0.0 && A > 1e-7) { let sq = sqrt(D); let t0 = max((-B - sq) / A, 0.0); let t1 = min((-B + sq) / A, tEnd);
        if (t1 > t0) { let n = 6; var acc = 0.0; let j = rand(&s); for (var i = 0; i < n; i++) { let x = p + d * mix(t0, t1, (f32(i) + j) / f32(n)); let dust = 0.75 + 0.6 * gnoise(x * 5.0 + vec3f(0.0, -view.time * 0.05, view.time * 0.03)) ; acc += beamMask(x) * beamPower(x) * dust * select(1.0, exp(-(GRILLE_Y - x.y) * 0.25), true); }
          let ln = geoDist(p + d * t0, p + d * t1); let ca = dot(vdir, normalize(physFromChart(mid, L.sunDir)));
          col += T * SUN * (acc / f32(n)) * ln * L.shaft * phaseDual(ca, 0.62, -0.15, 0.55) * power * exp(-L.haze * geoDist(p, p + d * t0)); } } }
    T *= tr; travelled += segLen;
    if (hit < 0.0) {
      if (max(T.r, max(T.g, T.b)) < 0.004) { break; }
      let ax = i32(ex.y); let sg = sign(d[ax]); p = q; crossFace(&p, &d, ax); stepRoom(&walk, &p, &d, ax, sg); continue;
    }
    // ---- shading, in the physical orthonormal frame at the hit point
    // one Newton step to the surface: a loose hit on a grazing floor would otherwise shift the inlay
    let fw = pix * distToSn(travelled); let nc = mapNormal(q, max(0.0004, fw * 0.5)); q += d * map(q).x / max(-dot(nc, d), 0.02); let v = -normalize(physFromChart(q, d)); let m = surface(q, nc, hit, fw, seed);
    if (hit > 2.5 && hit < 3.5) { col += T * FLAME * (0.6 + 0.4 * smoothstep(0.05, 0.0, abs(q.y - LAMP_Y + 0.13))) * L.lamp * c.glass * power; break; }
    var n = physNormal(q, normalize(nc + m.bump)); if (dot(n, v) < 0.02) { n = normalize(n + v * (0.02 - dot(n, v))); }
    var ao = 0.0; var w = 1.0; for (var i = 1; i <= 5; i++) { let r = 0.012 * f32(i * i) * 0.55; ao += w * max(r - map(q + nc * r).x, 0.0) / r; w *= 0.72; } ao = clamp(1.0 - ao * 0.42, 0.0, 1.0);
    var lq = q + nc * 0.024; if (hit > 6.5) { let ax = select(2, 0, abs(q.x) > abs(q.z)); lq[ax] = clamp(lq[ax], -0.88, 0.88); } // the light volume was baked without gates: read it from inside the hall
    let sh = shAt(lq); let kd = m.albedo * (1.0 - m.metal); let ind = shEval(sh, n, 2.0) * L.gi;
    // coloured interreflection keeps creases warm instead of grey (Jimenez et al. 2016)
    let aoC = max(vec3f(ao), ((ao * (2.0404 * kd - 0.3324) - (4.7951 * kd - 0.6417)) * ao + (2.7552 * kd + 0.6903)) * ao);
    var o = kd * ind * aoC; let mask = beamMask(q);
    if (mask > 0.0) { let l = normalize(physFromChart(q, L.sunDir)); if (dot(n, l) > 0.0) { o += brdf(n, v, l, m.albedo, m.metal, m.rough) * SUN * mask * beamPower(q) * sunShadow(q, nc) * mix(1.0, m.spec, 0.5); } }
    for (var i = 0; i < 4; i++) { if ((gGates & (1u << u32(i))) != 0u) { continue; } let lp = lampPos(i); let l = normalize(physFromChart(q, lp - q)); if (dot(n, l) > 0.0) { o += brdf(n, v, l, m.albedo, m.metal, max(m.rough, 0.22)) * FLAME * L.lamp / max(sn2(q, lp), 0.0009) * mix(ao, 1.0, 0.3); } }
    let f0 = mix(vec3f(0.04), m.albedo, m.metal); let mirror = bounce == 0 && (hit > 0.5 && hit < 2.5) && m.rough < 0.5 && fw < select(0.02, 0.005, hit > 1.5);
    let soft = select(1.0, 0.45 * m.metal, mirror); o += soft * envBRDF(f0, m.rough, max(dot(n, v), 0.0)) * shEval(sh, reflect(-v, n), 2.6) * ao * m.spec;
    o *= power; if (bounce > 0) { o *= min(1.0, 1.2 / max(max(o.r, o.g), 1e-4)); }
    col += T * o;
    if (!mirror) { break; }
    // polished paving and bronze: follow one glossy reflection through the curved rooms
    let fr = onb(n); let ve = v * fr; let hv = sampleVNDF(ve, m.rough * m.rough, rand2(&s)); let rl = fr * reflect(-ve, hv); if (dot(rl, n) <= 0.0) { break; }
    T *= (1.0 - soft) * fresnelSchlick(max(dot(ve, hv), 0.0), f0) * smithG1(max(dot(rl, n), 1e-3), m.rough * m.rough);
    if (max(T.r, T.g) < 0.006) { break; } p = q + nc * 0.002; d = normalize(chartFromPhys(p, rl)); bounce = 1; budget = min(budget, 4);
  }
  return vec4f(col, 1.0);
}`;

const H5 = sigmaForCubesPerEdge(5);
export default {
  id: '36-non-euclidean', number: 36, title: 'Non-Euclidean Space', category: 'Geometry and mathematics',
  summary: 'A travertine cloister in curved space, where the hall next door may lie on its side. Every pixel follows a true geodesic from room to room, through any curvature.',
  techniques: ['Hyperbolic, Euclidean and spherical geodesics', 'Projective-chart ray marching', 'Rooms glued with quarter turns', 'Curved-space irradiance volume', 'Volumetric sun shafts'],
  seed: 36,
  params: {
    sigma: { label: 'Curvature', value: H5, min: -1, max: 0.45, step: 0.001, help: '-1: hypersphere of 8 rooms. 0: flat. 0.236: hyperbolic, five rooms around every pier.' },
    sun: { label: 'Sun', value: 24, min: 0, max: 80 },
    sky: { label: 'Skylight', value: 2.2, min: 0, max: 10 },
    lamp: { label: 'Lanterns', value: 0.02, min: 0, max: 0.4, step: 0.005 },
    haze: { label: 'Haze', value: 0.022, min: 0, max: 0.4, step: 0.005 },
    shaft: { label: 'Dust in the sun', value: 0.15, min: 0, max: 1 },
    gi: { label: 'Bounce light', value: 0.9, min: 0, max: 1.3 },
    variety: { label: 'Room variation', value: 0.7, min: 0, max: 1 },
    gates: { label: 'Turned halls', value: 0.3, min: 0, max: 1, help: 'Share of doorways that are moon gates to a hall lying on its side or upside down.' },
    crowd: { label: 'Visitors', value: 0.6, min: 0, max: 1 },
    sunSlope: { label: 'Sun slant', value: 0.42, min: 0, max: 0.6, help: 'Tangent of the angle from vertical.' },
    sunTurn: { label: 'Sun azimuth', value: 144, min: 0, max: 360, step: 1 },
  },
  quality: { preview: { steps: 90, cells: 8, grid: 32, rays: 24, warm: 24, scale: 0.75 }, high: { steps: 120, cells: 11, grid: 48, rays: 48, warm: 40, subframes: 4 }, cinematic: { steps: 160, cells: 14, grid: 56, rays: 64, warm: 48, subframes: 16 } },
  post: { exposure: 0.7, bloom: 0.05, bloomRadius: 0.6, halation: 0.02, vignette: 0.35, contrast: 1.52, saturation: 1.0, grain: 0.012, ca: 0.0008 },
  film: ['nave', 'fork', 'morph'],
  shots: {
    nave: { duration: 5, home: 2, turns: { 0: 2, 1: 1 }, params: { sigma: 0.236 }, camera: (t, { u }) => { const k = ease.inOut(0.06 + 0.88 * u), d = drift(t * 0.6, 1); return { eye: [lerp(-0.2, 0.0, k) + 0.006 * d[0], lerp(-0.36, 0.0, k) + 0.006 * d[1], lerp(4.92, 2.5, k)], target: [lerp(0.02, 0.0, k), lerp(-0.12, 0, k), 1.0], fov: 58, roll: 90 * ease.inOut((u - 0.35) / 0.6), aperture: 0.003, focus: 1.5, figure: [0.27, -0.73, 2.95, 0], lead: [2, 0] }; } },
    morph: { duration: 4.5, sides: [0, 1], params: { sigma: 0, crowd: 0.8 }, camera: (t, { u }) => { const k = ease.inOut(u); return { eye: [lerp(0.12, -0.02, k), lerp(0.30, 0.46, k), lerp(0.94, 0.8, k)], target: [lerp(-0.1, 0, k), lerp(-0.42, -0.5, k), -0.8], fov: 64, roll: lerp(-2, 1, k), sigma: 0.42 * ease.inOut((t - 0.5) / 3.2), aperture: 0.003, focus: 1.7, figure: [-0.56, -0.5, 0.85, 0] }; } },
    fork: { duration: 4.5, sides: [1, 0], turns: { [-1]: 2 }, params: { sigma: 0.27, crowd: 1 }, camera: (t, { u }) => { const k = ease.inOut(0.05 + 0.9 * u); return { eye: [lerp(-0.72, -0.40, k), lerp(-0.56, -0.12, k), lerp(0.56, 0.52, k)], target: [lerp(0.55, 0.62, k), lerp(-0.12, -0.16, k), -0.68], fov: 76, roll: lerp(-3, 2, k), aperture: 0.003, focus: 1.6, figure: [0.55, -0.55, 2.36, 0] }; } },
  },
  async create({ gpu, params, q, view, shot }) {
    const light = new RoomLight(gpu, { space: curvedSpace, building: cloister, grid: q.grid, rays: q.rays });
    const U = gpu.uniforms('Cam', { eye: 'vec4f', right: 'vec4f', up: 'vec4f', fwd: 'vec4f', cf: 'f32', sf: 'f32', room: 'f32', figure: 'vec4f', lead: 'vec4f', home: 'vec4f', axisTurns: 'vec4f', gateOdds: 'f32', crowd: 'f32', loop4: 'f32', variety: 'f32', glass: 'f32', steps: 'i32', cells: 'i32' });
    const draw = gpu.screen({ label: 'cloister', code: scene(U, light.U) });
    const setLight = (sigma) => { const a = params.sunTurn * Math.PI / 180, k = params.sunSlope, n = Math.hypot(1, k); light.set({ ...params, sigma, sunDir: [k * Math.cos(a) / n, 1 / n, k * Math.sin(a) / n] }); };
    let last = -1, baked = NaN;
    return {
      async render({ target, camera, frame }) {
        const sigma = camera.sigma ?? params.sigma; setLight(sigma);
        if (!(Math.abs(sigma - baked) < 0.05)) for (let i = 0; i < q.warm; i++) { light.pass(Math.max(1 / (i + 1), 0.06)); if (i % 4 === 3) await gpu.sync(); }
        else if (frame !== last) light.pass(sigma === baked ? 0.03 : 0.12);
        baked = sigma; last = frame;
        const cam = view.values, f = camera.focus || 1.5, k = Math.sqrt(Math.abs(sigma)), a = k * f;
        const pose = cameraPose(camera.eye, cam.right, cam.up, cam.fwd, sigma, (r) => shot.turns?.[r] || 0, shot.home);
        U.set({ ...pose, cf: k < 1e-4 ? 1 : sigma > 0 ? Math.cosh(a) : Math.cos(a), sf: k < 1e-4 ? f : (sigma > 0 ? Math.sinh(a) : Math.sin(a)) / k, figure: camera.figure || [0, 0, 0, -1], lead: [camera.lead?.[0] ?? 0, camera.lead?.[1] ?? 0, 0, 0], home: [shot.home || 0, ...(shot.sides || [-1, -1]), 0], axisTurns: [-1, 0, 1, 2].map((r) => shot.turns?.[r] || 0), gateOdds: params.gates, crowd: params.crowd, loop4: sigma < -0.999 ? 1 : 0, variety: params.variety, glass: 60, steps: q.steps, cells: q.cells });
        draw.full({ view, c: U, ...light.binds() }, target);
      },
      dispose() { U.destroy(); light.dispose(); },
    };
  },
};
