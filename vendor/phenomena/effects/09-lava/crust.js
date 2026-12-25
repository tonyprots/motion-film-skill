/**
 * crust.js — the skin of cooling basalt, no scene knowledge.
 *  - RopePatterns: folds of a stiff skin on a viscous fluid under compression (anisotropic Swift–Hohenberg equation), solved once on the GPU into a texture array.
 *  - crustWgsl: skin temperature against age, three-band Planck radiance, rope relief and the surface detail / shading inputs.
 */
const W = 512, H = 256;

/** Buckling patterns. `texture` is a W×H×layers rgba16float array: x = fold displacement in about [-1,1]. The compression axis is +x and bends into festoons away from the centre line. */
export class RopePatterns {
  constructor(gpu, { layers = 6, seed = 1, steps = 4200 } = {}) {
    this.gpu = gpu; this.layers = layers; const n = W * H * layers;
    const a = [gpu.buffer(n * 4), gpu.buffer(n * 4)], lap = gpu.buffer(n * 4); this.texture = gpu.texture({ label: 'ropes', size: [W, H, layers], format: 'rgba16float', array: true });
    const code = /* wgsl */`
      #include <noise>
      @group(0) @binding(0) var<storage, read> src: array<f32>; @group(0) @binding(1) var<storage, read_write> dst: array<f32>; @group(0) @binding(2) var<storage, read_write> lapOut: array<f32>; @group(0) @binding(3) var<storage, read> lapIn: array<f32>; @group(0) @binding(4) var outTex: texture_storage_2d_array<rgba16float, write>;
      const S = vec2i(${W}, ${H});
      fn id(p: vec2i, l: u32) -> u32 { let q = vec2i((p.x + S.x) % S.x, clamp(p.y, 0, S.y - 1)); return u32(q.x + S.x * q.y) + l * u32(S.x * S.y); }
      // local wavelength: skin that has thickened folds at a longer wavelength
      fn k2(p: vec2i, l: u32) -> f32 { let n = gnoise(vec3f(vec2f(p) / vec2f(150.0, 90.0), f32(l) * 7.3 + ${seed}.5)); let lam = 9.5 * exp2(clamp(0.45 * n + 0.12 * f32(l % 3u) - 0.12, -0.28, 0.24)); return pow(6.2831853 / lam, 2.0); }
      @compute @workgroup_size(8, 8, 1) fn init(@builtin(global_invocation_id) g: vec3u) { let p = vec2i(g.xy); dst[id(p, g.z)] = 0.25 * (hash31(vec3i(p, i32(g.z) + ${seed * 17})) - 0.5); }
      @compute @workgroup_size(8, 8, 1) fn laplace(@builtin(global_invocation_id) g: vec3u) { let p = vec2i(g.xy); let l = g.z; let c = src[id(p, l)];
        let e = src[id(p + vec2i(1, 0), l)] + src[id(p - vec2i(1, 0), l)] + src[id(p + vec2i(0, 1), l)] + src[id(p - vec2i(0, 1), l)]; let d = src[id(p + vec2i(1, 1), l)] + src[id(p - vec2i(1, 1), l)] + src[id(p + vec2i(1, -1), l)] + src[id(p + vec2i(-1, 1), l)];
        lapOut[id(p, l)] = c + ((4.0 * e + d - 20.0 * c) / 6.0) / k2(p, l); }
      @compute @workgroup_size(8, 8, 1) fn grow(@builtin(global_invocation_id) g: vec3u) { let p = vec2i(g.xy); let l = g.z; let c = src[id(p, l)]; let k = k2(p, l);
        let m = lapIn[id(p, l)]; let e = lapIn[id(p + vec2i(1, 0), l)] + lapIn[id(p - vec2i(1, 0), l)] + lapIn[id(p + vec2i(0, 1), l)] + lapIn[id(p - vec2i(0, 1), l)]; let d = lapIn[id(p + vec2i(1, 1), l)] + lapIn[id(p - vec2i(1, 1), l)] + lapIn[id(p + vec2i(1, -1), l)] + lapIn[id(p + vec2i(-1, 1), l)];
        let bend = m + ((4.0 * e + d - 20.0 * m) / 6.0) / k;                       // (1 + ∇²/k²)² w
        let z = (f32(p.y) + 0.5) / f32(S.y) * 2.0 - 1.0; let wob = gnoise(vec3f(vec2f(p) / 70.0, f32(l) * 3.1 + 40.0)); let t = normalize(vec2f(-1.5 * z - 0.55 * wob, 1.0)); // fold axis
        let xx = src[id(p + vec2i(1, 0), l)] + src[id(p - vec2i(1, 0), l)] - 2.0 * c; let yy = src[id(p + vec2i(0, 1), l)] + src[id(p - vec2i(0, 1), l)] - 2.0 * c; let xy = 0.25 * (src[id(p + vec2i(1, 1), l)] + src[id(p - vec2i(1, 1), l)] - src[id(p + vec2i(1, -1), l)] - src[id(p + vec2i(-1, 1), l)]);
        let along = t.x * t.x * xx + 2.0 * t.x * t.y * xy + t.y * t.y * yy;
        dst[id(p, l)] = clamp(c + 1.5 / (pow(1.0 - 8.0 / k, 2.0) + 60.0) * (0.75 * c + 0.35 * c * c - c * c * c - bend + 1.6 * along / k), -2.0, 2.0); }
      @compute @workgroup_size(8, 8, 1) fn store(@builtin(global_invocation_id) g: vec3u) { textureStore(outTex, vec2i(g.xy), g.z, vec4f(clamp(src[id(vec2i(g.xy), g.z)], -1.2, 1.2), 0.0, 0.0, 1.0)); }`;
    const K = (entry) => gpu.kernel({ code, entry, label: 'ropes-' + entry }), N = [W, H, layers];
    this.run = async () => { K('init').over({ dst: a[0] }, N); const L = K('laplace'), G = K('grow'); for (let i = 0; i < steps; i++) { L.over({ src: a[i & 1], lapOut: lap }, N); G.over({ src: a[i & 1], dst: a[1 - (i & 1)], lapIn: lap }, N); if (i % 200 === 199) await gpu.sync(); } K('store').over({ src: a[steps & 1], outTex: this.texture }, N); await gpu.sync(); for (const b of [...a, lap]) b.destroy(); return this; };
  }
  dispose() { this.texture.destroy?.(); }
}

