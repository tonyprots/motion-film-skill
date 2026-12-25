/**
 * room-light.js: light for a building whose rooms are all lit alike, in any constant curvature.
 *  - a sun beam through the oculus: a bundle of geodesics perpendicular to one plane; it spreads as cosh^2 (hyperbolic) or focuses as cos^2 (spherical)
 *  - lanterns whose light falls off as 1/sn^2(d): 1/sinh^2, 1/d^2 or 1/sin^2
 *  - an irradiance volume (L1 spherical harmonics) traced through the curved rooms, with unlimited bounces, that follows a changing curvature
 * Needs the chunks curvedSpace and a building that supplies map(), meanAlbedo(), WELL, LAMP_Y and gFigure.
 */
export const LIGHT_FIELDS = { sigma: 'f32', sun: 'f32', sky: 'f32', lamp: 'f32', haze: 'f32', shaft: 'f32', gi: 'f32', raysN: 'i32', sunDir: 'vec3f', blend: 'f32', frame: 'u32', grid: 'i32' };

export const roomLight = /* wgsl */`
#include <pbr>
#include <phase>
const SUN = vec3f(1.0, 0.84, 0.64); const SKY = vec3f(0.70, 0.83, 1.0); const FLAME = vec3f(1.0, 0.50, 0.19); const GRILLE_Y = 0.93;
fn sigma() -> f32 { return L.sigma; }
fn beamCoord(u: vec3f) -> vec2f { return u.xz - L.sunDir.xz / L.sunDir.y * (u.y - GRILLE_Y); }
// Sun visibility through the bronze grille; the penumbra widens with distance from it.
fn beamMask(u: vec3f) -> f32 {
  if (u.y > 1.0) { return 0.0; } let q = beamCoord(u); let r = length(q); let w = 0.004 + 0.0075 * max(GRILLE_Y - u.y, 0.0); if (r > WELL + w) { return 0.0; }
  let k = 0.7853982; let an = atan2(q.y, q.x); let sp = abs(r * sin(an - k * round(an / k)));
  return smoothstep(WELL + w, WELL - w, r + 0.008) * smoothstep(-w, w, sp - 0.0065) * smoothstep(-w, w, abs(r - 0.20) - 0.0065);
}
fn beamPower(u: vec3f) -> f32 { let q = metricQ(u); let c = dot(u, L.sunDir); return L.sun * q / (q + L.sigma * c * c); }
fn sunShadow(p0: vec3f, n: vec3f) -> f32 {
  let p = p0 + n * 0.004; var t = 0.004; var v = 1.0;
  for (var i = 0; i < 56; i++) { let q = p + L.sunDir * t; if (q.y > 0.90) { break; } let d = map(q).x; v = min(v, 0.5 + 0.5 * d / (0.0055 * t + 0.0008)); if (v <= 0.0) { return 0.0; } t += clamp(d * 0.8, 0.0015, 0.2); }
  return smoothstep(0.0, 1.0, v);
}
struct SH { a: vec3f, r: vec3f, g: vec3f, b: vec3f }
fn shAt(u: vec3f) -> SH {
  let w = clamp(u * 0.5 + 0.5, vec3f(0.0), vec3f(1.0)); let v = 1.0 / max(textureSampleLevel(volV, volS, w, 0.0).x, 0.02);
  let r = textureSampleLevel(volR, volS, w, 0.0) * v; let g = textureSampleLevel(volG, volS, w, 0.0) * v; let b = textureSampleLevel(volB, volS, w, 0.0) * v; return SH(vec3f(r.x, g.x, b.x), r.yzw, g.yzw, b.yzw);
}
// Cosine-convolved (k = 2) or raw (k = 3) L1 radiance, softened so the lobe never goes negative.
fn shEval(s: SH, n: vec3f, k: f32) -> vec3f { let e = s.a + k * vec3f(dot(s.r, n), dot(s.g, n), dot(s.b, n)); let f = s.a * 0.12; let x = max(e - f, vec3f(0.0)); return f + x * x / (x + f + 1e-6) + select(vec3f(0.0), f * x / (x + f + 1e-6), x > vec3f(0.0)); }
fn lampPos(i: i32) -> vec3f { let y = LAMP_Y - 0.12; switch i { case 0: { return vec3f(1.0, y, 0.0); } case 1: { return vec3f(-1.0, y, 0.0); } case 2: { return vec3f(0.0, y, 1.0); } default: { return vec3f(0.0, y, -1.0); } } }
fn volMarch(p: vec3f, d: vec3f, tMax: f32) -> f32 { var t = 0.0; for (var i = 0; i < 56; i++) { let h = map(p + d * t).x; if (h < 0.0015) { return t; } t += h; if (t > tMax) { break; } } return -1.0; }
`;

