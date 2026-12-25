/** yard.js — a container terminal at dusk after rain: ray-traced boxes, wet asphalt, lit by the sky and by a Fireball. Units: metres. */
import { createEnvironment, envWGSL, PRESETS } from '../../lib/env/index.js';
import { V, Q, rng } from '../../core/math.js';
import { Fireball } from './fireball.js';

const C40 = [6.1, 1.3, 1.22], C20 = [3.03, 1.3, 1.22];
const PAINT = [[0.20, 0.035, 0.022], [0.028, 0.075, 0.12], [0.24, 0.10, 0.03], [0.05, 0.10, 0.075], [0.26, 0.25, 0.22], [0.10, 0.028, 0.02], [0.035, 0.045, 0.06]];
export const KIND = { container: 0, steel: 1, lamp: 2, beacon: 3 };

/** The set: every box is { c, b (half size), q (rotation), kind, tone }. Occluders are the merged stacks used for soft shadows. */
export function buildYard(seed) {
  const r = rng(seed + 5), boxes = [], occ = [], yaw = (a) => Q.axis([0, 1, 0], a), paint = () => PAINT[r.int(PAINT.length)];
  const stack = (x, z, n, along, half = C40) => { const q0 = along ? Math.PI / 2 : 0; for (let k = 0; k < n; k++) boxes.push({ c: [x + 0.12 * (r() - 0.5), 1.3 + 2.61 * k, z + 0.16 * (r() - 0.5)], b: half, q: yaw(q0 + 0.008 * (r() - 0.5)), kind: 0, tone: paint() }); occ.push({ c: [x, 1.3 * n, z], b: [half[0], 1.3 * n, half[2]], q: yaw(q0), kind: 0, tone: [0, 0, 0] }); };
  [[24.5, 3], [11.9, 4], [-0.7, 3], [-13.3, 4], [-25.9, 2], [-38.5, 3]].forEach(([z, n]) => stack(-12.6, z, n, true));
  [[12, 5], [-1, 4], [-14, 5]].forEach(([z, n]) => stack(-15.4, z, n, true));
  [[21, 2], [8.4, 3], [-4.2, 2], [-16.8, 3], [-29.4, 4], [-42, 2]].forEach(([z, n]) => stack(14.2, z, n, true));
  [[6, 4], [-8, 4], [-22, 5]].forEach(([z, n]) => stack(17.1, z, n, true));
  stack(3, -34, 1, false); stack(6.8, -52, 3, false); stack(-7, -58, 2, false);
  const plain = (c, b, kind = 1, tone = [0.03, 0.032, 0.035], q = [0, 0, 0, 1]) => boxes.push({ c, b, q, kind, tone });
  // light masts
  for (const [x, z, h] of [[-22.5, -30, 21.5], [27, -36, 20], [11, -78, 21]]) { plain([x, h / 2, z], [0.13, h / 2, 0.13]); plain([x, h, z], [1.5, 0.08, 0.1]); for (const s of [-1.1, -0.37, 0.37, 1.1]) plain([x + s, h - 0.2, z + 0.12], [0.24, 0.12, 0.05], 2, [1, 0.86, 0.66]); }
  // ship-to-shore cranes on the quay
  for (const [x, z, s, m] of [[-88, -205, 1.35, -1], [66, -180, 1.3, 1], [128, -270, 1.4, 1]]) { const B = (c, b, q) => plain([x + c[0] * s * m, c[1] * s, z + c[2]], V.mul(b, s), 1, [0.03, 0.03, 0.034], q), tilt = (a) => Q.axis([0, 0, 1], a * m);
    for (const u of [-9, 9]) for (const w of [-8, 8]) B([u, 19, w], [0.8, 19, 0.8]); for (const w of [-8, 8]) { B([0, 12, w], [9, 0.7, 0.6]); B([0, 37, w], [9, 0.8, 0.6]); } B([-1, 38.5, 0], [21, 1.2, 1.6]); B([38, 51, 0], [22, 0.9, 1.4], tilt(0.62)); B([9, 50, 0], [0.8, 13, 0.8], tilt(0.12)); B([22, 60, 0], [15, 0.22, 0.22], tilt(0.18)); B([-7, 50, 0], [0.22, 19, 0.22], tilt(-0.9)); B([-14, 41, 0], [4, 2, 3]); plain([x + 7.5 * s * m, 63.6 * s, z], [0.5, 0.5, 0.5], 3, [1, 0.05, 0.02]); }
  return { boxes, occ };
}

