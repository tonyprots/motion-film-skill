/**
 * cabin.js — a bright orbital module with a cupola, path traced once into environment maps around the point where the water floats.
 *   env.sharp : equirect rgba16float with mips (linear HDR, metres to the wall in alpha), what the water refracts and reflects
 *   env.soft(angle) : the same view convolved with a lens disc, i.e. a noise-free out-of-focus background
 * Scene: a round pane and six side panes over the day side of Earth, white racks, hand rails, cable looms, stowage bags, soft light panels, a lit tunnel aft.
 * `gold` 0..1 moves the outside from blue noon to low golden sun; `down` points at the Earth's centre, `glint` at the sun's reflection on the sea.
 * Needs core/gpu.js, core/math.js and the chunks hash, noise, sampling, sdf, color, pbr.
 */
import { V } from '../../core/math.js';
export const CABIN = { lo: [-1.05, -1.0, -1.45], hi: [1.05, 1.0, 2.9], window: { center: [0, 0, -1.6], radius: 0.355 } };
const f = (x) => (Number.isInteger(x) ? x + '.0' : String(x)), v3 = (a) => `vec3f(${a.map(f).join(', ')})`;

/** Where a ray leaves the cabin, seen from the map centre. Cheap parallax for off-centre rays. */
export const cabinLookup = /* wgsl */`
const CAB_LO = ${v3(CABIN.lo)}; const CAB_HI = ${v3(CABIN.hi)};
fn cabinDir(o: vec3f, d: vec3f) -> vec3f { let i = 1.0 / select(d, vec3f(1e-6), abs(d) < vec3f(1e-6)); let t = max((CAB_LO - o) * i, (CAB_HI - o) * i); return normalize(o + d * max(min(t.x, min(t.y, t.z)), 0.0)); }
fn envUV(d: vec3f) -> vec2f { return vec2f(atan2(d.z, d.x) * 0.15915494 + 0.5, acos(clamp(d.y, -1.0, 1.0)) * 0.31830989); }
// Bicubic lookup for magnified, blurred maps
fn envSmooth(t: texture_2d<f32>, smp: sampler, d: vec3f) -> vec3f {
  let n = vec2f(textureDimensions(t)); let p = envUV(d) * n - 0.5; let i = floor(p); let f = p - i; let g = 1.0 - f; let w0 = g * g * g / 6.0; let w1 = 2.0 / 3.0 - 0.5 * f * f * (2.0 - f); let w3 = f * f * f / 6.0; let w2 = 1.0 - w0 - w1 - w3;
  let a = w0 + w1; let b = w2 + w3; let u = (i - 0.5 + w1 / a) / n; let v = (i + 1.5 + w3 / b) / n;
  return a.y * (a.x * textureSampleLevel(t, smp, u, 0.0).rgb + b.x * textureSampleLevel(t, smp, vec2f(v.x, u.y), 0.0).rgb) + b.y * (a.x * textureSampleLevel(t, smp, vec2f(u.x, v.y), 0.0).rgb + b.x * textureSampleLevel(t, smp, v, 0.0).rgb);
}
`;

