/**
 * lake.js — a mountain lake at the water line: baked heightfield terrain, terrain shadow map, a pine islet with a cabin, near-still water.
 * Provides WGSL for surfaces only; sky, clouds and haze come from the caller. Depends on lib/env (<sky>, <materials>) and `Cloudscape`'s csSunShadow.
 */
const N = 4096, SPAN = 48000, SH = 768;
const land = /* wgsl */`
#include <noise>
fn ridge(p0: vec2f) -> f32 { var p = p0; var a = 0.5; var s = 0.0; var d = vec2f(0.0); var pr = 1.0; for (var i = 0; i < 11; i++) { let g = gnoised(vec3f(p.x, 3.7 + f32(i), p.y)); let sg = clamp(g.w * 9.0, -1.0, 1.0); var v = 1.0 - abs(g.w) * 1.25; d += -g.xz * sg * a * 0.9; v = v * v; s += a * v * pr / (1.0 + dot(d, d) * 0.65); pr = clamp(v * 1.35, 0.0, 1.0); a *= 0.5; p = vec2f(0.8 * p.x - 0.6 * p.y, 0.6 * p.x + 0.8 * p.y) * 2.03 + 5.1; } return s; }
fn land(w: vec2f) -> f32 { let k = w / 1000.0; let warp = vec2f(gnoise(vec3f(k.x * 0.16, 1.0, k.y * 0.16)), gnoise(vec3f(k.x * 0.16, 7.0, k.y * 0.16))) * 1.7; let r = ridge(k * 0.115 + warp * 0.12 + 11.3); let q = k + warp * 0.55;
  let far = smoothstep(-5.5, -15.0, q.y); let left = smoothstep(-1.6, -6.4, q.x - 0.10 * q.y); let right = smoothstep(2.4, 8.0, q.x + 0.16 * q.y); let gap = smoothstep(0.03, 0.30, abs(atan2(-k.x, -k.y) - 0.33)); let m = max(far * mix(0.10, 1.0, gap), max(left * 0.80, right * 0.66) * mix(0.2, 1.0, gap)); return r * m * 3200.0 * mix(0.75, 1.1, far) - 95.0 + 150.0 * m + 26.0 * m * gnoise(vec3f(k.x * 3.0, 2.0, k.y * 3.0)); }
`;
const toGrid = /* wgsl */`fn toG(w: vec2f) -> vec2f { return ((w - vec2f(0.0, -14000.0)) / ${SPAN}.0 + 0.5) * ${N}.0 - 0.5; }
fn hAt(i: vec2i) -> f32 { let c = clamp(i, vec2i(0), vec2i(${N - 1})); return hf[c.y * ${N} + c.x]; }
fn terrain(w: vec2f) -> f32 { let q = toG(w); let i = vec2i(floor(q)); let f = q - floor(q); return mix(mix(hAt(i), hAt(i + vec2i(1, 0)), f.x), mix(hAt(i + vec2i(0, 1)), hAt(i + vec2i(1, 1)), f.x), f.y); }`;

