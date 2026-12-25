/**
 * salon-light.js: light for a room with windows and portals.
 *  - sun through the glazing bars, with the penumbra of the solar disk; sunlight that falls into a portal leaves the exit as a turned and scaled beam
 *  - window skylight, sampled as an area light
 *  - all further bounces in an L1 spherical-harmonic irradiance volume, gathered by rays that travel through the portals
 * Chunk `salonLight` needs the chunks portals + salon and the bindings P, volR, volG, volB, volV, volS.
 */
export const LIGHT_FIELDS = { sunDir: 'vec3f', sun: 'f32', sky: 'f32', gi: 'f32', haze: 'f32', time: 'f32', ballN: 'i32', ball: 'vec4f[4]', ballClip: 'vec4f[4]', ballVel: 'vec4f[4]', bounce: 'vec4f', bounceH: 'f32' };
export const salonLight = /* wgsl */`
#include <pbr>
const SUN = vec3f(1.0, 0.83, 0.62); const SKY = vec3f(0.70, 0.86, 1.0);
var<private> gTime: f32; // clock of the current portal level
var<private> gLate: f32; // seconds after the start of this sub-frame, so fast balls blur without steps
// ---- the ball: either a list of clipped spheres or one ball that bounces for ever, read at the local time of this portal level
fn ballCount() -> i32 { return select(P.ballN, 1, P.bounceH > 0.0); }
fn ballAt(i: i32) -> vec4f { if (P.bounceH > 0.0) { let f = fract(gTime / P.bounce.w); return vec4f(P.bounce.x, P.bounce.z + 4.0 * P.bounceH * f * (1.0 - f), P.bounce.y, P.bounce.z); } return P.ball[i] + vec4f(P.ballVel[i].xyz * gLate, 0.0); }
fn ballHit(p: vec3f, d: vec3f, tMax: f32) -> vec4f { // xyz = normal, w = distance (tMax if none)
  var r = vec4f(0.0, 1.0, 0.0, tMax);
  for (var i = 0; i < ballCount(); i++) { let b = ballAt(i); let o = p - b.xyz; let h = dot(o, d); let q = o - h * d; let e = b.w * b.w - dot(q, q); if (e <= 0.0) { continue; } let t = -h - sqrt(e); if (t <= 1e-4 || t >= r.w) { continue; } let x = p + d * t; if (P.bounceH <= 0.0 && dot(P.ballClip[i].xyz, x) < P.ballClip[i].w) { continue; } r = vec4f((x - b.xyz) / b.w, t); }
  return r;
}
fn ballShade(p: vec3f, n: vec3f) -> f32 { var o = 1.0; for (var i = 0; i < ballCount(); i++) { let b = ballAt(i); let v = b.xyz - p; let l2 = dot(v, v); if (l2 < b.w * b.w * 1.02) { continue; } o *= 1.0 - max(dot(n, v) / sqrt(l2), 0.0) * b.w * b.w / l2 * 0.95; } return o; }
// ---- rays
fn clear(p: vec3f, d: vec3f, tMax: f32, steps: i32) -> f32 {
  if (gateHit(p, d, tMax).i >= 0) { return 0.0; } if (ballHit(p, d, tMax).w < tMax) { return 0.0; }
  var t = 0.012; for (var i = 0; i < steps; i++) { let h = map(p + d * t).x; if (h < 0.0012) { return 0.0; } t += max(h, 0.004); if (t >= tMax) { break; } } return 1.0;
}
fn skyRad(d: vec3f) -> vec3f { let g = smoothstep(-0.25, 0.6, d.y); return mix(vec3f(0.50, 0.60, 0.58), mix(vec3f(0.92, 0.97, 1.0), SKY, g), smoothstep(-0.12, 0.03, d.y)) * P.sky; }
fn sunMask(p: vec3f, l: vec3f) -> f32 {
  if (l.x > -0.02) { return 0.0; } let t = (GLASS + 0.04 - p.x) / l.x; if (t <= 0.0) { return 0.0; } let q = p + l * t; let wz = windowZ(q.z); let az = abs(wz); let cell = (WHI - WLO) / 6.0; let yy = abs(q.y - WLO - cell * round((q.y - WLO) / cell));
  let w = 0.004 + 0.0055 * t; let stile = min(min(az - 0.05, WHALF - 0.055 - az), min(q.y - WLO - 0.07, WHI - 0.06 - q.y)); let bar = min(abs(az - WHALF * 0.5), yy) - 0.017; return smoothstep(-w, w, stile) * smoothstep(-w, w, bar);
}
fn sunClear(p: vec3f, l: vec3f, steps: i32) -> f32 { return clear(p, l, (GLASS + 0.13 - p.x) / min(l.x, -1e-3), steps); }
fn sunJitter(u: vec2f) -> vec3f { return normalize(P.sunDir + 0.0052 * (onb(P.sunDir) * vec3f(diskSample(u), 0.0))); }
struct Lit { l: vec3f, e: vec3f }
// Sunlight that came through a portal: the beam reaches p from the exit, turned by R. Radiance is unchanged by scale.
fn portalSun(p: vec3f, n: vec3f, i: i32, side: i32) -> Lit {
  let g = Gate(0.0, i, side); let none = Lit(n, vec3f(0.0)); if (!gateOpen(g)) { return none; } let pn = P.pn[i].xyz * select(1.0, -1.0, side == 1); if (dot(P.sunDir, pn) < 0.02) { return none; }
  let k = gateScale(g); let l = gateVec(g, P.sunDir) / k; if (dot(l, n) <= 0.0) { return none; }
  let y0 = gateBack(g, p); let s = dot(P.pc[i].xyz - y0, pn) / dot(P.sunDir, pn); if (s <= 0.0) { return none; } let y = y0 + P.sunDir * s; let q = y - P.pc[i].xyz; // where the beam entered
  let ed = min(P.pu[i].w - abs(dot(q, P.pu[i].xyz)), P.pv[i].w - abs(dot(q, P.pv[i].xyz))); let pw = 0.002 + 0.005 * s; if (ed < -pw) { return none; }
  let m = sunMask(y, P.sunDir) * smoothstep(-pw, pw, ed); if (m < 0.003) { return none; } let a = sunClear(y + pn * 0.003, P.sunDir, 60); if (a <= 0.0) { return none; }
  return Lit(l, SUN * P.sun * m * clear(p + n * 0.006, l, s * k - 0.01, 60));
}
struct WinSample { l: vec3f, e: vec3f } // e = radiance * solid angle, visibility included
// Uniform sampling of the solid angle of a rectangle (Urena, Fajardo, King 2013) seen from the origin; the rectangle lies in the plane z = -h.
struct Quad { x0: f32, x1: f32, y0: f32, y1: f32, z: f32, b0: f32, b1: f32, k: f32, s: f32 }
fn quad(x0: f32, x1: f32, y0: f32, y1: f32, h: f32) -> Quad {
  let z = -h; let nz = vec4f(-y0, x1, y1, -x0) / sqrt(z * z + vec4f(y0 * y0, x1 * x1, y1 * y1, x0 * x0));
  let g = acos(clamp(-nz * nz.yzwx, vec4f(-1.0), vec4f(1.0))); let k = 2.0 * PI - g.z - g.w; return Quad(x0, x1, y0, y1, z, nz.x, nz.z, k, max(g.x + g.y - k, 0.0));
}
fn quadPoint(q: Quad, u: vec2f) -> vec3f {
  let au = u.x * q.s + q.k; let sa = sin(au); let fu = (cos(au) * q.b0 - q.b1) / select(sa, 1e-6, abs(sa) < 1e-6); let cu = clamp(select(-1.0, 1.0, fu > 0.0) / sqrt(fu * fu + q.b0 * q.b0), -1.0, 1.0);
  let x = clamp(-cu * q.z / sqrt(max(1.0 - cu * cu, 1e-7)), q.x0, q.x1); let d = sqrt(x * x + q.z * q.z); let h0 = q.y0 / sqrt(d * d + q.y0 * q.y0); let h1 = q.y1 / sqrt(d * d + q.y1 * q.y1); let hv = h0 + u.y * (h1 - h0);
  return vec3f(x, select(q.y1, hv * d / sqrt(max(1.0 - hv * hv, 1e-7)), hv * hv < 0.999999), q.z);
}
fn windowLight(p: vec3f, n: vec3f, u: vec3f, steps: i32) -> WinSample {
  let h = p.x - GLASS - 0.09; if (h < 0.004) { return WinSample(vec3f(-1.0, 0.0, 0.0), vec3f(0.0)); }
  let y0 = WLO + 0.05 - p.y; let y1 = WHI - 0.05 - p.y; let half = WHALF - 0.05; var q: array<Quad, 3>; var sum = 0.0;
  for (var i = 0; i < 3; i++) { let z = (f32(i) - 1.0) * 4.1 - p.z; q[i] = quad(z - half, z + half, y0, y1, h); sum += q[i].s; }
  var x = u.x * sum; var j = 0; if (x >= q[0].s) { x -= q[0].s; j = 1; if (x >= q[1].s) { x -= q[1].s; j = 2; } }
  let r = quadPoint(q[j], vec2f(clamp(x / max(q[j].s, 1e-6), 0.0, 1.0), u.y)); let v = vec3f(-h, r.y, r.x); let l = normalize(v); if (dot(l, n) <= 0.0) { return WinSample(l, vec3f(0.0)); }
  return WinSample(l, skyRad(l) * 0.8 * sum * clear(p, l, length(v) - 0.03, steps));
}
// Sunlight scattered by dust on the way from p to p + d t. The shafts are cut by the glazing bars, the curtains and the pictures in their way.
fn drapeGap(p: vec3f, l: vec3f) -> f32 { let t = (-3.93 - p.x) / l.x; if (t < 0.0) { return 1.0; } let q = p + l * t; return smoothstep(0.03, -0.03, abs(windowZ(q.z)) - 0.60 - 0.30 * exp(-pow((q.y - 1.75) / select(1.35, 0.55, q.y < 1.75), 2.0))); }
fn dustLight(p: vec3f, d: vec3f, t: f32, u: f32) -> vec3f {
  let N = 10; let len = min(t, 14.0); var s = 0.0;
  for (var i = 0; i < N; i++) { let q = p + d * len * (f32(i) + u) / f32(N); let k = sunMask(q, P.sunDir) * drapeGap(q, P.sunDir); if (k > 0.0 && gateHit(q, P.sunDir, 20.0).i < 0) { s += k * (0.75 + 0.5 * gnoise(q * 1.7 + vec3f(0.05, -0.08, 0.03) * gTime)); } }
  let g = 0.55; let c = dot(d, P.sunDir); let ph = (1.0 - g * g) / (4.0 * PI * pow(1.0 + g * g - 2.0 * g * c, 1.5)); return SUN * P.sun * P.haze * ph * s * len / f32(N);
}
// ---- irradiance volume
struct SH { a: vec3f, r: vec3f, g: vec3f, b: vec3f }
fn volCoord(p: vec3f) -> vec3f { return clamp(vec3f((p.x + 4.5) / 8.7, p.y / 6.6, (p.z + RD) / (2.0 * RD)), vec3f(0.0), vec3f(1.0)); }
// Texels inside the walls carry no light: next to them the lookup moves into the room.
fn shAt(p0: vec3f) -> SH { let near = textureSampleLevel(volV, volS, volCoord(p0), 0.0).x; let p = p0 + normalize(vec3f(0.0, 3.2, 0.0) - p0 * vec3f(1.0, 1.0, 0.7)) * 0.32 * smoothstep(0.5, 0.05, near);
  let w = volCoord(p); let v = 1.0 / max(textureSampleLevel(volV, volS, w, 0.0).x, 0.02); let r = textureSampleLevel(volR, volS, w, 0.0) * v; let g = textureSampleLevel(volG, volS, w, 0.0) * v; let b = textureSampleLevel(volB, volS, w, 0.0) * v; return SH(vec3f(r.x, g.x, b.x), r.yzw, g.yzw, b.yzw); }
fn shEval(s: SH, n: vec3f, k: f32) -> vec3f { let e = s.a + k * vec3f(dot(s.r, n), dot(s.g, n), dot(s.b, n)); let f = s.a * 0.12; let x = max(e - f, vec3f(0.0)); return f + x * x / (x + f + 1e-6); }
`;
const bake = (scene, B) => /* wgsl */`
${scene}
${B.wgsl}
@group(0) @binding(1) var volR: texture_3d<f32>; @group(0) @binding(2) var volG: texture_3d<f32>; @group(0) @binding(3) var volB: texture_3d<f32>; @group(0) @binding(4) var volV: texture_3d<f32>; @group(0) @binding(5) var volS: sampler;
@group(0) @binding(6) var outR: texture_storage_3d<rgba16float, write>; @group(0) @binding(7) var outG: texture_storage_3d<rgba16float, write>; @group(0) @binding(8) var outB: texture_storage_3d<rgba16float, write>; @group(0) @binding(9) var outV: texture_storage_3d<rgba16float, write>; @group(0) @binding(10) var<uniform> B: Bake;
fn gather(p0: vec3f, w: vec3f, s: ptr<function, u32>) -> vec3f {
  var p = p0; var d = w; var crossed = false;
  for (var c = 0; c < B.levels; c++) {
    let g = gateHit(p, d, 30.0); var t = 0.01; var m = -1.0; for (var i = 0; i < 70; i++) { let h = map(p + d * t); if (h.x < 0.004) { m = h.y; break; } t += h.x; if (t > g.t) { break; } }
    if (m < 0.0 || t > g.t) { if (g.i < 0 || !gateOpen(g)) { return vec3f(0.0); } let q = p + d * g.t; p = gatePoint(g, q); d = normalize(gateVec(g, d)); crossed = true; continue; }
    let h = p + d * t; if (m == M_GLASS) { return select(vec3f(0.0), skyRad(d), crossed); } let n = mapNormal(h, 0.003); let q = h + n * 0.02; var e = shEval(shAt(h + n * 0.10), n, 2.0) * P.gi;
    let nl = dot(n, P.sunDir); if (nl > 0.0) { let k = sunMask(q, P.sunDir); if (k > 0.0) { e += SUN * P.sun * k * nl * sunClear(q, P.sunDir, 50) / PI; } }
    let ws = windowLight(q, n, rand3(s), 40); e += ws.e * max(dot(ws.l, n), 0.0) / PI; return min(meanAlbedo(m, h) * e, vec3f(8.0));
  }
  return vec3f(0.0);
}
@compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) {
  let N = textureDimensions(outR); if (any(id >= N)) { return; } gTime = 0.0; let cell = 0.16; var p = (vec3f(id) + 0.5) / vec3f(N) * vec3f(8.7, 6.6, 2.0 * RD) - vec3f(4.5, 0.0, RD);
  var h = map(p); var ok = 1.0; for (var i = 0; i < 3 && h.x < 0.03; i++) { if (h.x < -0.8 * cell) { break; } p += mapNormal(p, 0.01) * (0.04 - h.x); h = map(p); } if (h.x < 0.008) { ok = 0.0; }
  var a = vec3f(0.0); var r = vec3f(0.0); var g = vec3f(0.0); var b = vec3f(0.0);
  if (ok > 0.0) {
    var s = seedPixel(id.xy + id.z * 977u, B.frame); let R = onb(sphereDir(rand2(&s))); let spin = rand(&s) * TAU; let cs = cos(spin); let sn = sin(spin);
    for (var i = 0; i < B.rays; i++) { let f = fib(f32(i), f32(B.rays)); let w = R * vec3f(cs * f.x - sn * f.z, f.y, sn * f.x + cs * f.z); let c = gather(p, w, &s); a += c; r += w * c.r; g += w * c.g; b += w * c.b; }
    let k = 1.0 / f32(B.rays); a *= k; r *= k; g *= k; b *= k;
  }
  let x = vec3i(id); let m = B.blend;
  textureStore(outR, x, mix(textureLoad(volR, x, 0), vec4f(a.r, r) * ok, m)); textureStore(outG, x, mix(textureLoad(volG, x, 0), vec4f(a.g, g) * ok, m)); textureStore(outB, x, mix(textureLoad(volB, x, 0), vec4f(a.b, b) * ok, m)); textureStore(outV, x, mix(textureLoad(volV, x, 0), vec4f(ok), m));
}`;
/** Bakes the bounced light once per set of portals. `scene` = WGSL with every chunk and `var<uniform> P` at binding 0. */
export class SalonLight {
  constructor(gpu, { scene, P, size = [54, 42, 76] }) {
    this.gpu = gpu; this.P = P; this.size = size; const t = () => [0, 1].map(() => gpu.texture({ label: 'irradiance', size, format: 'rgba16float' })); this.vol = { R: t(), G: t(), B: t(), V: t() }; this.i = 0;
    this.B = gpu.uniforms('Bake', { rays: 'i32', blend: 'f32', frame: 'u32', levels: 'i32' });
    this.k = gpu.kernel({ label: 'salon-light', code: bake(scene, this.B) });
  }
  binds() { const v = this.vol, i = this.i; return { volR: v.R[i], volG: v.G[i], volB: v.B[i], volV: v.V[i], volS: this.gpu.samplers.linear }; }
  /** The first passes add one bounce each; the later ones average. */
  async bake(passes = 24, rays = 32, levels = 5) {
    const v = this.vol; for (let n = 0; n < passes; n++) {
      const o = 1 - this.i; this.B.set({ rays, blend: n < 5 ? 1 : 1 / (n - 3), frame: n + 1, levels });
      this.k.over({ P: this.P, B: this.B, ...this.binds(), outR: v.R[o], outG: v.G[o], outB: v.B[o], outV: v.V[o] }, this.size); this.i = o; await this.gpu.sync();
    }
  }
  dispose() { for (const p of Object.values(this.vol)) p.forEach((t) => t.destroy()); this.B.destroy(); }
}