const scene = /* wgsl */`
const WIN = ${v3(CABIN.window.center)}; const WR = ${f(CABIN.window.radius)};
struct Lamp { c: vec3f, k: f32, u: vec3f, v: vec3f, n: vec3f }
const NL = 5; const FILL = 1.4; // the panes light the room this much harder than they look: an exposure cheat every film set uses
fn lamp(i: i32) -> Lamp {
  switch (i) {
    case 0: { return Lamp(vec3f(-0.45, 0.955, -0.35), 34.0, vec3f(0.05, 0.0, 0.0), vec3f(0.0, 0.0, 0.42), vec3f(0.0, -1.0, 0.0)); }
    case 1: { return Lamp(vec3f(-0.93, -0.3, -0.62), 6.0, vec3f(0.0, 0.03, 0.0), vec3f(0.0, 0.0, 0.055), vec3f(1.0, 0.0, 0.0)); }
    case 2: { return Lamp(vec3f(0.45, 0.955, 1.3), 30.0, vec3f(0.05, 0.0, 0.0), vec3f(0.0, 0.0, 0.5), vec3f(0.0, -1.0, 0.0)); }
    case 3: { return Lamp(vec3f(0.95, 0.35, 0.75), 26.0, vec3f(0.0, 0.05, 0.0), vec3f(0.0, 0.0, 0.3), vec3f(-1.0, 0.0, 0.0)); }
    default: { return Lamp(vec3f(0.0, 0.0, 2.86), 1.6, vec3f(0.55, 0.0, 0.0), vec3f(0.0, 0.55, 0.0), vec3f(0.0, 0.0, -1.0)); }
  }
}
fn lampColor(i: i32) -> vec3f { return blackbody(select(6500.0, 3000.0, i == 1)); }

/* ---- Earth from 420 km, day side ---- */
fn cloudField(q: vec3f, warp: vec3f) -> f32 {
  let front = 0.5 + 0.95 * fbm(q * 0.9 + warp * 1.5, 5); let cells = 0.5 + 0.9 * fbm(q * 7.0 + warp * 4.0, 6);
  return clamp(smoothstep(0.42, 0.78, front) * smoothstep(0.05, 0.6, cells) + 0.75 * smoothstep(0.55, 0.85, cells) * smoothstep(0.2, 0.5, front), 0.0, 1.0);
}
fn earth(d: vec3f) -> vec3f {
  let gold = c.gold; let gd = c.glint; let e = c.down * 1.066; let b = dot(d, e); let h2 = dot(e, e) - b * b; let air = vec3f(0.18, 0.42, 1.0);
  if (b < 0.0 || h2 > 1.0) { let h = max(sqrt(max(h2, 0.0)) - 1.0, 0.0); return select(vec3f(0.0), 1.5 * air * exp(-h * 260.0) + 0.35 * air * exp(-h * 90.0), b > 0.0); }
  // the sun sits where it glints off the sea in a chosen direction
  let gb = dot(gd, e); let gn = normalize(gd * (gb - sqrt(1.0 - dot(e, e) + gb * gb)) - e); let sun = reflect(gd, gn);
  let t = b - sqrt(1.0 - h2); let n = normalize(d * t - e); let mu = max(dot(n, -d), 0.02);
  let q = n * 16.0 + vec3f(3.1, 1.7, 5.2); let warp = vec3f(fbm(q * 0.8, 4), fbm(q * 0.8 + 9.0, 4), fbm(q * 0.8 + 21.0, 4));
  let cloud = cloudField(q, warp); let shade = clamp(1.0 - 0.9 * (cloudField(q + sun * 0.03, warp) - cloud), 0.55, 1.25);
  let sea = mix(vec3f(0.012, 0.085, 0.24), vec3f(0.02, 0.21, 0.34), smoothstep(-0.25, 0.35, fbm(q * 0.6 + 4.0, 5)));
  let sl = max(dot(n, sun), 0.0); let glint = pow(max(dot(n, normalize(sun - d)), 0.0), mix(160.0, 110.0, gold));
  let haze = 1.0 - exp(-0.075 / mu); let ray = mix(vec3f(1.0), vec3f(1.35, 0.78, 0.36), gold); let lit = ray * mix(sea + mix(vec3f(1.5, 1.35, 1.1), vec3f(3.6, 3.0, 2.2), gold) * glint, vec3f(0.98, 1.0, 1.03) * shade, cloud) * sl;
  return 1.35 * mix(lit, mix(air * 0.85, vec3f(0.62, 0.40, 0.30), gold * 0.7) * sl, haze);
}

/* ---- geometry ---- */
// Panel layout on a wall: (a, b) are wall coordinates. Returns relief height (m).
struct Panel { h: f32, id: vec2i, q: vec2f, half: vec2f, kind: f32 }
fn panel(a: vec2f, seed: i32) -> Panel {
  var pitch = vec2f(0.53, 0.49); var id = vec2i(floor(a / pitch)); var q = a - (vec2f(id) + 0.5) * pitch; let h0 = hash21(id * 3 + seed);
  if (h0 > 0.55) { let s = select(-1.0, 1.0, q.y > 0.0); q.y -= s * pitch.y * 0.25; pitch.y *= 0.5; id = id * 7 + vec2i(0, i32(s)); }
  if (h0 < 0.3) { let s = select(-1.0, 1.0, q.x > 0.0); q.x -= s * pitch.x * 0.25; pitch.x *= 0.5; id = id * 5 + vec2i(i32(s), 0); }
  let hf = pitch * 0.5 - 0.006; let e = min(hf.x - abs(q.x), hf.y - abs(q.y)); let k = hash21(id + seed * 5);
  var h = smoothstep(0.0, 0.009, e) * (0.012 + 0.018 * hash21(id + 91));
  if (k < 0.24) { let s = step(abs(q.x), hf.x - 0.03) * step(abs(q.y), hf.y - 0.03); h -= s * 0.012 * smoothstep(-0.2, 0.4, sin(q.y * 420.0)); }
  else if (k < 0.5) { let i = min(hf.x - 0.022 - abs(q.x), hf.y - 0.022 - abs(q.y)); h -= 0.006 * smoothstep(0.004, 0.0, abs(i)); }
  else if (k < 0.72) { let c = abs(q) - vec2f(hf.x * 0.55, 0.012); h += 0.012 * smoothstep(0.004, 0.0, max(c.x, c.y)); }
  let sc = abs(abs(q) - (hf - 0.016)); h += 0.003 * smoothstep(0.006, 0.004, length(sc));
  return Panel(h, id, q, hf, k);
}
fn pouch(p: vec3f, b: vec3f, s: f32) -> f32 { let q = p / b; let puff = 0.35 * b.z * (1.0 - min(dot(q.xy, q.xy), 1.0)); return (sdRoundBox(p, b - 0.03, 0.03) - puff + 0.004 * sin(p.x * 60.0 + s + 3.0 * sin(p.y * 31.0)) * sin(p.y * 47.0)) * 0.7; }
fn rail(p: vec3f, len: f32) -> f32 { let q = vec3f(p.x, p.y, abs(p.z)); let e = len - 0.03; return min(sdCapsule(q, vec3f(0.0, 0.055, 0.0), vec3f(0.0, 0.055, e), 0.011), sdCapsule(q, vec3f(0.0, 0.055, e), vec3f(0.0, 0.0, len), 0.011)); }
fn cable(p: vec3f, a: vec3f, b: vec3f, sag: f32, r: f32, ph: f32) -> f32 { let ab = b - a; let t = clamp(dot(p - a, ab) / dot(ab, ab), 0.0, 1.0); let c = a + ab * t + vec3f(sin(t * 9.0 + ph) * 0.025, -sag * 4.0 * t * (1.0 - t), cos(t * 7.0 + ph) * 0.02); return (length(p - c) - r) * 0.75; }
fn un(a: vec2f, b: vec2f) -> vec2f { return select(b, a, a.x < b.x); }
/* The cupola: a hexagonal frustum. Coordinates of one sixth: s up the slope, b across, slant = height above the pane plane, hole > 0 inside the opening. */
const Z0 = -1.15; const Z1 = -1.6; const A0 = 0.85; const SLOPE = vec2f(-0.6909, -0.7230); const SLEN = 0.6224;
struct Cup { s: f32, b: f32, slant: f32, hole: f32, wd: f32 }
fn corner(a: f32, b: f32, r: f32) -> f32 { return select(min(a, b), r - length(vec2f(r) - vec2f(a, b)), a < r && b < r); }
fn cupola(p: vec3f) -> Cup {
  let k = round(atan2(p.y, p.x) * 6.0 / TAU) * TAU / 6.0; let a = p.x * cos(k) + p.y * sin(k); let b = -p.x * sin(k) + p.y * cos(k);
  let q = vec2f(a - A0, p.z - Z0); let s = dot(q, SLOPE); let side = ((A0 + SLOPE.x * s) * 0.57735 - 0.05 - abs(b)) * 0.93;
  return Cup(s, b, dot(q, vec2f(SLOPE.y, -SLOPE.x)), min(corner(s - 0.06, side, 0.05), corner(SLEN - 0.05 - s, side, 0.05)), length(p.xy));
}
fn outside(p: vec3f) -> bool { if (p.z > Z0 - 0.02) { return false; } return p.z < Z1 - 0.06 || cupola(p).slant < -0.06; }
fn scene(p: vec3f) -> vec2f {
  // walls (material 1), chamfered corners
  let dx = 1.05 - abs(p.x); let dy = 1.0 - abs(p.y); let sx = select(0, 40, p.x > 0.0); let sy = select(80, 120, p.y > 0.0);
  var r = vec2f(dx - 0.05, 1.0);
  if (dx < 0.12) { r.x = (dx - panel(vec2f(p.z, p.y + 0.245), sx).h) * 0.6; }
  var w = dy - 0.05; if (dy < 0.12) { w = (dy - panel(vec2f(p.z + 0.1, p.x), sy).h) * 0.6; } r = un(r, vec2f(w, 1.0));
  r = un(r, vec2f((dx + dy - 0.2) * 0.7071, 2.0));
  // cupola: end wall minus the frustum minus the panes
  if (p.z > Z0 + 0.12) { r = un(r, vec2f(p.z - Z0 - 0.05, 11.0)); } else {
    let c = cupola(p); w = max(max(p.z - Z0, min(p.z - Z1, c.slant)), max(WR - c.wd, c.hole)); r = un(r, vec2f(w * 0.8, 11.0));
      r = un(r, vec2f(max(abs(c.hole + 0.02) - 0.013, abs(c.slant) - 0.011) * 0.8, 3.0)); r = un(r, vec2f(length(vec2f(c.hole + 0.002, c.slant + 0.035)) - 0.010, 5.0));
      let bs = clamp(round((c.s - 0.03) / 0.08), 1.0, 6.0) * 0.08 + 0.03; let bb = (A0 + SLOPE.x * bs) * 0.57735 - 0.05 + 0.021; r = un(r, vec2f(length(vec3f(c.s - bs, abs(c.b) - bb, c.slant - 0.012)) - 0.0075, 4.0));
      let ring = max(abs(c.wd - WR - 0.024) - 0.018, abs(p.z - Z1) - 0.013); r = un(r, vec2f(ring - 0.004, 3.0)); r = un(r, vec2f(length(vec2f(c.wd - WR - 0.002, p.z - Z1 + 0.03)) - 0.011, 5.0));
      let a = atan2(p.y, p.x); let ba = (fract(a * 24.0 / TAU) - 0.5) * TAU / 24.0; r = un(r, vec2f(length(vec3f(c.wd * cos(ba) - WR - 0.024, c.wd * sin(ba), p.z - Z1 - 0.018)) - 0.0075, 4.0));
  }
  // far hatch
  let hd = length(p.xy); w = 2.9 - p.z; w = max(w, 0.62 - hd); r = un(r, vec2f(w, 2.0)); r = un(r, vec2f(length(vec2f(hd - 0.65, p.z - 2.88)) - 0.045, 3.0));
  // hand rails (yellow-blue anodised)
  r = un(r, vec2f(rail(vec3f(p.y + 0.52, p.x + 1.02, p.z + 0.62), 0.34), 6.0)); r = un(r, vec2f(rail(vec3f(p.y - 0.5, 1.02 - p.x, p.z + 0.75), 0.3), 6.0));
  r = un(r, vec2f(rail(vec3f(p.y + 0.5, 1.02 - p.x, p.z - 1.1), 0.34), 6.0)); r = un(r, vec2f(rail(vec3f(p.x - 0.25, p.y + 0.97, p.z - 0.2), 0.36), 6.0));
  r = un(r, vec2f(rail(vec3f(p.x + 0.3, 0.97 - p.y, p.z - 0.6), 0.36), 6.0));
  // looms
  for (var i = 0; i < 4; i++) { let k = f32(i); r = un(r, vec2f(cable(p, vec3f(-0.95, 0.72 + 0.03 * k, -1.13), vec3f(-0.97, 0.6 + 0.05 * k, 1.2), 0.05 + 0.03 * k, 0.008 + 0.003 * hash11(u32(i)), k * 1.7), 7.0 + f32(i & 1))); }
   r = un(r, vec2f(cable(p, vec3f(0.96, -0.75, -1.13), vec3f(0.96, -0.2, 0.9), 0.12, 0.012, 4.0), 8.0));
  // stowage bags strapped to the walls
  r = un(r, vec2f(pouch((p - vec3f(0.92, 0.12, 0.15)).zyx, vec3f(0.26, 0.21, 0.13), 2.0), 9.0));
  r = un(r, vec2f(pouch((p - vec3f(-0.93, 0.28, 0.35)).zyx, vec3f(0.3, 0.2, 0.12), 5.0), 9.0)); r = un(r, vec2f(pouch((p - vec3f(-0.35, -0.9, 0.2)).xzy, vec3f(0.24, 0.3, 0.11), 3.0), 9.0));
  // laptop on an arm
  let lp = (rotAxis(p - vec3f(-0.7, -0.22, -0.42), normalize(vec3f(0.15, 1.0, 0.0)), -0.95)); r = un(r, vec2f(sdRoundBox(lp, vec3f(0.17, 0.115, 0.008), 0.006), 10.0)); r = un(r, vec2f(sdCapsule(p, vec3f(-0.73, -0.24, -0.45), vec3f(-1.0, -0.5, -0.6), 0.012), 4.0));
  // lamps
  for (var i = 0; i < 4; i++) { let l = lamp(i); let q = p - l.c; let hb = abs(l.u) + abs(l.v) + abs(l.n) * 0.012; r = un(r, vec2f(sdRoundBox(q + l.n * 0.014, hb + 0.012 * (1.0 - abs(l.n)), 0.004), 4.0)); r = un(r, vec2f(sdBox(q + l.n * 0.008, hb), 20.0 + f32(i))); }
  return r;
}
fn sceneN(p: vec3f) -> vec3f { let e = vec2f(1.0, -1.0) * 0.0012; return normalize(e.xyy * scene(p + e.xyy).x + e.yyx * scene(p + e.yyx).x + e.yxy * scene(p + e.yxy).x + e.xxx * scene(p + e.xxx).x); }
struct Hit { t: f32, m: f32, sky: bool }
fn march(o: vec3f, d: vec3f, tmax: f32) -> Hit {
  var t = 0.004; for (var i = 0; i < 160; i++) { let p = o + d * t; if (outside(p)) { return Hit(t, 0.0, true); } if (p.z > 2.95) { return Hit(t, 24.0, false); } let r = scene(p); if (r.x < 0.0006 + 0.0004 * t) { return Hit(t, r.y, false); } t += r.x; if (t > tmax) { break; } }
  return Hit(tmax, -1.0, false);
}
// What shows through the far hatch: the neighbouring module, ray-cast analytically as a ribbed white tube with three light strips.
fn nextModule(q: vec2f) -> vec3f {
  let r = max(length(q), 1e-3); let z = min(2.9 * 0.62 / r, 7.6); let a = atan2(q.y, q.x); let w = r / 0.2366;
  if (z >= 7.6) { return mix(vec3f(0.35, 0.33, 0.30), vec3f(0.9, 1.5, 2.6), smoothstep(0.62, 0.56, w)); }
  let rib = smoothstep(0.05, 0.09, abs(fract(z * 1.6) - 0.5)); let bay = hash21(vec2i(i32(z * 1.6 + 0.5), i32(floor(a * 12.0 / TAU))));
  let strip = smoothstep(0.17, 0.14, abs(abs(a - 1.5708) - 0.75)) * step(0.16, fract(z * 0.8)); let seam = smoothstep(0.01, 0.03, abs(fract(a * 12.0 / TAU) - 0.5) * 0.52);
  return vec3f(1.0, 0.86, 0.68) * 0.75 * (0.6 + 0.6 * bay) * (0.35 + 0.65 * rib) * (0.5 + 0.5 * seam) + vec3f(3.6, 3.0, 2.2) * strip * rib;
}
struct Mat { a: vec3f, rough: f32, metal: f32, e: vec3f }
fn material(p: vec3f, n: vec3f, m: f32) -> Mat {
  let wear = 0.5 + 0.8 * fbm(p * 7.0, 4); var o = Mat(vec3f(0.5), 0.6, 0.0, vec3f(0.0)); let k = i32(m + 0.5);
  if (k == 1) {
    let dx = 1.05 - abs(p.x); let dy = 1.0 - abs(p.y); var P: Panel; var seed = 200;
    if (dx < dy && dx < p.z - Z0) { seed = select(0, 40, p.x > 0.0); P = panel(vec2f(p.z, p.y + 0.245), seed); } else if (dy < p.z - Z0) { seed = select(80, 120, p.y > 0.0); P = panel(vec2f(p.z + 0.1, p.x), seed); } else { P = panel(p.xy + vec2f(0.12, 0.2), 200); }
    let h = hash33(vec3i(P.id, seed)); o.a = mix(vec3f(0.86, 0.86, 0.84), vec3f(0.70, 0.74, 0.78), h.x) * (0.8 + 0.25 * wear); o.rough = 0.4 + 0.25 * h.y;
    if (h.z > 0.92) { o.a = vec3f(0.22, 0.25, 0.29); } if (h.z < 0.07) { o.a = vec3f(0.07, 0.13, 0.24); }
    if (min(P.half.x - abs(P.q.x), P.half.y - abs(P.q.y)) < 0.002) { o.a = vec3f(0.025); }
    if (P.kind > 0.5) { // labels, status lights, small displays
      let l = P.q - vec2f(-P.half.x * 0.5, P.half.y * 0.6); if (abs(l.x) < 0.05 && abs(l.y) < 0.012) { o.a = mix(vec3f(0.75), vec3f(0.05), step(0.5, hash21(vec2i(l * 420.0)))); }
      for (var i = 0; i < 4; i++) { let c = P.half * vec2f(0.45, -0.55) + vec2f(f32(i) * 0.018, 0.0); if (length(P.q - c) < 0.0042) { let s = hash21(P.id + i * 17); o.e = select(vec3f(0.02), select(vec3f(0.35, 0.9, 0.6), vec3f(1.0, 0.5, 0.12), s > 0.78) * 1.6, s > 0.7); } }
      if (P.kind > 0.985 && seed != 200) { let s = P.q - vec2f(0.0, 0.02); if (abs(s.x) < P.half.x * 0.5 && abs(s.y) < P.half.y * 0.35) { o.a = vec3f(0.02); o.rough = 0.12; o.e = vec3f(1.0, 0.62, 0.28) * 0.6 * step(0.55, hash21(vec2i(s * vec2f(190.0, 110.0)))) * step(0.3, hash11(u32(i32(s.y * 110.0) + 99))); } }
    }
  }
  if (k == 2) { let bay = hash21(vec2i(floor(p.xy * 4.0 + 0.5)) + 31); let seam = abs(fract(p.xy * 4.0 + 0.5) - 0.5); o.a = vec3f(0.80, 0.80, 0.78) * (0.5 + 0.35 * wear + 0.4 * bay) * smoothstep(0.5, 0.485, max(seam.x, seam.y)); }
  if (k == 11) { o.a = vec3f(0.52, 0.55, 0.59) * (0.8 + 0.3 * wear); o.rough = 0.38; }
  if (k == 3) { o.a = vec3f(0.42, 0.43, 0.45); o.metal = 0.9; o.rough = 0.32 + 0.2 * wear; }
  if (k == 4) { o.a = vec3f(0.14); o.metal = 0.7; o.rough = 0.4; }
  if (k == 5) { o.a = vec3f(0.02); o.rough = 0.7; }
  if (k == 6) { o.a = vec3f(0.62, 0.38, 0.05); o.rough = 0.35; }
  if (k == 7) { o.a = vec3f(0.04, 0.045, 0.05); o.rough = 0.45; } if (k == 8) { o.a = vec3f(0.08, 0.16, 0.34); o.rough = 0.45; }
  if (k == 9) { o.a = vec3f(0.62, 0.59, 0.52) * (0.8 + 0.3 * wear); o.rough = 0.85; let s = abs(fract(p.x * 4.3 + p.z * 4.3) - 0.5); if (s < 0.06) { o.a = vec3f(0.05, 0.07, 0.12); } }
  if (k == 10) { o.a = vec3f(0.03); o.rough = 0.2; let q = rotAxis(p - vec3f(-0.7, -0.22, -0.42), normalize(vec3f(0.15, 1.0, 0.0)), -0.95); if (q.z > 0.008 && abs(q.x) < 0.155 && abs(q.y) < 0.1) { let row = floor(q.y * 120.0); let on = step(hash11(u32(row + 200.0)) * 0.3 - 0.13, -q.x) * step(0.35, fract(q.y * 120.0)) * step(0.3, hash21(vec2i(vec2f(q.x * 260.0, row)))); o.e = vec3f(0.35, 0.6, 0.85) * (0.12 + 1.1 * on); } }
  if (k >= 20) { let i = k - 20; o.a = vec3f(0.0); o.e = lampColor(i) * lamp(i).k; if (i == 4) { o.e = nextModule(p.xy); } }
  return o;
}`;

