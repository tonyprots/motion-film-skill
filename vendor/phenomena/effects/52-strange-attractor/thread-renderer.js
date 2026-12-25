/**
 * thread-renderer.js — draws millions of thread segments with sorted-looking transparency and noise-free depth of field, without sorting.
 *  - Each thread is one triangle strip. Thinner than a pixel, it keeps its true coverage; out of focus, it widens by its circle of confusion and thins by the same factor.
 *  - Fragments go to depth slabs (one render target each) with linear weights; slabs store optical depth and emission x optical depth, and are composited front to back. Weights are continuous, so nothing pops.
 */
export class ThreadRenderer {
  /** @param {object} o { width, height, slabs: 4 | 8 } */
  constructor(gpu, { width, height, slabs = 8 }) {
    this.gpu = gpu; this.slabs = slabs; this.per = Math.min(slabs, 8, gpu.device.limits.maxColorAttachmentBytesPerSample >= 64 ? 8 : 4); this.width = width; this.height = height;
    this.tex = Array.from({ length: slabs }, (_, i) => gpu.texture({ size: [width, height], format: 'rgba16float', label: 'slab' + i })); this.out = gpu.texture({ size: [width, height], format: 'rgba16float', label: 'threads' });
    this.U = gpu.uniforms('ThreadU', { res: 'vec2f', z0: 'f32', z1: 'f32', width: 'f32', opacity: 'f32', aperture: 'f32', mirrorY: 'f32', points: 'u32', first: 'f32', mirror: 'f32', nearFade: 'f32' });
    const p = this.per, code = /* wgsl */`#include <view>
${this.U.wgsl}
@group(0) @binding(0) var<uniform> view: View; @group(0) @binding(1) var<uniform> u: ThreadU; @group(0) @binding(2) var<storage, read> pos: array<vec4f>; @group(0) @binding(3) var<storage, read> col: array<vec2u>;
struct V { @builtin(position) pos: vec4f, @location(0) side: f32, @location(1) @interpolate(linear) c: vec4f, @location(2) @interpolate(linear) slab: f32 };
fn clipOf(i: u32) -> vec4f { var p = pos[i].xyz; if (u.mirror > 0.5) { p.y = 2.0 * u.mirrorY - p.y; } return view.viewProj * vec4f(p, 1.0); }
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) line: u32) -> V {
  let k = vi >> 1u; let b = line * u.points; let c = clipOf(b + k); var o: V; o.side = f32(vi & 1u) * 2.0 - 1.0; let z = c.w; let data = col[b + k]; let e = vec4f(unpack2x16float(data.x), unpack2x16float(data.y));
  let s = log(max(z, 1e-3) / u.z0) / log(u.z1 / u.z0); o.slab = clamp(s, 0.0, 1.0) * ${(slabs - 1).toFixed(1)}; let lo = o.slab - u.first;
  if (z < u.nearFade * 0.3 || e.w <= 0.0 || lo < -2.5 || lo > ${p}.0 + 1.5) { o.pos = vec4f(2.0, 2.0, 2.0, 1.0); return o; }
  let a = clipOf(b + max(k, 1u) - 1u); let n = clipOf(b + min(k + 1u, u.points - 1u)); let h = u.res * 0.5;
  var d = n.xy / max(n.w, 1e-3) * h - a.xy / max(a.w, 1e-3) * h; let dl = length(d); d = select(vec2f(1.0, 0.0), d / dl, dl > 1e-5);
  let px = u.res.y / (2.0 * view.tanHalfFov * z); let w = 0.5 * u.width * px; let coc = u.aperture * abs(z - view.focus) / view.focus * px * 0.5;
  let sig = sqrt(w * w * 0.36 + 0.2 + coc * coc); // sigma of the projected thread, pixels
  let fade = smoothstep(u.nearFade * 0.4, u.nearFade, z);
  o.c = vec4f(e.rgb, e.w * fade * u.opacity * 2.0 * w / (2.5066 * sig));
  o.pos = vec4f((c.xy / z * h + vec2f(-d.y, d.x) * o.side * sig * 2.4) / h, 0.5, 1.0); return o; }
struct F { ${Array.from({ length: p }, (_, i) => `@location(${i}) s${i}: vec4f`).join(', ')} }
@fragment fn fs(i: V) -> F { let x = i.side * 2.4; let tau = i.c.w * max(exp(-0.5 * x * x) - 0.056, 0.0) * 1.06; let v = vec4f(i.c.rgb * tau, tau); let s = i.slab - u.first; var o: F; ${Array.from({ length: p }, (_, i) => `o.s${i} = v * max(1.0 - abs(s - ${i}.0), 0.0);`).join(' ')} return o; }`;
    this.pipe = gpu.raster({ label: 'threads', code, topology: 'triangle-strip', targets: Array(p).fill({ format: 'rgba16float', blend: 'add' }) });
    this.comp = gpu.screen({ label: 'thread-composite', code: `${this.tex.map((_, i) => `@group(0) @binding(${i}) var s${i}: texture_2d<f32>;`).join(' ')}
fn over(c: vec4f, s: vec4f) -> vec4f { let k = exp(-s.a); return vec4f(c.rgb + c.a * s.rgb * select((1.0 - k) / max(s.a, 1e-6), 1.0 - 0.5 * s.a, s.a < 1e-3), c.a * k); }
@fragment fn fs(in: FsIn) -> @location(0) vec4f { let p = vec2i(in.pos.xy); var c = vec4f(0.0, 0.0, 0.0, 1.0); ${this.tex.map((_, i) => `c = over(c, textureLoad(s${i}, p, 0));`).join(' ')} return c; }` });
  }
  /** Result: `out` = premultiplied radiance, a = transmittance of what lies behind. range: [near, far] distances spanned by the slabs. */
  render({ view, positions, colors, lines, points, width, opacity = 1, aperture = 0, range, nearFade = 0.5, mirrorY = null }) {
    for (let f = 0; f < this.slabs; f += this.per) {
      this.U.set({ res: [this.width, this.height], z0: range[0], z1: range[1], width, opacity, aperture, points, first: f, mirror: mirrorY == null ? 0 : 1, mirrorY: mirrorY || 0, nearFade });
      const p = this.gpu.pass(this.tex.slice(f, f + this.per)); this.pipe.draw(p, { view, u: this.U, pos: positions, col: colors }, points * 2, lines); p.end();
    }
    this.comp.full(Object.fromEntries(this.tex.map((t, i) => ['s' + i, t])), this.out); return this.out;
  }
  destroy() { this.tex.forEach((t) => t.destroy()); this.out.destroy(); this.U.destroy(); }
}