const bakeCode = (L, space, building) => /* wgsl */`
${building}
${L.wgsl}
@group(0) @binding(0) var<uniform> L: Light;
@group(0) @binding(1) var volR: texture_3d<f32>; @group(0) @binding(2) var volG: texture_3d<f32>; @group(0) @binding(3) var volB: texture_3d<f32>; @group(0) @binding(4) var volV: texture_3d<f32>; @group(0) @binding(5) var volS: sampler;
@group(0) @binding(6) var outR: texture_storage_3d<rgba16float, write>; @group(0) @binding(7) var outG: texture_storage_3d<rgba16float, write>; @group(0) @binding(8) var outB: texture_storage_3d<rgba16float, write>; @group(0) @binding(9) var outV: texture_storage_3d<rgba16float, write>;
${space}
${roomLight}
fn gather(p0: vec3f, w: vec3f) -> vec3f {
  var p = p0; var d = normalize(chartFromPhys(p, w));
  for (var c = 0; c < 5; c++) {
    let ex = faceExit(p, d); let t = volMarch(p, d, ex.x);
    if (t >= 0.0) {
      let h = p + d * t; let nc = mapNormal(h, 0.002); let n = physNormal(h, nc); let q = h + nc * 0.02; let m = map(h).y; let al = meanAlbedo(m); if (m > 2.5) { return vec3f(0.0); }
      var e = shEval(shAt(q), n, 2.0) * L.gi; let mask = beamMask(h);
      if (mask > 0.0) { e += SUN * mask * beamPower(h) * max(dot(n, normalize(physFromChart(h, L.sunDir))), 0.0) * sunShadow(h, nc) / PI; }
      for (var i = 0; i < 4; i++) { let lp = lampPos(i); e += FLAME * L.lamp * max(dot(n, normalize(physFromChart(h, lp - h))), 0.0) / (PI * max(sn2(h, lp), 0.004)); }
      return al * e;
    }
    p += d * ex.x; let ax = i32(ex.y);
    if (ax == 1 && d.y > 0.0) { return SKY * L.sky; }
    crossFace(&p, &d, ax);
  }
  return shAt(vec3f(0.0)).a * 0.6;
}
@compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) {
  let N = L.grid; if (any(vec3i(id) >= vec3i(N))) { return; }
  var u = (vec3f(id) + 0.5) / f32(N) * 2.0 - 1.0; let cell = 2.0 / f32(N); var d = map(u).x; var ok = 1.0;
  for (var i = 0; i < 3 && d < 0.02; i++) { if (d < -1.6 * cell) { break; } u += mapNormal(u, 0.004) * (0.022 - d); d = map(u).x; } if (d < 0.004 || any(abs(u) > vec3f(1.0))) { ok = 0.0; }
  var a = vec3f(0.0); var r = vec3f(0.0); var g = vec3f(0.0); var b = vec3f(0.0);
  if (ok > 0.0) {
    var s = seedPixel(id.xy + id.z * 977u, L.frame); let R = onb(sphereDir(rand2(&s))); let spin = rand(&s) * TAU; let cs = cos(spin); let sn = sin(spin);
    for (var i = 0; i < L.raysN; i++) { let f = fib(f32(i) + 0.0, f32(L.raysN)); let w = R * vec3f(cs * f.x - sn * f.z, f.y, sn * f.x + cs * f.z); let c = min(gather(u, w), vec3f(6.0)); a += c; r += w * c.r; g += w * c.g; b += w * c.b; }
    let k = 1.0 / f32(L.raysN); a *= k; r *= k; g *= k; b *= k;
  }
  let x = vec3i(id); let m = L.blend;
  textureStore(outR, x, mix(textureLoad(volR, x, 0), vec4f(a.r, r) * ok, m)); textureStore(outG, x, mix(textureLoad(volG, x, 0), vec4f(a.g, g) * ok, m));
  textureStore(outB, x, mix(textureLoad(volB, x, 0), vec4f(a.b, b) * ok, m)); textureStore(outV, x, mix(textureLoad(volV, x, 0), vec4f(ok), m));
}`;

/** Irradiance volume of one room. `binds()` gives the textures to put next to the chunk `roomLight`. */
export class RoomLight {
  constructor(gpu, { space, building, grid = 48, rays = 48 }) {
    this.gpu = gpu; this.grid = grid; this.rays = rays; this.n = 0; this.U = gpu.uniforms('Light', LIGHT_FIELDS);
    const t = () => [0, 1].map(() => gpu.texture({ label: 'irradiance', size: [grid, grid, grid], format: 'rgba16float' }));
    this.vol = { R: t(), G: t(), B: t(), V: t() }; this.i = 0;
    this.k = gpu.kernel({ label: 'room-light', code: bakeCode(this.U, space, building) });
  }
  set(values) { this.U.set(values); }
  binds() { const v = this.vol, i = this.i; return { L: this.U, volR: v.R[i], volG: v.G[i], volB: v.B[i], volV: v.V[i], volS: this.gpu.samplers.linear }; }
  /** One gather for every probe. blend = weight of the new estimate (1 on the first pass). */
  pass(blend) {
    const v = this.vol, o = 1 - this.i; this.U.set({ blend: this.n ? blend : 1, frame: ++this.n, raysN: this.rays, grid: this.grid });
    this.k.over({ ...this.binds(), outR: v.R[o], outG: v.G[o], outB: v.B[o], outV: v.V[o] }, [this.grid, this.grid, this.grid]); this.i = o;
  }
  dispose() { for (const p of Object.values(this.vol)) p.forEach((t) => t.destroy()); this.U.destroy(); }
}