const FLOATS = 20;
function pack(list) { const a = new Float32Array(list.length * FLOATS); list.forEach((o, i) => { const X = Q.rot(o.q, [1, 0, 0]), Y = Q.rot(o.q, [0, 1, 0]), Z = Q.rot(o.q, [0, 0, 1]); a.set([...o.c, o.kind, ...o.b, i, ...X, o.tone[0], ...Y, o.tone[1], ...Z, o.tone[2]], i * FLOATS); }); return a; }

const shader = (vol, U) => /* wgsl */`
#include <view>
#include <materials>
${envWGSL(2, 0)}
${vol.wgsl({ group: 1 })}
${Fireball.coneWgsl(0, 4)}
${U.wgsl}
struct Box { c: vec3f, kind: f32, b: vec3f, id: f32, x: vec4f, y: vec4f, z: vec4f }
@group(0) @binding(0) var<uniform> view: View; @group(0) @binding(1) var<uniform> yard: Yard;
@group(0) @binding(2) var<storage, read> boxes: array<Box>; @group(0) @binding(3) var<storage, read> fireInfo: FireInfo;
struct Hit { t: f32, i: i32, n: vec3f }
fn slab(k: i32, o: vec3f, d: vec3f) -> vec4f { let ro = o - boxes[k].c; let m = mat3x3f(boxes[k].x.xyz, boxes[k].y.xyz, boxes[k].z.xyz); let q = ro * m; let e0 = d * m; let e = select(e0, vec3f(1e-7), abs(e0) < vec3f(1e-7)); let s = abs(boxes[k].b / e); let c = -q / e; let a = c - s; let b = c + s; let n = max(a.x, max(a.y, a.z)); let f = min(b.x, min(b.y, b.z)); if (n > f || f < 0.0) { return vec4f(1e9, 0.0, 0.0, 0.0); } return vec4f(n, -sign(e) * step(vec3f(n), a)); }
fn trace(o: vec3f, d: vec3f, tMax: f32) -> Hit { var h = Hit(tMax, -1, vec3f(0.0)); for (var i = 0; i < i32(yard.count); i++) { let s = slab(i, o, d); if (s.x > 1e-3 && s.x < h.t) { h = Hit(s.x, i, s.yzw); } } return h; }
fn occluded(o: vec3f, d: vec3f, tMax: f32) -> bool { for (var i = i32(yard.count); i < i32(yard.count + yard.occluders); i++) { let s = slab(i, o, d); if (s.x > 0.02 && s.x < tMax) { return true; } } return false; }
// Irradiance from the fire: stratified cones over the solid angle of the burning cloud, shadowed by the stacks.
fn fireIrradiance(p: vec3f, n: vec3f, num: i32, s: ptr<function, u32>) -> vec3f { let to = fireInfo.centre - p; let D = length(to); let sn = min(fireInfo.radius / D, 1.0); let cm = sqrt(1.0 - sn * sn); let om = TAU * (1.0 - cm); let f = onb(to / D); let tn = 0.6 * sqrt(om / f32(num) / PI); var E = vec3f(0.0); let r0 = rand(s);
  for (var i = 0; i < num; i++) { let z = mix(cm, 1.0, (f32(i) + rand(s)) / f32(num)); let a = TAU * fract(r0 + 0.618034 * f32(i)); let r = sqrt(max(1.0 - z * z, 0.0)); let d = f * vec3f(r * cos(a), r * sin(a), z); let c = dot(n, d); if (c <= 0.0) { continue; } if (occluded(p + n * 0.03, d, D)) { continue; } E += fireCone(p + n * 0.03, d, tn, 1e9).rgb * c; }
  return E * om / f32(num); }
fn skyDiffuse(p: vec3f, n: vec3f) -> vec3f { // the lane is a canyon: walls hide the lower sky
  let lane = mix(0.45, 1.0, smoothstep(0.0, 9.0, p.y)); return envDiffuse(normalize(n + vec3f(0.0, 0.35, 0.0))) * lane; }
struct Mat { al: vec3f, n: vec3f, ro: f32, ao: f32, em: vec3f }
fn glyph(u: vec2f, id: f32) -> f32 { let c = floor(u); let f = fract(u); let h = hash33(vec3i(vec2i(c), i32(id))); let q = floor(f * vec2f(4.0, 6.0)); let on = hash33(vec3i(vec2i(q) + vec2i(c) * 9, i32(id) + 3)).x; return step(0.42, on) * step(q.x, 2.5) * step(0.5, q.y) * step(0.08, h.x); }
fn boxMaterial(k: i32, p: vec3f, nl: vec3f, fp: f32) -> Mat {
  let B = boxes[k]; let q = (p - B.c) * mat3x3f(B.x.xyz, B.y.xyz, B.z.xyz); let tone = vec3f(B.x.w, B.y.w, B.z.w); var m = Mat(tone, nl, 0.6, 1.0, vec3f(0.0)); let kind = i32(B.kind);
  if (kind == 2) { m.em = tone * yard.lamps; m.al = vec3f(0.0); }
  else if (kind == 3) { m.em = tone * yard.lamps * 0.5; m.al = vec3f(0.0); }
  else if (kind == 0) {
    let seed = q + B.id * 13.7; let side = abs(nl.z) > 0.5; let top = abs(nl.y) > 0.5; let u = select(q.z, q.x, side || top); let v = select(q.y, q.z, top); let hu = select(B.b.z, B.b.x, side || top); let hv = select(B.b.y, B.b.z, top); let eu = hu - abs(u); let ev = hv - abs(v); let frame = 1.0 - smoothstep(0.0, 0.02 + fp, min(eu - 0.13, ev - select(0.13, 0.08, v > 0.0))); var ud = vec3f(1.0, 0.0, 0.0); if (!(side || top)) { ud = vec3f(0.0, 0.0, 1.0); }
    var slope = 0.0; var cav = 1.0;
    if (side || top) { let per = select(0.278, 0.56, top); let f = fract(u / per); let keep = 1.0 - smoothstep(0.15, 0.5, fp / per); let e = 0.05 + fp / per; slope = (smoothstep(0.0, e, f) - smoothstep(0.24, 0.24 + e, f) - smoothstep(0.5, 0.5 + e, f) + smoothstep(0.74, 0.74 + e, f)) * 0.62 * keep; cav = mix(1.0, 0.72, smoothstep(0.24, 0.3, f) * (1.0 - smoothstep(0.7, 0.76, f)) * keep); }
    else { let w = abs(abs(u) - 0.58); let bar = abs(w - 0.27); let k2 = 1.0 - smoothstep(0.024, 0.03 + fp, bar); slope = clamp((w - 0.27) / 0.026, -1.0, 1.0) * k2 * sign(abs(u) - 0.58) * sign(u); cav = 1.0 - 0.85 * (1.0 - smoothstep(0.004, 0.012 + fp, abs(u))) - 0.45 * (1.0 - smoothstep(0.03, 0.09, bar)) * (1.0 - k2); let hinge = step(abs(fract(v * 1.6) - 0.5), 0.05) * step(eu, 0.24); cav *= 1.0 - 0.4 * hinge; }
    slope *= 1.0 - frame; cav = mix(cav, 1.0, frame); cav *= 1.0 - 0.75 * (1.0 - smoothstep(0.0, 0.05 + fp, abs(min(eu - 0.13, ev - 0.12)))) * 0.6;
    m.n = normalize(nl + ud * slope); m.ao = cav * smoothstep(-0.05, 0.12, min(eu, ev) + 0.03);
    let grime = fbm(seed * vec3f(0.9, 0.5, 0.9), 5); let run = fbm(vec3f(seed.x * 5.0, q.y * 0.35 + B.id, seed.z * 5.0), 4); let rust = smoothstep(0.14, 0.3, 0.6 * grime + 0.55 * run + 0.14 * (1.0 - smoothstep(0.0, 0.35, min(eu, ev))));
    m.al = tone * (0.85 + 0.5 * grime) * (0.8 + 0.35 * smoothstep(-0.3, 0.3, run)); let L = dot(m.al, vec3f(0.33)); if (side && fp < 0.12) { let g = glyph(vec2f((hu - 0.5 - u * sign(nl.z)) / 0.13, (v - 0.86) / 0.2), B.id) * step(abs(v - 0.96), 0.1) * step(hu - 2.1, u * sign(nl.z)) * step(u * sign(nl.z), hu - 0.5); m.al = mix(m.al, vec3f(0.4) * step(L, 0.12), 0.8 * g); }
    m.al = mix(m.al, vec3f(0.085, 0.036, 0.018) * (0.7 + grime), rust * 0.85); m.al *= mix(0.45, 1.0, smoothstep(-hv, -hv + 0.6, q.y + 0.25 * grime)); m.ro = mix(0.34 + 0.15 * grime, 0.75, rust); }
  m.n = boxes[k].x.xyz * m.n.x + boxes[k].y.xyz * m.n.y + boxes[k].z.xyz * m.n.z; return m; }
fn glossy(p: vec3f, v: vec3f, m: Mat, f0: f32) -> vec3f { let r = reflect(-v, m.n); let F = f0 + (1.0 - f0) * pow(1.0 - max(dot(m.n, v), 0.0), 5.0) * (1.0 - m.ro * 0.7); let a = m.ro * m.ro; var c = fireCone(p + m.n * 0.05, r, a * 0.9 + 0.02, 1e9); if (occluded(p + m.n * 0.05, r, 60.0)) { c = vec4f(0.0, 0.0, 0.0, 0.25); } return F * (c.rgb + c.a * envSample(r, envLod(m.ro)) * mix(0.4, 1.0, smoothstep(0.0, 9.0, p.y))) * m.ao; }
fn shadeBox(h: Hit, o: vec3f, d: vec3f, num: i32, fp: f32, s: ptr<function, u32>) -> vec3f { let p = o + d * h.t; let m = boxMaterial(h.i, p, h.n, fp); if (m.em.r > 0.0) { return m.em; } let k = i32(boxes[h.i].kind); var c = m.al * (skyDiffuse(p, m.n) + fireIrradiance(p, m.n, num, s) / PI) * m.ao; if (k != 1) { c += glossy(p, -d, m, 0.04); } return c; }
// Aerial haze: dusk mist, plus fire light scattered by it (closed-form integral of a point source along the ray).
fn haze(c: vec3f, o: vec3f, d: vec3f, t: f32) -> vec3f { let T = exp(-t * yard.mist * exp(-max(d.y, 0.0) * min(t, 300.0) * 0.012)); let to = fireInfo.centre - o; let b = dot(to, d); let h = sqrt(max(dot(to, to) - b * b, 0.0) + 0.25 * fireInfo.radius * fireInfo.radius); let glow = fireInfo.intensity * yard.mist * 0.0796 / h * (atan((min(t, 400.0) - b) / h) + atan(b / h)); let e = normalize(vec3f(d.x, 0.06, d.z)); return c * T + envSample(e, 4.0) * (1.0 - T) * 0.8 + glow * yard.airlight; }
struct Out { @location(0) c: vec4f, @location(1) d: vec4f }
@fragment fn fs(in: FsIn) -> Out {
  var s = seedPixel(vec2u(in.pos.xy), view.seed); let r = cameraRay(view, in.uv, rand2(&s)); let px = 2.0 * view.tanHalfFov / view.resolution.y;
  let tg = select(1e9, -r.o.y / r.d.y, r.d.y < -1e-5); var t = min(tg, 900.0); let h = trace(r.o, r.d, t); var c: vec3f;
  if (h.i >= 0) { t = h.t; let nw = boxes[h.i].x.xyz * h.n.x + boxes[h.i].y.xyz * h.n.y + boxes[h.i].z.xyz * h.n.z; c = shadeBox(h, r.o, r.d, 4, t * px / max(abs(dot(nw, r.d)), 0.12), &s); }
  else if (tg < 900.0) {
    let p = r.o + r.d * tg; let fp = matFootprint(tg, px, -r.d.y); let dc = p.xz; let scorch = smoothstep(9.0, 2.5, length(dc) + 4.0 * fbm(p * 0.6, 4)) * smoothstep(0.0, 0.3, yard.time);
    let pool = smoothstep(-0.25, 0.42, fbm(vec3f(p.x * 0.10, 3.0, p.z * 0.16), 4)); var g = matAsphalt(p, vec3f(0.0, 1.0, 0.0), fp, mix(0.42, 0.86, pool) * yard.wet * (1.0 - 0.45 * scorch));
    let wear = smoothstep(-0.35, 0.1, fbm(p * 2.3, 5)); let line = max(smoothstep(0.09 + fp, 0.08, abs(abs(p.x + 0.4) - 5.2)), smoothstep(0.075 + fp, 0.065, abs(p.x + 0.4)) * step(fract(p.z / 6.0), 0.5)); g.albedo = mix(g.albedo, vec3f(0.34, 0.25, 0.06), line * wear * 0.8) * (1.0 - 0.75 * scorch);
    // shock front rippling the standing water
    let q = length(dc); let w = q - 340.0 * yard.time; let ring = exp(-yard.time * 2.5) * exp(-tg * 0.02) * sin(q * 9.0 - yard.time * 30.0) * smoothstep(0.0, -4.0, w) * 0.02; g.normal = normalize(g.normal + vec3f(dc.x, 0.0, dc.y) / max(q, 0.1) * ring);
    let occ = skyDiffuse(p, g.normal); c = g.albedo * (occ + fireIrradiance(p, g.normal, 4, &s) / PI) * g.ao;
    let v = -r.d; let a = g.rough * g.rough; let u = rand2(&s); let mn = normalize(g.normal + vec3f(cos(TAU * u.x), 0.0, sin(TAU * u.x)) * a * 0.35 * sqrt(u.y)); var rd = reflect(r.d, mn); rd.y = abs(rd.y) + 1e-3; rd = normalize(rd); let F = g.f0 + (1.0 - g.f0) * pow(1.0 - max(dot(g.normal, v), 0.0), 5.0) * (1.0 - 0.75 * g.rough);
    let rh = trace(p, rd, 400.0); var back: vec3f; if (rh.i >= 0) { back = shadeBox(rh, p, rd, 1, 0.03 + (tg + rh.t) * px * 2.0, &s); } else { back = envSample(rd, envLod(g.rough)); }
    if (g.rough < 0.12 && tg < 120.0) { let vh = volumeMarch(p, rd, 0.0, rh.t, rand(&s)); back = vh.radiance + vh.transmittance * back; } else { let vh = fireCone(p, rd, a * 0.8 + 0.01, rh.t); back = vh.rgb + vh.a * back; }
    c += min(back, vec3f(60.0)) * F * g.ao;
  } else { c = envSample(r.d, 0.3); t = 900.0; }
  return Out(vec4f(haze(c, r.o, r.d, t), 1.0), vec4f(0.0, 0.0, 0.0, select(t, 1e5, t >= 900.0))); }`;

