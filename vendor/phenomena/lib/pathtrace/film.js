/** lib/pathtrace/film.js — thin-film interference tables: Airy summation with complex substrates, integrated over the visible spectrum. */
import { waveTable } from './environment.js';
const CODE = /* wgsl */`
struct FilmMat { eta: vec4f, k: vec4f, x: vec4f } // x: film ior, table range nm, dielectric ior (0 = metal), -
@group(0) @binding(0) var<storage, read> mats: array<FilmMat>;
@group(0) @binding(1) var<storage, read> wave: array<vec4f>;
@group(0) @binding(2) var dst: texture_storage_2d_array<rgba16float, write>;
fn cmul(a: vec2f, b: vec2f) -> vec2f { return vec2f(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x); }
fn cdiv(a: vec2f, b: vec2f) -> vec2f { return vec2f(dot(a, b), a.y * b.x - a.x * b.y) / max(dot(b, b), 1e-20); }
fn csqrt(a: vec2f) -> vec2f { let m = length(a); return vec2f(sqrt(max(0.5 * (m + a.x), 0.0)), sqrt(max(0.5 * (m - a.x), 0.0))); }
// Airy reflectance of one film between n0 (real, incident) and a complex substrate n2, unpolarised; handles total internal reflection
fn ptAiry(c0: f32, d: f32, n0: f32, n1: f32, n2: vec2f, w: f32) -> f32 {
  let s2 = n0 * n0 * (1.0 - c0 * c0); let k0 = vec2f(n0 * c0, 0.0); let k1 = csqrt(vec2f(n1 * n1 - s2, 0.0)); let e2 = cmul(n2, n2); let k2 = csqrt(e2 - vec2f(s2, 0.0)); let ph = 12.5663706 * d / w; let e = exp(-ph * k1.y) * vec2f(cos(ph * k1.x), sin(ph * k1.x));
  let e0 = n0 * n0; let e1 = n1 * n1; let rs1 = cdiv(k0 - k1, k0 + k1); let rs2 = cdiv(k1 - k2, k1 + k2); let a = e1 * k0; let b = e0 * k1; let rp1 = cdiv(a - b, a + b); let c = cmul(e2, k1); let g = e1 * k2; let rp2 = cdiv(c - g, c + g);
  let xs = cmul(rs2, e); let xp = cmul(rp2, e); let rs = cdiv(rs1 + xs, vec2f(1.0, 0.0) + cmul(rs1, xs)); let rp = cdiv(rp1 + xp, vec2f(1.0, 0.0) + cmul(rp1, xp)); return clamp(0.5 * (dot(rs, rs) + dot(rp, rp)), 0.0, 1.0);
}
fn spec3(v: vec3f, w: f32) -> f32 { return select(mix(v.y, v.z, clamp((540.0 - w) / 85.0, 0.0, 1.0)), mix(v.y, v.x, clamp((w - 540.0) / 85.0, 0.0, 1.0)), w > 540.0); }
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let m = mats[id.z / 2u]; let inside = (id.z & 1u) == 1u; let c = max(f32(id.x) / 63.0, 0.002); let d = f32(id.y) / 63.0 * m.x.y; var s = vec3f(0.0); var q = vec3f(0.0);
  for (var i = 0u; i < 64u; i++) { let e = mix(wave[i], wave[i + 1u], 0.5); var n0 = 1.0; var n2 = vec2f(spec3(m.eta.xyz, e.x), spec3(m.k.xyz, e.x)); if (m.x.z > 0.0) { n2 = vec2f(m.x.z, 0.0); if (inside) { n0 = m.x.z; n2 = vec2f(1.0, 0.0); } } s += e.yzw * ptAiry(c, d, n0, m.x.x, n2, e.x); q += e.yzw; }
  textureStore(dst, id.xy, id.z, vec4f(clamp(s / q, vec3f(0.0), vec3f(1.0)), 1.0)); }`;
export class FilmTables {
  constructor(gpu) { this.gpu = gpu; this.wave = gpu.buffer(waveTable(64)); this.tex = gpu.texture({ size: [64, 64, 2], array: true, format: 'rgba16float' }); }
  /** Rebuild for all film materials; assigns material.filmLayer. */
  build(materials) {
    const list = materials.filter((m) => m.m.film > 0), n = Math.max(1, list.length); if (this.tex.depth < n * 2) { this.tex.destroy(); this.tex = this.gpu.texture({ size: [64, 64, n * 2], array: true, format: 'rgba16float' }); }
    if (!list.length) return; const F = new Float32Array(n * 12); list.forEach((x, i) => { const m = x.m, glass = m.type === 'glass', coat = !glass && m.coat > 0; let e = m.eta, k = m.k; if (!glass && !coat && !(e[0] > 0)) { const r = m.albedo.map((a) => Math.sqrt(Math.min(0.98, Math.max(0.001, a)))); e = r.map((v) => (1 + v) / (1 - v)); k = [0, 0, 0]; } if (coat) { e = [m.coatIor, m.coatIor, m.coatIor]; k = [0, 0, 0]; }
      const thin = glass && m.thin; F.set([...e, 0, ...k, 0, m.filmIor, m.filmMax, glass ? (thin ? 1 : m.ior) : 0, 0], i * 12); x.filmLayer = i * 2; });
    const b = this.gpu.buffer(F); (this.k ||= this.gpu.kernel({ label: 'pt-film', code: CODE })).over({ mats: b, wave: this.wave, dst: this.tex }, 64, 64, n * 2); this.gpu.flush(); b.destroy();
  }
  destroy() { this.tex.destroy(); this.wave.destroy(); }
}
