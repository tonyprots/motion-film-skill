/**
 * gather.js: accumulates the sub-frames of a picture and removes the remaining Monte Carlo noise. Scene-independent; depends on core/gpu.js only.
 * The renderer splits its radiance into what is exact (never filtered) and what is sampled (filtered), so textures and shadow edges stay untouched:
 *   0 clean     rgb = noise-free radiance,           a = reflectance luma of the first surface
 *   1 diffuse   rgb = sampled diffuse radiance,  a = luma^2 / albedo
 *   2 specular  rgb = sampled reflections,       a = luma^2 / reflectance
 *   3 guide     x, y = two projections of the normal, z = surface id, w = albedo luma
 * The filter is an edge-avoiding a-trous wavelet (Dammertz et al. 2010) steered by the variance of the mean measured over the sub-frames (as in SVGF,
 * Schied et al. 2017). Guides are averages over the shutter as well, so motion blur and antialiasing survive.
 */
const F = 'rgba16float';
const common = /* wgsl */`
@group(0) @binding(0) var tD: texture_2d<f32>; @group(0) @binding(1) var tS: texture_2d<f32>; @group(0) @binding(2) var tG: texture_2d<f32>;
fn lum(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
@group(0) @binding(4) var tC: texture_2d<f32>;
struct Two { @location(0) d: vec4f, @location(1) s: vec4f }
`;
export class Gather {
  constructor(gpu, width, height, { passes = 4 } = {}) {
    this.gpu = gpu; this.passes = passes; const tex = (label) => gpu.texture({ label, size: [width, height], format: F });
    this.sum = ['clean', 'diffuse', 'specular', 'guide'].map(tex); this.pp = [0, 1].map((i) => [tex('d' + i), tex('s' + i)]);
    this.U = gpu.uniforms('GU', { n: 'f32', stride: 'i32', sigma: 'f32' });
    // mean and variance of the mean; diffuse is divided by the albedo, reflections by the reflectance: both are smooth across texture and silhouettes
    this.first = gpu.screen({ label: 'gather-moments', targets: [F, F], code: this.U.wgsl + common + /* wgsl */`
      @group(0) @binding(3) var<uniform> U: GU;
      fn weight(q: vec2i) -> vec2f { return max(vec2f(textureLoad(tG, q, 0).w, textureLoad(tC, q, 0).a) / U.n, vec2f(1e-4)); }
      @fragment fn fs(in: FsIn) -> Two {
        let c = vec2i(in.pos.xy); let hi = vec2i(textureDimensions(tD)) - 1; let k = 1.0 / U.n; let w0 = weight(c); var v = vec2f(0.0); var sum = vec2f(0.0); var top = w0; var mD = vec3f(0.0); var mS = mD;
        for (var y = -2; y <= 2; y++) { for (var x = -2; x <= 2; x++) {
          let q = clamp(c + vec2i(x, y), vec2i(0), hi); let w = weight(q); let D = textureLoad(tD, q, 0) * k; let S = textureLoad(tS, q, 0) * k; let m = vec2f(lum(D.rgb), lum(S.rgb)) / w; let e = f32((3 - abs(x)) * (3 - abs(y))); let h = e * w; mD += e * D.rgb; mS += e * S.rgb;
          v += h * select(max(vec2f(D.a, S.a) / w - m * m, vec2f(0.0)) * k, m * m * 0.6, U.n < 1.5); sum += h; top = max(top, w); } }
        v = v / sum * min(top / w0, vec2f(U.n)); // a surface seen by few sub-frames is known less well
        // on silhouettes the few samples of a surface are pooled with those of its neighbours
        let f = smoothstep(vec2f(0.9), vec2f(0.4), w0 / top); return Two(vec4f(mix(textureLoad(tD, c, 0).rgb * k / w0.x, mD / sum.x, f.x), v.x), vec4f(mix(textureLoad(tS, c, 0).rgb * k / w0.y, mS / sum.y, f.y), v.y));
      }` });
    this.wave = gpu.screen({ label: 'gather-atrous', targets: [F, F], code: this.U.wgsl + common + /* wgsl */`
      @group(0) @binding(3) var<uniform> U: GU;
      @fragment fn fs(in: FsIn) -> Two { let c = vec2i(in.pos.xy); let hi = vec2i(textureDimensions(tD)) - 1; let D = textureLoad(tD, c, 0); let S = textureLoad(tS, c, 0); let G = textureLoad(tG, c, 0) / U.n;
        let ld = lum(D.rgb); let ls = lum(S.rgb); let kd = 1.0 / (U.sigma * sqrt(max(D.a, 0.0)) + 0.012 * ld + 1e-4); let ks = 1.0 / (U.sigma * sqrt(max(S.a, 0.0)) + 0.012 * ls + 1e-4);
        var o = Two(D * 0.140625, S * 0.140625); o.d.a = D.a * 0.01977; o.s.a = S.a * 0.01977; var wd = 0.140625; var ws = wd;
        for (var y = -2; y <= 2; y++) { for (var x = -2; x <= 2; x++) { if (x == 0 && y == 0) { continue; } let q = c + vec2i(x, y) * U.stride; if (any(q < vec2i(0)) || any(q > hi)) { continue; }
          var h = array<f32, 3>(0.375, 0.25, 0.0625); let g = textureLoad(tG, q, 0) / U.n; let dn = g.xy - G.xy; let e = h[abs(x)] * h[abs(y)] * exp(-dot(dn, dn) * 24.0 - abs(g.z - G.z) * 4.0); if (e < 1e-5) { continue; }
          let a = textureLoad(tD, q, 0); let b = textureLoad(tS, q, 0); let u = e * exp(-abs(lum(a.rgb) - ld) * kd); let v = e * exp(-abs(lum(b.rgb) - ls) * ks);
          o.d += vec4f(a.rgb * u, a.a * u * u); o.s += vec4f(b.rgb * v, b.a * v * v); wd += u; ws += v; } }
        return Two(vec4f(o.d.rgb / wd, o.d.a / (wd * wd)), vec4f(o.s.rgb / ws, o.s.a / (ws * ws))); }` });
    this.join = gpu.screen({ label: 'gather-join', targets: [F], code: this.U.wgsl + common + /* wgsl */`
      @group(0) @binding(3) var<uniform> U: GU;
      @fragment fn fs(in: FsIn) -> @location(0) vec4f { let c = vec2i(in.pos.xy); let a = max(textureLoad(tG, c, 0).w / U.n, 1e-4); let C = textureLoad(tC, c, 0); return vec4f(C.rgb + U.n * (textureLoad(tD, c, 0).rgb * a + textureLoad(tS, c, 0).rgb * max(C.a / U.n, 1e-4)), 1.0); }` });
    this.black = gpu.screen({ label: 'gather-hold', targets: [F], code: `@fragment fn fs(in: FsIn) -> @location(0) vec4f { return vec4f(0.0, 0.0, 0.0, 1.0); }` });
  }
  /** Targets for a gpu.screen / gpu.raster that draws one sub-frame. */
  static get targets() { return [0, 1, 2, 3].map(() => ({ format: F, blend: 'add' })); }
  /** draw(pass) records sub-frame `sub`. The host averages N equal weights, so the finished picture is delivered N-fold with the last one. */
  add(draw, sub, N, target) {
    const p = this.gpu.pass(this.sum, sub ? { load: true } : { clear: [0, 0, 0, 0] }); draw(p); p.end(); if (sub < N - 1) { this.black.full({}, target); return; }
    const [C, D, S, G] = this.sum, U = this.U; let a = this.pp[0], b = this.pp[1]; U.set({ n: N, stride: 1, sigma: 2.5 }); this.first.full({ tC: C, tD: D, tS: S, tG: G, U }, a);
    for (let i = 0; i < this.passes; i++) { U.set({ stride: 1 << i }); this.wave.full({ tD: a[0], tS: a[1], tG: G, U }, b); [a, b] = [b, a]; }
    this.join.full({ tC: C, tD: a[0], tS: a[1], tG: G, U }, target);
  }
  dispose() { [...this.sum, ...this.pp.flat()].forEach((t) => t.destroy()); this.U.destroy(); }
}
