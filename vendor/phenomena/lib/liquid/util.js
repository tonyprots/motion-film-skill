/** Small GPU helpers shared by the liquid modules. Needs only core/gpu.js. */

/** Several dispatches inside one compute pass (WebGPU inserts the barriers). Far cheaper than one pass per kernel. */
export class Batch {
  constructor(gpu, label) { this.p = gpu.enc.beginComputePass({ label }); }
  run(k, binds, x = 1, y = 1, z = 1) { this.p.setPipeline(k.pipeline); k.bind(this.p, binds); this.p.dispatchWorkgroups(x, y, z); return this; }
  over(k, binds, n) { return this.run(k, binds, Math.ceil(n[0] / k.wg[0]), Math.ceil(n[1] / k.wg[1]), Math.ceil(n[2] / k.wg[2])); }
  indirect(k, binds, buffer, offset = 0) { this.p.setPipeline(k.pipeline); k.bind(this.p, binds); this.p.dispatchWorkgroupsIndirect(buffer, offset); return this; }
  end() { this.p.end(); }
}

/** In-place exclusive prefix sum of u32 (reduce, then scan; radix 256). `buffer` must hold `padded(n)` elements. */
export class PrefixSum {
  static padded(n) { return Math.ceil(n / 256) * 256; }
  constructor(gpu, n) {
    this.gpu = gpu; this.sizes = [PrefixSum.padded(n)]; while (this.sizes.at(-1) > 256) this.sizes.push(PrefixSum.padded(this.sizes.at(-1) / 256));
    this.sums = this.sizes.slice(1).map((s) => gpu.buffer(s * 4)); this.sums.push(gpu.buffer(1024));
    const code = /* wgsl */`
      @group(0) @binding(0) var<storage, read_write> a: array<u32>;
      @group(0) @binding(1) var<storage, read_write> up: array<u32>;
      @group(0) @binding(2) var<storage, read> par: array<u32>;
      var<workgroup> w: array<u32, 256>;
      @compute @workgroup_size(256) fn reduce(@builtin(workgroup_id) g: vec3u, @builtin(local_invocation_index) l: u32) {
        w[l] = a[g.x * 256u + l]; workgroupBarrier();
        for (var s = 128u; s > 0u; s >>= 1u) { if (l < s) { w[l] += w[l + s]; } workgroupBarrier(); }
        if (l == 0u) { up[g.x] = w[0]; } }
      var<workgroup> v: array<array<u32, 256>, 2>;
      fn sweep(l: u32) { var k = 0u; for (var s = 1u; s < 256u; s <<= 1u) { var x = v[k][l]; if (l >= s) { x += v[k][l - s]; } v[1u - k][l] = x; workgroupBarrier(); k = 1u - k; } }
      @compute @workgroup_size(256) fn scan(@builtin(workgroup_id) g: vec3u, @builtin(local_invocation_index) l: u32) {
        let i = g.x * 256u + l; if (l > 0u) { v[0][l] = a[i - 1u]; } else { v[0][0] = 0u; }
        storageBarrier(); workgroupBarrier(); sweep(l); a[i] = v[0][l] + par[g.x]; }`;
    this.kr = gpu.kernel({ code, entry: 'reduce', label: 'lq:reduce' }); this.ks = gpu.kernel({ code, entry: 'scan', label: 'lq:scan' });
    this.zero = gpu.buffer(1024);
  }
  run(b, buffer) {
    const lv = [buffer, ...this.sums], n = this.sizes.length;
    for (let i = 0; i < n - 1; i++) b.run(this.kr, { a: lv[i], up: lv[i + 1] }, this.sizes[i] / 256);
    for (let i = n - 1; i >= 0; i--) b.run(this.ks, { a: lv[i], par: i === n - 1 ? this.zero : lv[i + 1] }, this.sizes[i] / 256);
  }
  destroy() { this.sums.forEach((s) => s.destroy()); this.zero.destroy(); }
}
