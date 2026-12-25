/**
 * lib/particles/sort.js — GPU prefix sum and stable LSD radix sort. Portable WGSL: no subgroups, no f16.
 */
import { spread, LINEAR } from './util.js';

const BLOCK = 1024;
// Inclusive radix-4 scan of `wa` over the 256 invocations of a workgroup: 4 steps instead of 8.
const wgScan = (T) => /* wgsl */`
var<workgroup> wa: array<${T}, 256>;
fn scan256(l: u32, own: ${T}) -> ${T} {
  var x = own; wa[l] = x; workgroupBarrier();
  for (var s = 1u; s < 256u; s = s * 4u) {
    if (l >= s) { x += wa[l - s]; } if (l >= 2u * s) { x += wa[l - 2u * s]; } if (l >= 3u * s) { x += wa[l - 3u * s]; }
    workgroupBarrier(); wa[l] = x; workgroupBarrier();
  }
  return x;
}`;

/** Exclusive prefix sum of u32 (wraps modulo 2^32), in place. Reduce-then-scan with blocks of 1024. */
export class PrefixSum {
  /** @param {number} capacity largest element count that will be passed to run() */
  constructor(gpu, capacity) {
    this.gpu = gpu; this.capacity = capacity; this.levels = [];
    for (let n = Math.ceil(capacity / BLOCK); ; n = Math.ceil(n / BLOCK)) { this.levels.push(gpu.buffer(n * 4 + 16)); if (n <= 1) break; }
    this.U = gpu.uniforms('ScanU', { n: 'u32', based: 'u32' });
    const code = /* wgsl */`${this.U.wgsl}${LINEAR}
@group(0) @binding(0) var<storage, read_write> data: array<u32>;
@group(0) @binding(1) var<storage, read_write> sums: array<u32>;
@group(0) @binding(2) var<uniform> u: ScanU;
var<workgroup> total: atomic<u32>;
${wgScan('u32')}
@compute @workgroup_size(256) fn reduce(@builtin(local_invocation_index) l: u32, @builtin(workgroup_id) w: vec3u, @builtin(num_workgroups) nw: vec3u) {
  let b = linGroup(w, nw); var s = 0u;
  for (var k = 0u; k < 4u; k++) { let i = b * ${BLOCK}u + l * 4u + k; if (i < u.n) { s += data[i]; } }
  atomicAdd(&total, s); workgroupBarrier();
  if (l == 0u && b * ${BLOCK}u < u.n) { sums[b] = atomicLoad(&total); }
}
@compute @workgroup_size(256) fn down(@builtin(local_invocation_index) l: u32, @builtin(workgroup_id) w: vec3u, @builtin(num_workgroups) nw: vec3u) {
  let b = linGroup(w, nw); var x: array<u32, 4>; var s = 0u;
  for (var k = 0u; k < 4u; k++) { let i = b * ${BLOCK}u + l * 4u + k; if (i < u.n) { x[k] = data[i]; } s += x[k]; }
  var a = scan256(l, s) - s; if (u.based != 0u && b * ${BLOCK}u < u.n) { a += sums[b]; }
  for (var k = 0u; k < 4u; k++) { let i = b * ${BLOCK}u + l * 4u + k; if (i < u.n) { data[i] = a; } a += x[k]; }
}`;
    this.reduce = gpu.kernel({ code, entry: 'reduce', label: 'scan-reduce' }); this.down = gpu.kernel({ code, entry: 'down', label: 'scan-down' });
  }
  /** data[i] <- sum of data[0..i-1]. To also get the total, scan n+1 elements with data[n] = 0. */
  run(buffer, n) {
    if (n > this.capacity) throw new Error(`PrefixSum: ${n} > capacity ${this.capacity}`);
    const lv = [[buffer, n]]; for (let i = 0, m = n; m > BLOCK; i++) { m = Math.ceil(m / BLOCK); lv.push([this.levels[i], m]); }
    const go = (k, i, based) => { this.U.set({ n: lv[i][1], based }); k.run({ data: lv[i][0], sums: lv[i + 1]?.[0] ?? this.levels[this.levels.length - 1], u: this.U }, ...spread(Math.ceil(lv[i][1] / BLOCK))); };
    for (let i = 0; i < lv.length - 1; i++) go(this.reduce, i, 0);
    for (let i = lv.length - 1; i >= 0; i--) go(this.down, i, i < lv.length - 1 ? 1 : 0);
  }
  destroy() { this.levels.forEach((b) => b.destroy()); this.U.destroy(); }
}

/**
 * Stable LSD radix sort of u32 keys with a u32 payload, 4 bits per pass, in place.
 * Each pass sorts blocks of 1024 locally (two 2-bit splits), so scattered writes are coherent runs.
 */