export class Yard {
  constructor(gpu, { fireball, seed = 1, sky = 2048 }) {
    const set = buildYard(seed); this.gpu = gpu; this.fireball = fireball; this.base = set.boxes; this.occ = set.occ; this.movers = [];
    const P = PRESETS.blueHour; this.env = createEnvironment(gpu, { ...P, gain: 27, sky: { ...P.sky, sunElevation: -3.7, sunAzimuth: 172 }, clouds: { ...P.clouds, coverage: 0.66, density: 9, type: 0.1, cirrus: 1, offset: [31, 14] } }, { tint: [0.7, 1, 1.05], size: [sky * 2, sky], width: sky, sun: false });
    this.boxes = gpu.buffer(4 * FLOATS * (set.boxes.length + set.occ.length + 8)); this.write([]);
    this.U = gpu.uniforms('Yard', { count: 'f32', occluders: 'f32', time: 'f32', wet: 'f32', mist: 'f32', airlight: 'f32', lamps: 'f32' });
    this.draw = gpu.screen({ label: 'yard', targets: ['rgba16float', 'rgba16float'], code: shader(fireball.vol, this.U) });
  }
  /** Moving boxes (same record as the set): uploaded before the next flush. */
  write(movers) { const all = [...this.base, ...movers, ...this.occ, ...movers]; this.count = this.base.length + movers.length; this.occluders = this.occ.length + movers.length; this.gpu.write(this.boxes, pack(all)); }
  render({ view, target, distance, time, wet = 1, mist = 0.004, airlight = 1, lamps = 7 }) { this.U.set({ count: this.count, occluders: this.occluders, time, wet, mist, airlight, lamps }); this.draw.full({ view, yard: this.U, boxes: this.boxes, ...this.fireball.coneBinds, ...this.fireball.vol.binds, ...this.env.binds }, [target, distance]); }
  destroy() { this.env.destroy(); this.boxes.destroy(); this.U.destroy(); }
}
export { C20 };
