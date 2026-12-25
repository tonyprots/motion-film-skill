/** Mountain lake under the physical sky: baked heightfield, relief shadows, aerial perspective, volumetric clouds, rippled water. */
import '../index.js';
const N = 4096, SPAN = 48000;
const height = /* wgsl */`
#include <noise>
fn ridge(p0: vec2f) -> f32 { var p = p0; var a = 0.5; var s = 0.0; var d = vec2f(0.0); var pr = 1.0; for (var i = 0; i < 11; i++) { let g = gnoised(vec3f(p.x, 3.7 + f32(i), p.y)); let sg = clamp(g.w * 9.0, -1.0, 1.0); var v = 1.0 - abs(g.w) * 1.25; d += -g.xz * sg * a * 0.9; v = v * v; s += a * v * pr / (1.0 + dot(d, d) * 0.65); pr = clamp(v * 1.35, 0.0, 1.0); a *= 0.5; p = vec2f(0.8 * p.x - 0.6 * p.y, 0.6 * p.x + 0.8 * p.y) * 2.03 + 5.1; } return s; }
fn land(w: vec2f) -> f32 { let k = w / 1000.0; let warp = vec2f(gnoise(vec3f(k.x * 0.16, 1.0, k.y * 0.16)), gnoise(vec3f(k.x * 0.16, 7.0, k.y * 0.16))) * 1.7; let r = ridge(k * 0.115 + warp * 0.12 + 11.3); let q = k + warp * 0.55;
  let far = smoothstep(-5.5, -15.0, q.y); let left = smoothstep(-1.6, -6.4, q.x - 0.10 * q.y) ; let right = smoothstep(2.4, 8.0, q.x + 0.16 * q.y); let gap = smoothstep(0.03, 0.30, abs(atan2(-k.x, -k.y) - 0.33)); let m = max(far * mix(0.10, 1.0, gap), max(left * 0.80, right * 0.66) * mix(0.2, 1.0, gap)); return r * m * 3350.0 * mix(0.75, 1.1, far) - 95.0 + 150.0 * m + 26.0 * m * gnoise(vec3f(k.x * 3.0, 2.0, k.y * 3.0)); }
`;
export const terrainKernel = /* wgsl */`${height}
@group(0) @binding(0) var<storage, read_write> hf: array<f32>;
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) i: vec3u) { let w = ((vec2f(i.xy) + 0.5) / ${N}.0 - 0.5) * ${SPAN}.0 + vec2f(0.0, -14000.0); hf[i.y * ${N}u + i.x] = land(w); }`;
export const FIELDS = { steps: 'i32', cloudsOn: 'f32', snow: 'f32', wind: 'f32', gain: 'f32', pad: 'vec3f' };
export const vistaShader = (U) => /* wgsl */`
#include <view>
#include <clouds>
#include <env>
#include <materials>
${U.wgsl}
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<uniform> v_: VistaU;
@group(0) @binding(2) var<storage, read> hf: array<f32>;
fn hAt(i: vec2i) -> f32 { let c = clamp(i, vec2i(0), vec2i(${N - 1})); return hf[c.y * ${N} + c.x]; }
fn toG(w: vec2f) -> vec2f { return ((w - vec2f(0.0, -14000.0)) / ${SPAN}.0 + 0.5) * ${N}.0 - 0.5; }
fn terrain(w: vec2f) -> f32 { let q = toG(w); let i = vec2i(floor(q)); let f = q - floor(q); return mix(mix(hAt(i), hAt(i + vec2i(1, 0)), f.x), mix(hAt(i + vec2i(0, 1)), hAt(i + vec2i(1, 1)), f.x), f.y); }
fn terrainN(w: vec2f, t: f32) -> vec3f { let e = max(${SPAN / N}, t * 0.0009); return normalize(vec3f(terrain(w - vec2f(e, 0.0)) - terrain(w + vec2f(e, 0.0)), 2.0 * e, terrain(w - vec2f(0.0, e)) - terrain(w + vec2f(0.0, e)))); }
fn trace(o: vec3f, d: vec3f, t0: f32, steps: i32, jit: f32) -> f32 { var t = t0; var pt = t0; if (d.y > 0.0) { let tm = (2700.0 - o.y) / d.y; if (tm < t0) { return -1.0; } }
  for (var i = 0; i < steps; i++) { let p = o + d * t; if (p.y > 2700.0 && d.y > 0.0) { return -1.0; } let h = p.y - terrain(p.xz); if (h < 0.0) { var a = pt; var b = t; for (var k = 0; k < 7; k++) { let m = 0.5 * (a + b); let q = o + d * m; if (q.y < terrain(q.xz)) { b = m; } else { a = m; } } return b; } pt = t; t += max(h * 0.42, 6.0 + t * 0.0022) * select(1.0, 0.6 + 0.4 * jit, i == 0); if (t > 42000.0) { return -1.0; } } return t; }
fn sunVis(p: vec3f, n: vec3f, j: f32) -> f32 { let l = skySunDir(); if (l.y < -0.03) { return 0.0; } var k = 1.0; var t = 25.0 + 20.0 * j; for (var i = 0; i < 44; i++) { let q = p + l * t; let h = q.y - terrain(q.xz); k = min(k, 0.5 + 0.5 * h / (t * 0.0065)); if (k <= 0.0 || q.y > 2700.0) { break; } t += max(h * 0.6, 14.0 + t * 0.035); } k = clamp(k, 0.0, 1.0); return k * k * (3.0 - 2.0 * k); }
fn shadeLand(p: vec3f, d: vec3f, t: f32, j: f32, px: f32) -> vec3f {
  let n0 = terrainN(p.xz, t); let fp = max(t * px, 0.02); mtLost = 0.0; let det = mtFbm(p, 0.022, 7.5, 0.52, 8, fp, true); let g = det.xyz - n0 * dot(det.xyz, n0); let n = normalize(n0 - g * 0.8); let slope = n.y; let alt = p.y + 90.0 * mtF(p, 0.0031, 1.2, 5, fp);
  var al = mix(vec3f(0.105, 0.096, 0.088), vec3f(0.185, 0.165, 0.145), mtSat(0.5 + 0.7 * mtF(p * vec3f(0.35, 1.6, 0.35), 0.013, 1.0, 5, fp))); let grass = smoothstep(0.60, 0.80, slope) * smoothstep(1250.0, 700.0, alt); al = mix(al, vec3f(0.060, 0.066, 0.026), grass);
  let tr = mtCell(vec3f(p.x, 0.0, p.z), 0.085, fp * 0.5); let wood_ = smoothstep(0.52, 0.72, n0.y) * smoothstep(780.0, 520.0, alt) * smoothstep(-0.25, 0.15, mtF(p, 0.0045, 1.0, 5, fp)); al = mix(al, vec3f(0.018, 0.027, 0.013) * mix(1.0, 0.5 + 1.1 * (1.0 - tr.d.w), tr.keep), wood_); var nn = normalize(mix(n, normalize(n + tr.d.xyz * 5.0 * tr.keep), wood_ * 0.6));
  let sn = smoothstep(v_.snow - 120.0, v_.snow + 260.0, alt) * smoothstep(0.50, 0.68, slope); al = mix(al, vec3f(0.78, 0.80, 0.84), sn); nn = normalize(mix(nn, n0, sn * 0.45)); let nl = max(dot(nn, skySunDir()), 0.0); var c = vec3f(0.0);
  if (nl > 0.0) { c = skySunLight(p) * nl * sunVis(p, n0, j) * mix(1.0, cloudShadow(p), v_.cloudsOn); } let occ = 0.55 + 0.45 * n0.y; return al / PI * (c + envIrradiance(normalize(nn + vec3f(0.0, 0.35, 0.0))) * occ);
}
fn background(o: vec3f, d: vec3f, j: f32) -> vec3f { if (v_.cloudsOn > 0.5) { return cloudSky(o, d, j); } return skyColor(o, d); }
// Mountains shade the haze in front of them: estimate the lit fraction of the view ray with a few jittered shadow rays.
fn aerialApply(c: vec3f, o: vec3f, d: vec3f, t: f32, j: f32) -> vec3f { let a = skyAerial(d, t); var lit = 0.0; for (var i = 0; i < 4; i++) { let q = o + d * t * ((f32(i) + j) / 4.0); lit += hazeSun(q) * 0.25; } return c * a.transmittance + a.inscatter * mix(0.22, 1.0, lit); }
fn hazeSun(p: vec3f) -> f32 { let l = skySunDir(); if (l.y <= 0.0) { return 1.0; } var t = 60.0; for (var i = 0; i < 22; i++) { let q = p + l * t; let h = q.y - terrain(q.xz); if (h < 0.0) { return 0.0; } if (q.y > 2700.0) { break; } t += max(h * 0.8, 60.0 + t * 0.09); } return 1.0; }
fn seen(o: vec3f, d: vec3f, steps: i32, s: ptr<function, u32>, px: f32) -> vec3f { let j = rand(s); let t = trace(o, d, 12.0, steps, j); if (t < 0.0) { return background(o, d, rand(s)); } return aerialApply(shadeLand(o + d * t, d, t, j, px), o, d, t, rand(s)); }
@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  var s = seedPixel(vec2u(in.pos.xy), view.seed); let r = cameraRay(view, in.uv, vec2f(0.5)); let px = 2.0 * view.tanHalfFov / view.resolution.y; let tw = select(-1.0, -r.o.y / r.d.y, r.d.y < 0.0); let tl = trace(r.o, r.d, 12.0, v_.steps, rand(&s)); var c: vec3f;
  if (tw > 0.0 && (tl < 0.0 || tw < tl)) {
    let p = r.o + r.d * tw; let fp = tw * px / max(sqrt(-r.d.y), 0.05); let tm = view.time; mtLost = 0.0; let q = vec3f(p.x + tm * 1.1, tm * 0.45, p.z + tm * 0.5); let gust = mtSat(0.55 + 0.9 * mtF(vec3f(p.x + tm * 2.0, 5.0, p.z * 0.45), 0.0035, 1.0, 4, fp)); let am = v_.wind * mix(0.35, 1.2, gust);
    let h = mtFbm(q * vec3f(1.0, 1.0, 1.5), 0.16, 0.050, 0.44, 6, fp, true); let sl = h.xz * vec2f(1.0, 1.5) * am; let va = sqrt(mtLost) * am * 0.45; let a6 = TAU * rand(&s); let rr = sqrt(-2.0 * log(1.0 - rand(&s) * 0.999)); let n = normalize(vec3f(-sl.x - va * rr * cos(a6), 1.0, -sl.y - va * rr * sin(a6)));
    var rd = reflect(r.d, n); rd.y = abs(rd.y) + 0.0008; rd = normalize(rd); let F = 0.02 + 0.98 * pow(1.0 - max(dot(-r.d, n), 0.0), 5.0); let deep = vec3f(0.006, 0.016, 0.018) * envIrradiance(vec3f(0.0, 1.0, 0.0)) ; c = seen(p + vec3f(0.0, 0.3, 0.0), rd, v_.steps * 2 / 3, &s, px * 2.0) * min(F, 0.96) + deep * (1.0 - F); c = aerialApply(c, r.o, r.d, tw, rand(&s));
  } else if (tl > 0.0) { c = aerialApply(shadeLand(r.o + r.d * tl, r.d, tl, rand(&s), px), r.o, r.d, tl, rand(&s)); } else { c = background(r.o, r.d, rand(&s)); }
  return vec4f(min(c * v_.gain, vec3f(200.0)), 1.0);
}`;
export const TERRAIN_BYTES = N * N * 4, TERRAIN_N = N;
