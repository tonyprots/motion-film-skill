/** lib/mpm/scan.js — exclusive prefix sum over a u32 buffer, in place, any length (256-way tree). */
export class PrefixSum {
  constructor(gpu, n) {
    this.gpu = gpu; this.levels = []; let k = n; while (k > 1) { k = Math.ceil(k / 256); this.levels.push({ n: k, buf: gpu.buffer(k * 4) }); } this.n = n;
    this.us = [n, ...this.levels.map((l) => l.n)].map((c) => gpu.uniforms('ScanU', { n: 'u32' }, { n: c }));
    const head = this.us[0].wgsl + `@group(0) @binding(0) var<uniform> u: ScanU; @group(0) @binding(1) var<storage, read_write> a: array<u32>; @group(0) @binding(2) var<storage, read_write> b: array<u32>;`;
    this.up = gpu.kernel({ label: 'scanUp', code: head + `@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) { let i0 = id.x * 256u; if (i0 >= u.n) { return; } var s = 0u; for (var i = i0; i < min(i0 + 256u, u.n); i++) { s += a[i]; } b[id.x] = s; }` });
    this.down = gpu.kernel({ label: 'scanDown', code: head + `@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) { let i0 = id.x * 256u; if (i0 >= u.n) { return; } var s = b[id.x]; for (var i = i0; i < min(i0 + 256u, u.n); i++) { let t = a[i]; a[i] = s; s += t; } }` });
  }
  run(buf) {
    const L = this.levels, at = (i) => (i ? L[i - 1].buf : buf), cnt = (i) => (i ? L[i - 1].n : this.n);
    for (let i = 0; i < L.length; i++) this.up.over({ u: this.us[i], a: at(i), b: L[i].buf }, Math.ceil(cnt(i) / 256)); this.gpu.clear(L[L.length - 1].buf);
    for (let i = L.length - 1; i >= 0; i--) this.down.over({ u: this.us[i], a: at(i), b: L[i].buf }, Math.ceil(cnt(i) / 256));
  }
  destroy() { this.levels.forEach((l) => l.buf.destroy()); this.us.forEach((u) => u.destroy()); }
}