export const LAKE_FIELDS = { islet: 'vec4f', trees: 'vec4f[16]', cabin: 'vec4f', cabinGlow: 'vec3f', snow: 'f32', ripple: 'f32', waterTime: 'f32', gain: 'f32', stars: 'f32', skyTurn: 'f32', steps: 'i32', haze: 'i32' };
/** WGSL: needs `view`, a uniform `lake: LakeU`, `hf`, `shadowT`, `shadowS` in scope, plus <sky>, <materials>, <cloudscape>. */
export const lakeWGSL = /* wgsl */`
${toGrid}
fn terrainN(w: vec2f, t: f32) -> vec3f { let e = max(${SPAN / N}, t * 0.0009); return normalize(vec3f(terrain(w - vec2f(e, 0.0)) - terrain(w + vec2f(e, 0.0)), 2.0 * e, terrain(w - vec2f(0.0, e)) - terrain(w + vec2f(0.0, e)))); }
// Altitude of the terrain's shadow surface above this point: everything below it is out of the sun.
fn shadowTop(w: vec2f) -> f32 { return textureSampleLevel(shadowT, shadowS, (w - vec2f(0.0, -14000.0)) / ${SPAN}.0 + 0.5, 0.0).r; }
fn csOccluder(p: vec3f) -> f32 { return smoothstep(-60.0, 60.0, p.y - shadowTop(p.xz)); }
fn traceLand(o: vec3f, d: vec3f, t0: f32, steps: i32, jit: f32) -> f32 { var t = t0; var pt = t0;
  for (var i = 0; i < steps; i++) { let p = o + d * t; if (p.y > 2700.0 && d.y > 0.0) { return -1.0; } let g = terrain(p.xz); let h = p.y - g; if (h < 0.0) { var a = pt; var b = t; for (var k = 0; k < 7; k++) { let m = 0.5 * (a + b); let q = o + d * m; if (q.y < terrain(q.xz)) { b = m; } else { a = m; } } return b; } pt = t; t += max(h * (0.42 + 1.1 * smoothstep(-20.0, -85.0, g)), 6.0 + t * 0.003 + f32(i) * 0.5) * select(1.0, 0.6 + 0.4 * jit, i == 0); if (t > 36000.0) { return -1.0; } } return -1.0; }
fn sunVis(p: vec3f, j: f32) -> f32 { let l = skySunDir(); if (l.y < -0.02) { return 0.0; } var k = 1.0; var t = 25.0 + 20.0 * j; for (var i = 0; i < 40; i++) { let q = p + l * t; let h = q.y - terrain(q.xz); k = min(k, 0.5 + 0.5 * h / (t * 0.0065)); if (k <= 0.0 || q.y > 2700.0) { break; } t += max(h * 0.6, 14.0 + t * 0.035); } k = clamp(k, 0.0, 1.0); return k * k * (3.0 - 2.0 * k); }
// Irradiance of the sky dome, from three taps: overhead and the horizons ahead of and behind the normal.
fn dome(n: vec3f) -> vec3f { let up = skyRadiance(vec3f(0.0, 1.0, 0.0)); let f = normalize(vec3f(n.x, 0.35, n.z) + vec3f(1e-4, 0.0, 0.0)); return PI * (cs.fill + mix(skyRadiance(f), up, 0.35 + 0.4 * max(n.y, 0.0))) * (0.5 + 0.5 * n.y * 0.6 + 0.2); }
fn shadeLand(p: vec3f, t: f32, j: f32, px: f32) -> vec3f {
  let n0 = terrainN(p.xz, t); let fp = max(t * px, 0.02); mtLost = 0.0; let det = mtFbm(p, 0.022, 7.5, 0.52, 7, fp, true); let g = det.xyz - n0 * dot(det.xyz, n0); let n = normalize(n0 - g * 0.8); let slope = n.y; let alt = p.y + 90.0 * mtF(p, 0.0031, 1.2, 4, fp);
  var al = mix(vec3f(0.095, 0.088, 0.083), vec3f(0.17, 0.155, 0.142), mtSat(0.5 + 0.7 * mtF(p * vec3f(0.35, 1.6, 0.35), 0.013, 1.0, 5, fp)));
  let wood = smoothstep(0.52, 0.72, n0.y) * smoothstep(640.0, 380.0, alt); al = mix(al, vec3f(0.017, 0.024, 0.013), wood);
  let sn = smoothstep(lake.snow - 160.0, lake.snow + 260.0, alt) * smoothstep(0.46, 0.66, slope); al = mix(al, vec3f(0.80, 0.82, 0.86), sn); let nn = normalize(mix(n, n0, sn * 0.35)); let nl = max(dot(nn, skySunDir()), 0.0); var c = vec3f(0.0);
  if (nl > 0.0) { c = skySunLight(p) * nl * sunVis(p, j) * csSunShadow(p); } return al / PI * (c + dome(nn) * (0.45 + 0.55 * n0.y));
}
// ---- islet: rock mound, spruces, cabin. Local metres.
fn sdBox3(p: vec3f, b: vec3f) -> f32 { let q = abs(p) - b; return length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0); }
fn spruce(p0: vec3f, h: f32, id: f32) -> f32 { var p = p0; p.x += 0.012 * p.y * sin(id * 5.0); let r = length(p.xz); let y = p.y / h; if (r > h * 0.3 + 1.0) { return r - h * 0.27; } if (y > 1.03) { return max(length(vec2f(r, p.y - h)) * 0.7, 0.02); }
  let trunk = max(r - 0.020 * h * (1.0 - 0.85 * y), p.y - h); let lay = 11.0 + 3.0 * fract(id * 3.7); let u = (y + 0.02 * sin(id * 9.0 + y * 13.0)) * lay; let k = floor(u); let f = u - k; let a = atan2(p.z, p.x) + id * 3.0 + k * 2.4; let hh = hash21(vec2i(i32(k), i32(id * 13.0))); let br = pow(abs(cos(a * 2.5)), 0.7) * (0.75 + 0.25 * sin(a * 9.0 + k)); let env = h * 0.205 * pow(max(1.0 - y, 0.0), 0.82) * smoothstep(0.05, 0.14, y); let R = env * (0.42 + 0.58 * (1.0 - f)) * (0.55 + 0.45 * br) * (0.72 + 0.45 * hh);
  return min(trunk, (r - R) * 0.45); }
fn mound(p: vec3f) -> f32 { let e = length(p.xz / vec2f(lake.islet.w, lake.islet.w * 0.42)); return p.y - (2.1 * (1.0 - e * e) - 0.3 + 0.55 * gnoise(vec3f(p.x * 0.35, 1.0, p.z * 0.35)) + 0.22 * gnoise(vec3f(p.x * 1.3, 4.0, p.z * 1.3))); }
fn cabinSd(q: vec3f) -> f32 { let w = sdBox3(q - vec3f(0.0, 1.3, 0.0), vec3f(2.6, 1.4, 1.9)); let gable = max(max(q.y - (4.4 - abs(q.z) * 0.95), 2.35 - q.y), max(abs(q.x) - 3.0, abs(q.z) - 2.4)) * 0.7; let ch = sdBox3(q - vec3f(1.5, 4.3, -0.5), vec3f(0.35, 0.8, 0.35)); return min(w, min(gable, ch)); }
fn isletMap(p: vec3f) -> vec2f { var r = vec2f(mound(p) * 0.6, 0.0); for (var i = 0; i < 16; i++) { let t = lake.trees[i]; if (t.w <= 0.0) { break; } let d = spruce(p - t.xyz, t.w, f32(i) + 1.0); if (d < r.x) { r = vec2f(d, 1.0); } } let c = cabinSd(p - lake.cabin.xyz); if (c < r.x) { r = vec2f(c, 2.0); } return r; }
struct IsletHit { t: f32, col: vec3f }
fn traceIslet(o: vec3f, d: vec3f, tMax: f32, px: f32) -> IsletHit {
  var h = IsletHit(-1.0, vec3f(0.0)); let R = lake.islet.w * 1.15; let lo = lake.islet.xyz - vec3f(R, 1.0, R * 0.6); let hi = lake.islet.xyz + vec3f(R, 21.0, R * 0.6); let iv = 1.0 / d; let a = (lo - o) * iv; let b = (hi - o) * iv; let n = min(a, b); let f = max(a, b); let t0 = max(max(n.x, n.y), max(n.z, 0.0)); let t1 = min(min(f.x, min(f.y, f.z)), tMax); if (t0 >= t1) { return h; }
  let lo_ = o - lake.islet.xyz; var t = t0; for (var i = 0; i < 150; i++) { let p = lo_ + d * t; let m = isletMap(p); if (m.x < t * px * 0.35) {
      let e = 0.05; let nn = normalize(vec3f(isletMap(p + vec3f(e, 0.0, 0.0)).x, isletMap(p + vec3f(0.0, e, 0.0)).x, isletMap(p + vec3f(0.0, 0.0, e)).x) - m.x + vec3f(1e-6)); var al = vec3f(0.040, 0.037, 0.033); if (m.y == 1.0) { al = vec3f(0.016, 0.022, 0.011); } var em = vec3f(0.0);
      if (m.y == 2.0) { al = vec3f(0.035, 0.024, 0.017); let q = p - lake.cabin.xyz; let w = abs(abs(vec2f(q.x, q.y - 1.55)) - vec2f(0.0, 0.0)); if (q.z > 1.7 && abs(abs(q.x) - 1.25) < 0.48 && w.y < 0.5) { let bar = step(0.05, abs(abs(q.x) - 1.25)) * step(0.05, w.y); em = lake.cabinGlow * bar; } }
      let wp = p + lake.islet.xyz; let L = skySunDir(); let vis = csOccluder(wp + vec3f(0.0, 60.0, 0.0)) * csSunShadow(wp); let back = pow(max(dot(d, L), 0.0), 8.0) * select(0.0, 0.05, m.y == 1.0);
      h.t = t; h.col = al / PI * (skySunLight(wp) * vis * max(dot(nn, L), 0.0) + dome(nn) * 0.7) + skySunLight(wp) * vis * back * al * 6.0 + em; return h; }
    t += m.x; if (t > t1) { break; } } return h;
}
// Slope of a sheltered lake: centimetre ripples in drifting cat's-paws, octaves below the pixel become roughness. Returns a normal.
fn waterNormal(p: vec3f, fp: f32, r: vec2f) -> vec3f { let tm = lake.waterTime; mtLost = 0.0; let q = vec3f(p.x + tm * 0.5, tm * 0.35, p.z + tm * 0.3); let gust = mtSat(0.35 + 1.1 * mtF(vec3f(p.x * 0.35, 5.0 + tm * 0.02, p.z), 0.006, 1.0, 4, fp)); let am = lake.ripple * mix(0.12, 1.3, gust * gust);
  let h = mtFbm(q * vec3f(1.0, 1.0, 1.5), 0.16, 0.050, 0.44, 6, fp, true); let s = h.xz * vec2f(1.0, 1.5) * am; let va = sqrt(mtLost) * am * 0.25; let a = TAU * r.x; let k = sqrt(-2.0 * log(1.0 - r.y * 0.995)); return normalize(vec3f(-s.x - va * k * cos(a), 1.0, -s.y - va * k * sin(a))); }
`;