/** Needs `#include <noise>` and `#include <pbr>` in the including shader. All lengths in metres, temperatures in kelvin. */
export const crustWgsl = /* wgsl */`
const T_MELT = 1423.0;
// Three-band Planck radiance relative to fresh melt; the hue shift from yellow-orange to deep red is the Wien exponent, not a gradient.
fn planck3(T: f32) -> vec3f { return vec3f(1.0, 0.2135, 0.020) * exp(-vec3f(23587.0, 26400.0, 30942.0) * (1.0 / max(T, 300.0) - 1.0 / T_MELT)); }
// Radiating skin over a hot interior: logarithmic in time (form of Hon et al. 1994). rate = kelvin per decade, tau = seconds.
fn skinTemperature(age: f32, rate: f32, tau: f32) -> f32 { return max(T_MELT - rate * log2(1.0 + max(age, 0.0) / tau) * 0.30103, 420.0); }
// Cubic B-spline fetch: the pattern is coarse next to a render mesh.
fn ropeAt(t: texture_2d_array<f32>, s: sampler, uv: vec2f, layer: i32) -> f32 { let sz = vec2f(textureDimensions(t).xy); let p = uv * sz - 0.5; let f = fract(p); let b = floor(p) + 0.5; let a = 1.0 - f; let w0 = a * a * a / 6.0; let w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0; let w3 = f * f * f / 6.0; let w2 = 1.0 - w0 - w1 - w3; let g0 = w0 + w1; let g1 = w2 + w3; let q0 = (b - 1.0 + w1 / g0) / sz; let q1 = (b + 1.0 + w3 / g1) / sz;
  return 1.25 * (g0.y * (g0.x * textureSampleLevel(t, s, q0, layer, 0.0).x + g1.x * textureSampleLevel(t, s, vec2f(q1.x, q0.y), layer, 0.0).x) + g1.y * (g0.x * textureSampleLevel(t, s, vec2f(q0.x, q1.y), layer, 0.0).x + g1.x * textureSampleLevel(t, s, q1, layer, 0.0).x)); }
// Rounded cords with tight creases from the buckling amplitude.
fn ropeProfile(w: f32) -> f32 { return pow(0.5 + 0.5 * tanh(1.35 * w), 0.62); }
`;
