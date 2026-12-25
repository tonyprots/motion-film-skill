/**
 * water.js — WGSL ray tracer for a liquid stored as a signed-distance volume (positive inside, in cells; see CapillaryFlow.volume).
 * Tricubic B-spline surface, exact Fresnel, full refraction/total-internal-reflection tree without randomness, so no noise.
 * The including shader provides:  fn surroundings(o: vec3f, d: vec3f, blur: f32) -> vec3f
 * the light arriving along a ray that has left the water; `blur` is a mip-level estimate that grows with every curved or grazing surface crossed.
 */
export const waterTracer = ({ maxRays = 14 } = {}) => /* wgsl */`
struct Water { n: vec3f, dx: f32, ior: f32, cutoff: f32 }
struct Surf { t: f32, n: vec3f, bend: f32 } // bend: |Laplacian| of the distance = twice the mean curvature, per cell
fn tap(vol: texture_3d<f32>, smp: sampler, q: vec3f, n: vec3f) -> vec2f { return textureSampleLevel(vol, smp, q / n, 0.0).rg; }
// C2-continuous field: tricubic B-spline from eight trilinear taps (Sigg & Hadwiger 2005)
fn cubic(vol: texture_3d<f32>, smp: sampler, q: vec3f, n: vec3f) -> f32 {
  let p = q - 0.5; let i = floor(p); let f = p - i; let g = 1.0 - f;
  let w0 = g * g * g / 6.0; let w1 = 2.0 / 3.0 - 0.5 * f * f * (2.0 - f); let w3 = f * f * f / 6.0; let w2 = 1.0 - w0 - w1 - w3;
  let a = w0 + w1; let b = w2 + w3; let u = (i - 0.5 + w1 / a) / n; let v = (i + 1.5 + w3 / b) / n;
  let x00 = a.x * textureSampleLevel(vol, smp, vec3f(u.x, u.y, u.z), 0.0).r + b.x * textureSampleLevel(vol, smp, vec3f(v.x, u.y, u.z), 0.0).r;
  let x10 = a.x * textureSampleLevel(vol, smp, vec3f(u.x, v.y, u.z), 0.0).r + b.x * textureSampleLevel(vol, smp, vec3f(v.x, v.y, u.z), 0.0).r;
  let x01 = a.x * textureSampleLevel(vol, smp, vec3f(u.x, u.y, v.z), 0.0).r + b.x * textureSampleLevel(vol, smp, vec3f(v.x, u.y, v.z), 0.0).r;
  let x11 = a.x * textureSampleLevel(vol, smp, vec3f(u.x, v.y, v.z), 0.0).r + b.x * textureSampleLevel(vol, smp, vec3f(v.x, v.y, v.z), 0.0).r;
  return a.z * (a.y * x00 + b.y * x10) + b.z * (a.y * x01 + b.y * x11);
}
// Next crossing of the surface. o in cells. side: +1 when the ray travels in water, -1 in air. t < 0: none.
fn nextSurface(vol: texture_3d<f32>, smp: sampler, W: Water, o: vec3f, d: vec3f, side: f32) -> Surf {
  let inv = 1.0 / select(d, vec3f(1e-6), abs(d) < vec3f(1e-6)); let ta = (vec3f(1.0) - o) * inv; let tb = (W.n - 1.0 - o) * inv; let lo = min(ta, tb); let hi = max(ta, tb);
  let end = min(hi.x, min(hi.y, hi.z)); var t = max(max(lo.x, max(lo.y, lo.z)), 0.25); if (t >= end) { return Surf(-1.0, vec3f(0.0), 0.0); }
  let t0 = t; var pt = t; var ps = 1.0;
  for (var i = 0; i < 260; i++) {
    let q = o + d * t; let s = tap(vol, smp, q, W.n); var e = s.r * side; if (abs(e) < 2.6) { e = cubic(vol, smp, q, W.n) * side; }
    if (e < 0.0 && t > 0.9) {
      var a = pt; var b = t; var fa = max(ps, 1e-4); var fb = e; var m = t;
      for (var k = 0; k < 5; k++) { m = mix(a, b, clamp(fa / (fa - fb), 0.05, 0.95)); let fm = cubic(vol, smp, o + d * m, W.n) * side; if (fm > 0.0) { a = m; fa = fm; } else { b = m; fb = fm; } }
      let h = o + d * m; let k = vec2f(0.7, 0.0);
      let a1 = vec3f(cubic(vol, smp, h + k.xyy, W.n), cubic(vol, smp, h + k.yxy, W.n), cubic(vol, smp, h + k.yyx, W.n)); let b1 = vec3f(cubic(vol, smp, h - k.xyy, W.n), cubic(vol, smp, h - k.yxy, W.n), cubic(vol, smp, h - k.yyx, W.n));
      return Surf(m, -normalize(a1 - b1 + vec3f(0.0, 1e-9, 0.0)), abs(dot(a1 + b1, vec3f(1.0)) - 6.0 * cubic(vol, smp, h, W.n)) / (k.x * k.x));
    }
    pt = t; ps = e; t += max(max(abs(e) * 0.85, s.g), 0.12); if (t > end) { break; }
  }
  return Surf(-1.0, vec3f(0.0), 0.0);
}
fn dielectric(ci: f32, eta: f32) -> f32 { let s2 = eta * eta * (1.0 - ci * ci); if (s2 >= 1.0) { return 1.0; } let ct = sqrt(1.0 - s2); let a = (eta * ci - ct) / (eta * ci + ct); let b = (ci - eta * ct) / (ci + eta * ct); return 0.5 * (a * a + b * b); }
struct Leg { o: vec3f, w: f32, d: vec3f, side: f32, blur: f32 }
struct WaterHit { hit: bool, color: vec3f, blur: f32 } // blur: mean over the light that arrived; high where the path is chaotic
/** o, d in world metres; the volume is centred on the origin. */
fn traceWater(vol: texture_3d<f32>, smp: sampler, W: Water, o: vec3f, d: vec3f) -> WaterHit {
  let c = 0.5 * W.n; var st: array<Leg, 8>; var sp = 1; st[0] = Leg(o / W.dx + c, 1.0, d, -1.0, 0.0); var L = vec3f(0.0); var B = 0.0; var first = true;
  for (var r = 0; r < ${maxRays}; r++) {
    if (sp == 0) { break; } sp--; let g = st[sp]; let s = nextSurface(vol, smp, W, g.o, g.d, g.side);
    if (s.t < 0.0) { if (first) { return WaterHit(false, vec3f(0.0), 0.0); } L += g.w * surroundings((g.o - c) * W.dx, g.d, g.blur); B += g.w * g.blur; continue; }
    first = false; let p = g.o + g.d * s.t; var n = -s.n * g.side; if (dot(n, g.d) > 0.0) { n = normalize(n - g.d * dot(n, g.d) * 1.001); }
    let ci = clamp(-dot(n, g.d), 0.0, 1.0); let eta = select(W.ior, 1.0 / W.ior, g.side < 0.0); let F = dielectric(ci, eta);
    let blur = min(g.blur + 0.3 + 0.3 * (1.0 / max(ci, 0.08) - 1.0) + min(12.0 * s.bend, 2.5), 6.5);
    if (g.w * F > W.cutoff && sp < 7) { st[sp] = Leg(p + n * 0.05, g.w * F, reflect(g.d, n), g.side, blur); sp++; }
    if (F < 1.0 && g.w * (1.0 - F) > W.cutoff && sp < 8) { st[sp] = Leg(p - n * 0.05, g.w * (1.0 - F), refract(g.d, n, eta), -g.side, blur); sp++; }
  }
  for (; sp > 0; sp--) { L += st[sp - 1].w * surroundings((st[sp - 1].o - c) * W.dx, st[sp - 1].d, st[sp - 1].blur); }
  return WaterHit(true, L, B);
}`;