export class RadixSort {
  constructor(gpu, capacity) {
    this.gpu = gpu; this.capacity = capacity; const blocks = Math.ceil(capacity / BLOCK);
    this.tmpK = gpu.buffer(capacity * 4); this.tmpV = gpu.buffer(capacity * 4); this.hist = gpu.buffer(blocks * 64); this.scan = new PrefixSum(gpu, blocks * 16);
    this.U = gpu.uniforms('SortU', { n: 'u32', shift: 'u32', blocks: 'u32' });
    const code = /* wgsl */`${this.U.wgsl}${LINEAR}
@group(0) @binding(0) var<storage, read> kIn: array<u32>;
@group(0) @binding(1) var<storage, read> vIn: array<u32>;
@group(0) @binding(2) var<storage, read_write> kOut: array<u32>;
@group(0) @binding(3) var<storage, read_write> vOut: array<u32>;
@group(0) @binding(4) var<storage, read_write> hist: array<u32>;
@group(0) @binding(5) var<uniform> u: SortU;
var<workgroup> cnt: array<atomic<u32>, 16>; var<workgroup> first: array<u32, 16>;
var<workgroup> wk: array<u32, ${BLOCK}>; var<workgroup> wv: array<u32, ${BLOCK}>;
${wgScan('vec2u')}
@compute @workgroup_size(256) fn count(@builtin(local_invocation_index) l: u32, @builtin(workgroup_id) w: vec3u, @builtin(num_workgroups) nw: vec3u) {
  let b = linGroup(w, nw); if (b < u.blocks) { for (var k = 0u; k < 4u; k++) { let i = b * ${BLOCK}u + l * 4u + k; if (i < u.n) { atomicAdd(&cnt[(kIn[i] >> u.shift) & 15u], 1u); } } }
  workgroupBarrier(); if (l < 16u && b < u.blocks) { hist[l * u.blocks + b] = atomicLoad(&cnt[l]); }
}
fn get2(c: vec2u, d: u32) -> u32 { return (c[d >> 1u] >> ((d & 1u) * 16u)) & 0xffffu; }
@compute @workgroup_size(256) fn scatter(@builtin(local_invocation_index) l: u32, @builtin(workgroup_id) w: vec3u, @builtin(num_workgroups) nw: vec3u) {
  let b = linGroup(w, nw); let ok = b < u.blocks; let base = b * ${BLOCK}u; var key: array<u32, 4>; var val: array<u32, 4>;
  for (var k = 0u; k < 4u; k++) { let i = base + l * 4u + k; key[k] = 0xffffffffu; if (ok && i < u.n) { key[k] = kIn[i]; val[k] = vIn[i]; atomicAdd(&cnt[(key[k] >> u.shift) & 15u], 1u); } }
  for (var pass_i = 0u; pass_i < 2u; pass_i++) {
    let sh = u.shift + pass_i * 2u; var c = vec2u(0u); var r: array<u32, 4>;
    for (var k = 0u; k < 4u; k++) { let d = (key[k] >> sh) & 3u; r[k] = get2(c, d); c[d >> 1u] += 1u << ((d & 1u) * 16u); }
    let ex = scan256(l, c) - c; let t = wa[255]; let t0 = t.x & 0xffffu; let t1 = t.x >> 16u; let st = vec4u(0u, t0, t0 + t1, t0 + t1 + (t.y & 0xffffu));
    for (var k = 0u; k < 4u; k++) { let d = (key[k] >> sh) & 3u; let o = st[d] + get2(ex, d) + r[k]; wk[o] = key[k]; wv[o] = val[k]; }
    workgroupBarrier(); for (var k = 0u; k < 4u; k++) { key[k] = wk[l * 4u + k]; val[k] = wv[l * 4u + k]; } workgroupBarrier();
  }
  if (l < 16u) { var s = 0u; for (var d = 0u; d < l; d++) { s += atomicLoad(&cnt[d]); } first[l] = s; } workgroupBarrier();
  if (!ok) { return; } let valid = min(u.n - base, ${BLOCK}u);
  for (var k = 0u; k < 4u; k++) { let i = l * 4u + k; if (i < valid) { let d = (key[k] >> u.shift) & 15u; let o = hist[d * u.blocks + b] + i - first[d]; kOut[o] = key[k]; vOut[o] = val[k]; } }
}`;
    this.kc = gpu.kernel({ code, entry: 'count', label: 'radix-count' }); this.ks = gpu.kernel({ code, entry: 'scatter', label: 'radix-scatter' });
  }
  /** Sort keys[0..n) ascending, moving values along. `bits` (multiple of 4) and `shift` restrict the key range: fewer bits = fewer passes. */
  run(keys, values, n, { bits = 32, shift = 0 } = {}) {
    if (n > this.capacity) throw new Error(`RadixSort: ${n} > capacity ${this.capacity}`); if (n < 2) return;
    const blocks = Math.ceil(n / BLOCK), g = spread(blocks), passes = Math.ceil(bits / 4); let a = [keys, values], b = [this.tmpK, this.tmpV];
    if (passes & 1) { this.gpu.copy(keys, this.tmpK, n * 4); this.gpu.copy(values, this.tmpV, n * 4); [a, b] = [b, a]; }
    for (let p = 0; p < passes; p++) {
      this.U.set({ n, blocks, shift: shift + p * 4 }); const B = { kIn: a[0], vIn: a[1], kOut: b[0], vOut: b[1], hist: this.hist, u: this.U };
      this.kc.run(B, ...g); this.scan.run(this.hist, blocks * 16); this.ks.run(B, ...g); [a, b] = [b, a];
    }
  }
  destroy() { this.tmpK.destroy(); this.tmpV.destroy(); this.hist.destroy(); this.scan.destroy(); this.U.destroy(); }
}
