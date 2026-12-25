/**
 * sun-surface.js: chromosphere / transition-region texture derived from the magnetogram. Fibrils are a line-integral convolution
 * along the horizontal field (active regions + a mixed-polarity network), baked to a cube map and a sharp patch around the pole.
 */
import { fieldWGSL } from './solar-field.js';
export const PATCH = 0.34; // half-extent of the detail patch, in tangent units
const bake = (out) => /* wgsl */`
#include <noise>
struct Currents { mid: array<vec4f, 1>, dl: array<vec4f, 1>, current: f32, count: u32 }
struct Bake { face: u32, row: u32, fine: f32, pad: f32 }
@group(0) @binding(0) var<uniform> k: Bake; @group(0) @binding(1) var<uniform> cur: Currents; @group(0) @binding(2) var<storage, read> charges: array<vec4f>; ${out}
${fieldWGSL}
// quiet-Sun flux: gradient of a supergranular potential, so fibrils radiate from network knots
fn quiet(p: vec3f) -> vec4f { let q = p + 0.012 * curl(p * 17.0); let a = gnoised(q * 21.0); let b = gnoised(q * 47.0 + 9.0); return vec4f(a.xyz + 0.9 * b.xyz, a.w + 0.4 * b.w); }
fn dirAt(p: vec3f) -> vec3f { let b = coronalField(p) * 0.055 + quiet(p).xyz * 0.55; let t = b - p * dot(b, p); return t / max(length(t), 1e-5); }
fn lic(p: vec3f, freq: f32, n: i32) -> f32 { var s = gnoise(p * freq); var w = 1.0; for (var g = -1.0; g < 2.0; g += 2.0) { var q = p; for (var i = 1; i <= n; i++) { q = normalize(q + g * dirAt(q) * 0.75 / freq); let k = 1.0 - f32(i) / f32(n + 1); s += k * gnoise(q * freq); w += k; } } return s / sqrt(w) * 1.3; }
fn surfaceAt(p: vec3f) -> vec4f { let bn = dot(coronalField(p), p); let q = quiet(p); let w = worley(p * 26.0 + 0.5 * vec3f(gnoise(p * 40.0), gnoise(p * 40.0 + 5.0), gnoise(p * 40.0 + 11.0))); let net = smoothstep(0.24, 0.02, w.y - w.x);
  return vec4f(bn * 0.001, lic(p, k.fine, 9), net * (0.6 + 0.6 * q.w), lic(p + 3.0 / k.fine, k.fine * 0.3, 7)); }`;
/** WGSL helper. Needs `surfCube: texture_cube<f32>`, `surfPatch: texture_2d<f32>`, `smp: sampler`. Returns (Bn, fine fibrils, network, coarse fibrils). */
export const surfaceWGSL = /* wgsl */`
fn sunMap(n: vec3f, px: f32) -> vec4f { let a = textureSampleLevel(surfCube, smp, n, log2(max(px * f32(textureDimensions(surfCube).x) * 0.64, 1.0))); if (n.y < 0.5) { return a; }
  let q = n.xz / n.y / ${PATCH}; let e = max(abs(q.x), abs(q.y)); if (e > 1.0) { return a; } let b = textureSampleLevel(surfPatch, smp, q * 0.5 + 0.5, log2(max(px * f32(textureDimensions(surfPatch).x) * ${(0.5 / PATCH).toFixed(3)}, 1.0))); return mix(a, b, smoothstep(1.0, 0.82, e)); }`;
export class SunSurface {
  constructor(gpu, { cube = 1536, patch = 2560 } = {}) {
    this.gpu = gpu; this.cube = gpu.texture({ size: [cube, cube, 6], cube: true, format: 'rgba16float', mips: true, label: 'sun-cube' }); this.patch = gpu.texture({ size: [patch, patch], format: 'rgba16float', mips: true, label: 'sun-patch' });
  }
  async bake(charges) {
    const g = this.gpu, U = g.uniforms('Bake', { face: 'u32', row: 'u32', fine: 'f32', pad: 'f32' }), cur = g.uniforms('Currents', { mid: 'vec4f[1]', dl: 'vec4f[1]', current: 'f32', count: 'u32' });
    const kc = g.kernel({ label: 'bake-cube', code: bake('@group(0) @binding(3) var dst: texture_storage_2d_array<rgba16float, write>;') + `@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) i0: vec3u) { let i = i0.xy + vec2u(0u, k.row); let s = textureDimensions(dst).x; if (any(i >= vec2u(s))) { return; } let u = (vec2f(i) + 0.5) / f32(s) * 2.0 - 1.0; var d = vec3f(1.0, -u.y, -u.x);
      switch k.face { case 1u: { d = vec3f(-1.0, -u.y, u.x); } case 2u: { d = vec3f(u.x, 1.0, u.y); } case 3u: { d = vec3f(u.x, -1.0, -u.y); } case 4u: { d = vec3f(u.x, -u.y, 1.0); } case 5u: { d = vec3f(-u.x, -u.y, -1.0); } default: {} } textureStore(dst, i, k.face, surfaceAt(normalize(d))); }` });
    const kp = g.kernel({ label: 'bake-patch', code: bake('@group(0) @binding(3) var dst: texture_storage_2d<rgba16float, write>;') + `@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) i0: vec3u) { let i = i0.xy + vec2u(0u, k.row); let s = textureDimensions(dst).x; if (any(i >= vec2u(s))) { return; } let u = ((vec2f(i) + 0.5) / f32(s) * 2.0 - 1.0) * ${PATCH}; textureStore(dst, i, surfaceAt(normalize(vec3f(u.x, 1.0, u.y)))); }` });
    const run = async (k, tex, face, fine, view) => { const s = tex.width; for (let row = 0; row < s; row += 256) { U.set({ face, row, fine }); k.over({ k: U, cur, charges, dst: view }, s, 256); await g.sync(); } };
    for (let f = 0; f < 6; f++) await run(kc, this.cube, f, this.cube.width * 0.21, this.cube.view({ mip: 0, dimension: '2d-array' })); await run(kp, this.patch, 0, this.patch.width * 0.36, this.patch.view({ mip: 0 }));
    g.mips(this.cube); g.mips(this.patch); await g.sync(); U.destroy(); cur.destroy(); return this;
  }
  destroy() { this.cube.destroy(); this.patch.destroy(); }
}
