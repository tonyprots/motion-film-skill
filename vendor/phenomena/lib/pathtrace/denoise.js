/**
 * lib/pathtrace/denoise.js — variance-guided edge-aware à-trous wavelet filter (after SVGF, Schied et al. 2017 and Dammertz et al. 2010),
 * working on albedo-demodulated radiance, guided by normal, plane distance, albedo and the measured per-pixel variance. Converged pixels are left alone.
 */
export class Denoiser {
  constructor(gpu, width, height) {
    this.gpu = gpu; this.width = width; this.height = height; const size = [width, height], t = () => gpu.texture({ size, format: 'rgba16float' });
    this.pp = gpu.pingpong({ size, format: 'rgba16float' }); this.guide = t(); this.alb = t(); this.U = gpu.uniforms('DnU', { eye: 'vec3f', step: 'i32', right: 'vec3f', sigL: 'f32', up: 'vec3f', sigN: 'f32', fwd: 'vec3f', sigZ: 'f32', res: 'vec2f', tanH: 'f32', aspect: 'f32', gain: 'f32', despike: 'f32', edge: 'f32' });
    const head = `#include <color>\n${this.U.wgsl}@group(0) @binding(0) var<uniform> u: DnU;\n`;
    this.kPrep = gpu.kernel({ label: 'pt-dn-prep', code: head + /* wgsl */`
@group(0) @binding(1) var<storage, read> acc: array<vec4f>;
@group(0) @binding(2) var oCol: texture_storage_2d<rgba16float, write>;
@group(0) @binding(3) var oGuide: texture_storage_2d<rgba16float, write>;
@group(0) @binding(4) var oAlb: texture_storage_2d<rgba16float, write>;
fn at(p: vec2i) -> u32 { let q = clamp(p, vec2i(0), vec2i(u.res) - 1); return u32(q.y * i32(u.res.x) + q.x) * 4u; }
fn albedo(i: u32) -> vec3f { return clamp(acc[i + 1u].rgb / max(acc[i].w, 1.0), vec3f(0.02), vec3f(4.0)); }
fn irr(i: u32) -> vec3f { return max(acc[i].rgb / max(acc[i].w, 1.0), vec3f(0.0)) / albedo(i); }
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) { let p = vec2i(id.xy); if (any(p >= vec2i(u.res))) { return; } let i = at(p); let n = max(acc[i].w, 1.0); let a = albedo(i); var c = irr(i);
  let m = luma(acc[i].rgb / n); let la = max(luma(a), 0.02); var v = max(acc[i + 3u].x / n - m * m, 0.0) / (max(n - 1.0, 1.0) * la * la);
  var s = 0.0; var s2 = 0.0; var hi = 0.0; var hi2 = 0.0; for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) { if (x == 0 && y == 0) { continue; } let l = luma(irr(at(p + vec2i(x, y)))); s += l; s2 += l * l; if (l > hi) { hi2 = hi; hi = l; } else { hi2 = max(hi2, l); } } }
  let av = s / 8.0; let sv = max(s2 / 8.0 - av * av, 0.0); if (n < 8.0) { v = max(v, sv * (1.0 - (n - 1.0) / 8.0)); }
  let l = luma(c); if (u.despike > 0.0 && l > hi2 * 1.5 && v > 0.01 * l * l) { let k = max(hi2 * 1.5, 1e-4) / l; c *= k; v *= k * k; }
  let g = acc[i + 2u]; let nl = length(g.xyz); var nn = vec3f(0.0); if (nl > 0.0) { nn = g.xyz / nl; } textureStore(oCol, p, vec4f(min(c, vec3f(6e4)), min(v, 6e4))); textureStore(oGuide, p, vec4f(nn, min(g.w / n, 6e4))); textureStore(oAlb, p, vec4f(a, acc[i + 1u].w / n)); }` });
    this.kAtrous = gpu.kernel({ label: 'pt-dn-atrous', code: head + /* wgsl */`
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var guide: texture_2d<f32>;
@group(0) @binding(3) var alb: texture_2d<f32>;
@group(0) @binding(4) var dst: texture_storage_2d<rgba16float, write>;
fn dir(p: vec2i) -> vec3f { let q = ((vec2f(p) + 0.5) / u.res * 2.0 - 1.0) * vec2f(1.0, -1.0); return normalize(u.fwd + u.right * (q.x * u.aspect * u.tanH) + u.up * (q.y * u.tanH)); }
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) { let p = vec2i(id.xy); let r = vec2i(u.res); if (any(p >= r)) { return; } let c = textureLoad(src, p, 0); let g = textureLoad(guide, p, 0); let a = textureLoad(alb, p, 0); let P = dir(p) * g.w;
  var gv = 0.0; var gw = 0.0; for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) { let q = p + vec2i(x, y); if (any(q < vec2i(0)) || any(q >= r)) { continue; } let w = 1.0 / f32(1 << u32(abs(x) + abs(y))); gv += w * textureLoad(src, q, 0).w; gw += w; } }
  let lc = luma(c.rgb); let sl = u.sigL * sqrt(max(gv / gw, 0.0)) + 1e-5; let px = max(g.w, 1e-3) * u.tanH * 2.0 / u.res.y;
  var k = array<f32, 3>(0.375, 0.25, 0.0625); var sc = c.rgb * 0.140625; var sv = c.w * 0.140625 * 0.140625; var sw = 0.140625;
  for (var y = -2; y <= 2; y++) { for (var x = -2; x <= 2; x++) { if (x == 0 && y == 0) { continue; } let q = p + vec2i(x, y) * u.step; if (any(q < vec2i(0)) || any(q >= r)) { continue; }
    let d = textureLoad(src, q, 0); let h = textureLoad(guide, q, 0); let b = textureLoad(alb, q, 0); var w = k[abs(x)] * k[abs(y)];
    let both = dot(g.xyz, g.xyz) + dot(h.xyz, h.xyz); if (both > 0.5) { w *= pow(max(dot(g.xyz, h.xyz), 0.0), u.sigN); w *= exp(-abs(dot(g.xyz, dir(q) * h.w - P)) / (u.sigZ * px * f32(u.step) + 1e-6)); }
    let da = a.rgb - b.rgb; w *= exp(-dot(da, da) * 40.0 - abs(luma(d.rgb) - lc) / sl); sc += d.rgb * w; sv += d.w * w * w; sw += w; } }
  textureStore(dst, p, vec4f(sc / sw, sv / (sw * sw))); }` });
    // Remodulation, then a 5x5 colour filter whose tolerance is the measured variance: only pixels that mix several surfaces (defocused or antialiased edges) are still noisy here
    this.draw = gpu.screen({ label: 'pt-dn-out', code: head + /* wgsl */`@group(0) @binding(1) var src: texture_2d<f32>; @group(0) @binding(2) var alb: texture_2d<f32>; @group(0) @binding(3) var<storage, read> acc: array<vec4f>;
fn noise(q: vec2i) -> f32 { let i = u32(q.y * i32(u.res.x) + q.x) * 4u; let n = max(acc[i].w, 2.0); let m = luma(acc[i].rgb / n); return max(acc[i + 3u].x / n - m * m, 0.0) / (n - 1.0); }
@fragment fn fs(in: FsIn) -> @location(0) vec4f { let p = vec2i(in.pos.xy); let a = textureLoad(alb, p, 0); let c = textureLoad(src, p, 0).rgb * a.rgb; let vp = noise(p); var sc = c; var sw = 1.0;
  if (u.edge > 0.0) { for (var y = -2; y <= 2; y++) { for (var x = -2; x <= 2; x++) { let q = p + vec2i(x, y); if ((x == 0 && y == 0) || any(q < vec2i(0)) || any(q >= vec2i(u.res))) { continue; }
    let d = textureLoad(src, q, 0).rgb * textureLoad(alb, q, 0).rgb; let e = d - c; let w = exp(-0.4 * f32(x * x + y * y) - dot(e, e) / (u.edge * 6.0 * min(vp, noise(q) * 4.0) + 1e-9)); sc += d * w; sw += w; } } }
  return vec4f(sc / sw * u.gain, a.a); }` });
  }
  /** Filter `accum` into `target`. iterations 1..6; strength scales the luminance tolerance; despike removes isolated fireflies; edge (0 = off) scales the final filter on mixed pixels. */
  run(accum, target, cam, { iterations = 5, strength = 1, normalPower = 64, despike = true, edge = 1, gain = 1 } = {}) {
    const { gpu, U, pp, guide, alb } = this, size = [this.width, this.height]; U.set({ ...cam, res: size, sigL: 3 * strength, sigN: normalPower, sigZ: 1.5, gain, despike: despike ? 1 : 0, edge });
    this.kPrep.over({ u: U, acc: accum, oCol: pp.write, oGuide: guide, oAlb: alb }, size); pp.swap();
    for (let i = 0; i < iterations; i++) { U.set({ step: 1 << i }); this.kAtrous.over({ u: U, src: pp.read, guide, alb, dst: pp.write }, size); pp.swap(); }
    this.draw.full({ u: U, src: pp.read, alb, acc: accum }, target, { clear: [0, 0, 0, 0] });
  }
  destroy() { this.pp.destroy(); this.guide.destroy(); this.alb.destroy(); this.U.destroy(); }
}