const traceCode = (U) => /* wgsl */`
#include <hash>
#include <noise>
#include <sampling>
#include <sdf>
#include <color>
#include <pbr>
${U.wgsl}
@group(0) @binding(0) var<uniform> c: Bake;
@group(0) @binding(1) var<storage, read_write> acc: array<vec4f>;
${scene}
fn direct(p: vec3f, n: vec3f, v: vec3f, m: Mat, s: ptr<function, u32>) -> vec3f {
  var o = vec3f(0.0);
  { // one of the seven panes per call, with the mean radiance of Earth behind it
    let i = min(i32(rand(s) * 7.0), 6); let u = rand2(s); var q = vec3f(0.0); var wn = vec3f(0.0, 0.0, 1.0); var area = 3.14159 * WR * WR;
    if (i == 0) { let r = WR * 0.99 * sqrt(u.x); q = WIN + vec3f(r * cos(TAU * u.y), r * sin(TAU * u.y), 0.0); }
    else { let a = f32(i) * TAU / 6.0; let sl = 0.06 + (SLEN - 0.11) * u.x; let ra = A0 + SLOPE.x * sl; let hw = ra * 0.57735 - 0.054; let b = hw * (2.0 * u.y - 1.0);
      q = vec3f(ra * cos(a) - b * sin(a), ra * sin(a) + b * cos(a), Z0 + SLOPE.y * sl); wn = vec3f(SLOPE.y * cos(a), SLOPE.y * sin(a), -SLOPE.x); area = 2.0 * hw * (SLEN - 0.11); }
    let l = q - p; let d2 = max(dot(l, l), 0.004); let d = l / sqrt(d2); let k = 7.0 * area * max(dot(n, d), 0.0) * max(-dot(d, wn), 0.0) / d2;
    if (k > 1e-6 && march(p + n * 0.003, d, sqrt(d2) - 0.02).m < 0.0) { o += brdf(n, v, d, m.a, m.metal, m.rough) * k * mix(vec3f(0.42, 0.58, 0.80), vec3f(0.95, 0.66, 0.40), c.gold) * c.window * FILL; }
  }
  { // one lamp per call
    let i = min(i32(rand(s) * f32(NL)), NL - 1); let L = lamp(i); let u = rand2(s) * 2.0 - 1.0; let q = L.c + L.u * u.x + L.v * u.y + L.n * 0.008; let l = q - p; let d2 = max(dot(l, l), 0.002); let d = l / sqrt(d2);
    let k = max(dot(n, d), 0.0) * max(-dot(d, L.n), 0.0) * 4.0 * length(L.u) * length(L.v) / d2; if (k > 1e-6 && march(p + n * 0.003, d, sqrt(d2) - 0.02).m < 0.0) { o += brdf(n, v, d, m.a, m.metal, m.rough) * k * f32(NL) * lampColor(i) * L.k * c.lamps; }
  }
  return min(o, vec3f(20.0));
}
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let px = vec2u(id.x, id.y + c.row); if (px.x >= c.size.x || px.y >= c.size.y) { return; } var s = seedPixel(px, c.pass_ * 7919u + 13u); var sum = vec4f(0.0);
  for (var k = 0u; k < c.spp; k++) {
    let uv = (vec2f(px) + rand2(&s)) / vec2f(c.size); let ph = (uv.x - 0.5) * TAU; let th = uv.y * PI; var d = vec3f(cos(ph) * sin(th), cos(th), sin(ph) * sin(th)); var o = vec3f(0.0); var w = vec3f(1.0); var L = vec3f(0.0); var spec = true; var dist = 2.0;
    for (var b = 0; b < 4; b++) {
      let h = march(o, d, 9.0); if (h.sky) { if (spec) { L += w * earth(d) * c.window; } break; } if (h.m < 0.0) { break; }
      let p = o + d * h.t; if (b == 0) { dist = h.t; } let m = material(p, d, h.m); let lampHit = h.m > 19.5;
      if (spec) { L += w * m.e * select(1.0, c.lamps, lampHit); } if (lampHit) { break; }
      let n = sceneN(p); L += w * direct(p, n, -d, m, &s);
      if (m.metal > 0.5) { let r = rand3(&s) * 2.0 - 1.0; d = normalize(reflect(d, n) + r * m.rough * m.rough); w *= m.a; spec = m.rough < 0.35; } else { d = cosineDir(n, rand2(&s)); w *= m.a; spec = false; }
      if (dot(d, n) <= 0.0) { break; } o = p + n * 0.003;
    }
    sum += vec4f(min(L, vec3f(60.0)), dist);
  }
  acc[px.x + px.y * c.size.x] += sum / f32(c.spp);
}`;

