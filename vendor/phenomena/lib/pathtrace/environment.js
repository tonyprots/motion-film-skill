/** lib/pathtrace/environment.js — procedural equirect environments and the importance-sampling tables shared by all tracers. */
import { TABLES as T } from './wgsl/integrator.js';
/**
 * Render a WGSL sky/studio into an equirect rgba16float Tex.
 * `wgsl` must define `fn env(d: vec3f) -> vec3f` (linear HDR radiance for a world direction). Chunks may be #included.
 */
export class Environment {
  constructor(gpu, { wgsl, size = [1024, 512], uniforms = null, label = 'pt-env' }) {
    this.gpu = gpu; this.tex = gpu.texture({ label, size, format: 'rgba16float' }); this.uniforms = uniforms; this.version = 0;
    this.draw = gpu.screen({ label, code: `${uniforms ? uniforms.wgsl + `@group(0) @binding(0) var<uniform> u: ${uniforms.name};` : ''}\n${wgsl}\n@fragment fn fs(in: FsIn) -> @location(0) vec4f { let ph = (in.uv.x - 0.5) * 6.28318530718; let th = in.uv.y * 3.14159265359; return vec4f(env(vec3f(sin(th) * cos(ph), cos(th), sin(th) * sin(ph))), 1.0); }` });
    this.update();
  }
  /** Re-render (after changing uniforms); importance tables follow at the next PathTracer.render. */
  update() { this.draw.full({ u: this.uniforms }, this.tex, { clear: [0, 0, 0, 1] }); this.version++; return this; }
  destroy() { this.tex.destroy(); }
}
const cie = (w) => { const g = (m, a, b) => { const t = (w - m) * (w < m ? a : b); return Math.exp(-0.5 * t * t); }; const X = 1.056 * g(599.8, 0.0264, 0.0323) + 0.362 * g(442, 0.0624, 0.0374) - 0.065 * g(501.1, 0.049, 0.0382), Y = 0.821 * g(568.8, 0.0213, 0.0247) + 0.286 * g(530.9, 0.0613, 0.0322), Z = 1.217 * g(437, 0.0845, 0.0278) + 0.681 * g(459, 0.0385, 0.0725); return [3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z, -0.969266 * X + 1.8760108 * Y + 0.041556 * Z, 0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z]; };
/** Importance-sampled wavelengths: entries [nm, r, g, b]; the mean weight over uniform u is exactly (1,1,1). */
export function waveTable(n = T.WAVES) {
  const N = 4096, lo = 390, hi = 710, c = [], cdf = [0]; for (let i = 0; i < N; i++) { const w = lo + (hi - lo) * (i + 0.5) / N, r = cie(w); c.push(r); cdf.push(cdf[i] + Math.abs(r[0]) + Math.abs(r[1]) + Math.abs(r[2]) + 0.02); }
  const inv = (u) => { let i = 0; const t = u * cdf[N]; let a = 0, b = N; while (b - a > 1) { const m = (a + b) >> 1; if (cdf[m] <= t) a = m; else b = m; } i = a; const f = (t - cdf[i]) / (cdf[i + 1] - cdf[i]); return { w: lo + (hi - lo) * (i + f) / N, r: c[i], p: cdf[i + 1] - cdf[i] }; };
  const out = new Float32Array((n + 1) * 4), sum = [0, 0, 0]; for (let i = 0; i <= n; i++) { const e = inv(Math.min(i / n, 0.999999)); out[i * 4] = e.w; for (let k = 0; k < 3; k++) { out[i * 4 + 1 + k] = e.r[k] / e.p; sum[k] += out[i * 4 + 1 + k] * (i === 0 || i === n ? 0.5 : 1) / n; } }
  for (let i = 0; i <= n; i++) for (let k = 0; k < 3; k++) out[i * 4 + 1 + k] /= sum[k]; return out;
}
export class EnvTables {
  constructor(gpu) {
    this.gpu = gpu; const words = T.ENV + (T.EH + 1) + (T.EW + 1) * T.EH; this.buf = gpu.buffer(words * 4); gpu.write(this.buf, waveTable(), T.WAVE * 4);
    const code = /* wgsl */`
#include <color>
@group(0) @binding(0) var<storage, read_write> t: array<f32>;
@group(0) @binding(1) var env: texture_2d<f32>;
@group(0) @binding(2) var smp: sampler;
const W = ${T.EW}u; const H = ${T.EH}u; const ME = ${T.ENV}u; const CD = ${T.ENV + T.EH + 1}u;
@compute @workgroup_size(1) fn rows(@builtin(workgroup_id) id: vec3u) { let j = id.x; let r = CD + j * (W + 1u); var s = 0.0; t[r] = 0.0; let st = sin((f32(j) + 0.5) / f32(H) * 3.14159265);
  for (var i = 0u; i < W; i++) { var l = 0.0; for (var k = 0u; k < 4u; k++) { l += 0.25 * luma(textureSampleLevel(env, smp, (vec2f(f32(i), f32(j)) + 0.25 + 0.5 * vec2f(f32(k & 1u), f32(k >> 1u))) / vec2f(f32(W), f32(H)), 0.0).rgb); } s += min(l, 1e6) + 1e-5; t[r + i + 1u] = s; }
  for (var i = 1u; i <= W; i++) { t[r + i] /= s; } t[r + W] = 1.0; t[ME + j + 1u] = s * st; }
@compute @workgroup_size(1) fn marginal() { var s = 0.0; t[ME] = 0.0; for (var j = 1u; j <= H; j++) { s += t[ME + j]; t[ME + j] = s; } for (var j = 1u; j <= H; j++) { t[ME + j] /= s; } t[ME + H] = 1.0; t[0] = s * 19.7392088 / f32(W * H); }`;
    this.kRows = gpu.kernel({ code, entry: 'rows', label: 'pt-env-rows' }); this.kMarg = gpu.kernel({ code, entry: 'marginal', label: 'pt-env-marginal' });
  }
  /** Rebuild the CDF; resolves to the integral of luminance over the sphere. */
  async build(tex) { const b = { t: this.buf, env: tex.view({ mip: 0 }), smp: this.gpu.samplers.env }; this.kRows.run(b, T.EH); this.kMarg.run(b); return (await this.gpu.read(this.buf, Float32Array, 16))[0]; }
  destroy() { this.buf.destroy(); }
}
