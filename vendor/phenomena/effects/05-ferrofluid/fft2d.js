/**
 * In-place 2D complex FFT (radix-2 Stockham in workgroup memory) on a storage buffer of N*N vec2f, N = 64..1024.
 * Standalone: needs only core/gpu.js. `inverse` is unnormalised (scale by 1/N^2 yourself).
 */
export class FFT2D {
  constructor(gpu, N) {
    this.N = N; const U = gpu.uniforms('FftU', { stride: 'u32', pitch: 'u32', sgn: 'f32' }); this.u = U;
    this.k = gpu.kernel({ label: 'fft', code: /* wgsl */`
${U.wgsl}
const N = ${N}u;
@group(0) @binding(0) var<uniform> fu: FftU;
@group(0) @binding(1) var<storage, read_write> data: array<vec2f>;
var<workgroup> w: array<vec2f, ${2 * N}>;
@compute @workgroup_size(64) fn main(@builtin(workgroup_id) g: vec3u, @builtin(local_invocation_index) li: u32) {
  let base = g.x * fu.pitch;
  for (var i = li; i < N; i += 64u) { w[i] = data[base + i * fu.stride]; }
  workgroupBarrier();
  var a = 0u; var b = N;
  for (var ns = 1u; ns < N; ns *= 2u) {
    for (var j = li; j < N / 2u; j += 64u) {
      let k = j % ns; let ang = fu.sgn * 3.14159265359 * f32(k) / f32(ns); let c = cos(ang); let s = sin(ang);
      let x = w[a + j]; let y0 = w[a + j + N / 2u]; let y = vec2f(c * y0.x - s * y0.y, c * y0.y + s * y0.x);
      let d = (j / ns) * 2u * ns + k; w[b + d] = x + y; w[b + d + ns] = x - y;
    }
    workgroupBarrier(); let t = a; a = b; b = t;
  }
  for (var i = li; i < N; i += 64u) { data[base + i * fu.stride] = w[a + i]; }
}` });
  }
  run(data, sgn) { const { N, u } = this; u.set({ stride: 1, pitch: N, sgn }); this.k.run({ fu: u, data }, N); u.set({ stride: N, pitch: 1, sgn }); this.k.run({ fu: u, data }, N); }
  forward(data) { this.run(data, -1); }
  inverse(data) { this.run(data, 1); }
  destroy() { this.u.destroy(); }
}