const softCode = (U) => /* wgsl */`
${U.wgsl}
#include <sampling>
${cabinLookup}
@group(0) @binding(0) var<uniform> c: Soft; @group(0) @binding(1) var src: texture_2d<f32>; @group(0) @binding(2) var smp: sampler;
@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  let ph = (in.uv.x - 0.5) * TAU; let th = in.uv.y * PI; let d = vec3f(cos(ph) * sin(th), cos(th), sin(ph) * sin(th)); let b = onb(d); var s = vec3f(0.0); var w = 0.0;
  for (var i = 0; i < 384; i++) { let q = sqrt((f32(i) + 0.5) / 384.0); let a = f32(i) * 2.39996323; let k = 0.8 + 0.45 * smoothstep(0.8, 0.97, q); // slight bright edge, like a real lens
    let e = normalize(d + tan(c.angle) * q * (b[0] * cos(a) + b[1] * sin(a))); s += k * textureSampleLevel(src, smp, envUV(e), c.lod).rgb; w += k; }
  return vec4f(s / w, 1.0);
}`;

export class Cabin {
  /** size: map width in texels (height is half). Call `await bake(spp)` once before use. */
  constructor(gpu, { size = 2048, window = 1, lamps = 1, gold = 0, down = [-0.30, -0.52, -0.80], glint = [-0.36, 0.10, -1.0] } = {}) {
    this.gpu = gpu; this.w = size; this.h = size / 2; this.U = gpu.uniforms('Bake', { size: 'vec2u', row: 'u32', pass_: 'u32', spp: 'u32', window: 'f32', lamps: 'f32', gold: 'f32', down: 'vec3f', glint: 'vec3f' }, { size: [this.w, this.h], window, lamps, gold, down: V.norm(down), glint: V.norm(glint) });
    this.S = gpu.uniforms('Soft', { angle: 'f32', lod: 'f32' }); this.sharp = gpu.texture({ label: 'cabin', size: [this.w, this.h], format: 'rgba16float', mips: 8 });
    this.trace = gpu.kernel({ label: 'cabin', code: traceCode(this.U) }); this.softP = gpu.screen({ label: 'cabin-bokeh', code: softCode(this.S) });
  }
  async bake(spp = 64) {
    const { gpu, w, h } = this, acc = gpu.buffer(w * h * 16), per = 2, rows = 128, passes = Math.ceil(spp / per);
    for (let i = 0; i < passes; i++) for (let y = 0; y < h; y += rows) { this.U.set({ row: y, pass_: i, spp: per }); this.trace.over({ c: this.U, acc }, w, rows); await gpu.sync(); }
    gpu.screen({ label: 'resolve', code: `@group(0) @binding(0) var<storage, read> acc: array<vec4f>; @fragment fn fs(in: FsIn) -> @location(0) vec4f { let p = vec2u(in.pos.xy); return acc[p.x + p.y * ${w}u] / ${passes}.0; }` }).full({ acc }, this.sharp.view({ mip: 0 }));
    gpu.mips(this.sharp); await gpu.sync(); acc.destroy(); return this;
  }
  /** Background as an out-of-focus lens sees it; `angle` is the blur radius in radians. */
  soft(angle, width = 2048) {
    const t = this.gpu.texture({ label: 'cabin-soft', size: [width, width / 2], format: 'rgba16float' }); this.S.set({ angle, lod: Math.max(0, Math.log2(angle * this.w / 6.2832 / 9)) });
    this.softP.full({ c: this.S, src: this.sharp, smp: this.gpu.samplers.env }, t); return t;
  }
  destroy() { this.sharp.destroy(); this.U.destroy(); this.S.destroy(); }
}