/** Heightfield (64 MB) and the sun-dependent terrain shadow map. */
export class LakeTerrain {
  constructor(gpu) {
    this.gpu = gpu; this.hf = gpu.buffer(N * N * 4, { label: 'lake-height' }); this.shadow = gpu.texture({ size: [SH, SH], format: 'rgba16float', label: 'lake-shadow' }); this.u = gpu.uniforms('SunU', { dir: 'vec3f' });
    const k = gpu.kernel({ label: 'lake-height', code: `${land}\n@group(0) @binding(0) var<storage, read_write> hf: array<f32>;\n@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) i: vec3u) { hf[i.y * ${N}u + i.x] = land(((vec2f(i.xy) + 0.5) / ${N}.0 - 0.5) * ${SPAN}.0 + vec2f(0.0, -14000.0)); }` }); k.over({ hf: this.hf }, N, N); gpu.flush();
    this.k = gpu.kernel({ label: 'lake-shadow', code: /* wgsl */`${this.u.wgsl}\n@group(0) @binding(0) var<storage, read> hf: array<f32>; @group(0) @binding(1) var<uniform> sun: SunU; @group(0) @binding(2) var dst: texture_storage_2d<rgba16float, write>;
      ${toGrid}
      @compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) i: vec3u) { let w = ((vec2f(i.xy) + 0.5) / ${SH}.0 - 0.5) * ${SPAN}.0 + vec2f(0.0, -14000.0); let l = normalize(sun.dir.xz); let s = sun.dir.y / length(sun.dir.xz); var top = -200.0; var t = 0.0; for (var k = 0; k < 110; k++) { top = max(top, terrain(w + l * t) - s * t); t += 45.0 + t * 0.03; } textureStore(dst, i.xy, vec4f(clamp(top, -200.0, 9000.0), 0.0, 0.0, 1.0)); }` });
    this.binds = { hf: this.hf, shadowT: this.shadow, shadowS: gpu.samplers.linear };
  }
  relight(dir) { this.u.set({ dir }); this.k.over({ hf: this.hf, sun: this.u, dst: this.shadow }, SH, SH); return this; }
  destroy() { this.hf.destroy(); this.shadow.destroy(); this.u.destroy(); }
}
