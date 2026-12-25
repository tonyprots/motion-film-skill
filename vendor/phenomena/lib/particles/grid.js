/**
 * lib/particles/grid.js — fixed-radius neighbour search. Deterministic: in-cell order comes from a stable radix sort, not from atomics.
 *  dense : bounded box, collision-free, x-rows merged so a query walks 9 ranges.  hash : unbounded domain, 2^tableBits buckets, 27 ranges.
 */
import { PrefixSum, RadixSort } from './sort.js';
import { over1D, spread, LINEAR } from './util.js';

export class NeighborGrid {
  /**
   * @param {object} o
   * @param {number} o.capacity   max particles
   * @param {number} o.radius     search radius = cell size (changeable later with setRadius while the cell count still fits)
   * @param {number[]} [o.min] @param {number[]} [o.max]   box => dense grid. Particles outside are clamped to border cells.
   * @param {number} [o.tableBits] hash grid table size when no box is given (default: about 2 buckets per particle)
   */
  constructor(gpu, { capacity, radius, min, max, tableBits }) {
    this.gpu = gpu; this.capacity = capacity; this.dense = !!(min && max); this.min = min || [0, 0, 0]; this.max = max || [0, 0, 0]; this.radius = radius;
    if (this.dense) { this.dims = this.max.map((x, i) => Math.max(1, Math.ceil((x - this.min[i]) / radius))); this.cells = this.dims[0] * this.dims[1] * this.dims[2]; }
    else { this.dims = [1, 1, 1]; this.cells = 1 << (tableBits || Math.min(24, Math.ceil(Math.log2(capacity * 2)))); }
    if (this.cells > 1 << 26) throw new Error(`NeighborGrid: ${this.cells} cells; use the hash mode or a larger radius`);
    this.bits = Math.max(4, Math.ceil(Math.ceil(Math.log2(this.cells + 1)) / 4) * 4);
    this.starts = gpu.buffer((this.cells + 2) * 4); this.keys = gpu.buffer(capacity * 4); this.order = gpu.buffer(capacity * 4); this.sorted = gpu.buffer(capacity * 16);
    this.scan = new PrefixSum(gpu, this.cells + 1); this.sort = new RadixSort(gpu, capacity);
    this.U = gpu.uniforms('GridU', { origin: 'vec3f', cell: 'f32', dims: 'vec3i', count: 'u32', r2: 'f32', mask: 'u32', stride: 'u32', offset: 'u32' });
    this.U.set({ origin: this.min, cell: radius, dims: this.dims, r2: radius * radius, mask: this.cells - 1 });
    const code = (body) => /* wgsl */`${this._decl()}${LINEAR}${body}`;
    this.kKey = gpu.kernel({ label: 'grid-key', code: code(/* wgsl */`
@group(0) @binding(0) var<uniform> gridU: GridU; @group(0) @binding(1) var<storage, read> src: array<f32>;
@group(0) @binding(2) var<storage, read_write> keys: array<u32>; @group(0) @binding(3) var<storage, read_write> ord: array<u32>; @group(0) @binding(4) var<storage, read_write> cnt: array<atomic<u32>>;
@compute @workgroup_size(256) fn main(@builtin(local_invocation_index) l: u32, @builtin(workgroup_id) w: vec3u, @builtin(num_workgroups) nw: vec3u) {
  let i = linGroup(w, nw) * 256u + l; if (i >= gridU.count) { return; } let o = i * gridU.stride + gridU.offset; let k = gridKey(gridCell(vec3f(src[o], src[o + 1u], src[o + 2u])));
  keys[i] = k; ord[i] = i; atomicAdd(&cnt[k], 1u); }`) });
    this.kGather = gpu.kernel({ label: 'grid-gather', code: code(/* wgsl */`
@group(0) @binding(0) var<uniform> gridU: GridU; @group(0) @binding(1) var<storage, read> src: array<f32>; @group(0) @binding(2) var<storage, read> ord: array<u32>; @group(0) @binding(3) var<storage, read_write> dst: array<vec4f>;
@compute @workgroup_size(256) fn main(@builtin(local_invocation_index) l: u32, @builtin(workgroup_id) w: vec3u, @builtin(num_workgroups) nw: vec3u) {
  let i = linGroup(w, nw) * 256u + l; if (i >= gridU.count) { return; } let o = ord[i] * gridU.stride + gridU.offset; var q = vec4f(src[o], src[o + 1u], src[o + 2u], 0.0); if (gridU.stride - gridU.offset > 3u) { q.w = src[o + 3u]; } dst[i] = q; }`) });
    this.RU = gpu.uniforms('ReU', { n: 'u32', words: 'u32' });
    this.kReorder = gpu.kernel({ label: 'grid-reorder', code: /* wgsl */`${this.RU.wgsl}${LINEAR}
@group(0) @binding(0) var<uniform> u: ReU; @group(0) @binding(1) var<storage, read> src: array<u32>; @group(0) @binding(2) var<storage, read> ord: array<u32>; @group(0) @binding(3) var<storage, read_write> dst: array<u32>;
@compute @workgroup_size(256) fn main(@builtin(local_invocation_index) l: u32, @builtin(workgroup_id) w: vec3u, @builtin(num_workgroups) nw: vec3u) {
  let i = linGroup(w, nw) * 256u + l; if (i >= u.n) { return; } let a = ord[i] * u.words; for (var k = 0u; k < u.words; k++) { dst[i * u.words + k] = src[a + k]; } }` });
  }
  _decl() {
    return /* wgsl */`${this.U.wgsl}
${this.dense ? `fn gridCell(p: vec3f) -> vec3i { return clamp(vec3i(floor((p - gridU.origin) / gridU.cell)), vec3i(0), gridU.dims - 1); }
fn gridKey(c: vec3i) -> u32 { return u32(c.x + gridU.dims.x * (c.y + gridU.dims.y * c.z)); }` : `fn gridCell(p: vec3f) -> vec3i { return vec3i(floor((p - gridU.origin) / gridU.cell)); }
fn gridKey(c: vec3i) -> u32 { var h = (u32(c.x) * 0x8da6b343u) ^ (u32(c.y) * 0xd8163841u) ^ (u32(c.z) * 0xcb1ab31fu); h ^= h >> 15u; h *= 0x2c1b3c6du; h ^= h >> 13u; return h & gridU.mask; }`}
`;
  }
  /** Rebuild from positions. `stride`/`offset` in floats: xyz at offset; a 4th float, if present, is carried in gridPos[k].w. */
  build(positions, count, { stride = 4, offset = 0 } = {}) {
    if (count > this.capacity) throw new Error(`NeighborGrid: ${count} > capacity ${this.capacity}`);
    this.count = count; this.U.set({ count, stride, offset }); this.gpu.clear(this.starts);
    over1D(this.kKey, { gridU: this.U, src: positions, keys: this.keys, ord: this.order, cnt: this.starts }, count);
    this.scan.run(this.starts, this.cells + 1); this.sort.run(this.keys, this.order, count, { bits: this.bits });
    over1D(this.kGather, { gridU: this.U, src: positions, ord: this.order, dst: this.sorted }, count);
  }
  /** dst[k] = src[order[k]]; use it to keep other attributes (or the particles themselves) in cell order for cache coherence. */
  reorder(src, dst, bytesPerElement) { this.RU.set({ n: this.count, words: bytesPerElement / 4 }); over1D(this.kReorder, { u: this.RU, src, ord: this.order, dst }, this.count); }
  /** WGSL declarations for the query side (4 bindings in `group`). */
  wgsl(group = 1) {
    return /* wgsl */`${this._decl()}
@group(${group}) @binding(0) var<uniform> gridU: GridU; @group(${group}) @binding(1) var<storage, read> gridStart: array<u32>;
@group(${group}) @binding(2) var<storage, read> gridPos: array<vec4f>; @group(${group}) @binding(3) var<storage, read> gridOrder: array<u32>;
`;
  }
  /**
   * WGSL neighbour loop around the vec3f expression `x`. Inside `body`: j (original index), k (sorted index), q (vec4f of the neighbour),
   * d = x - q.xyz, r2 = |d|^2 < radius^2. The particle itself is visited too (r2 == 0; compare j). `continue` works.
   */
  loop(x, body) {
    const inner = (extra) => `let q = gridPos[k]; let d = g_x - q.xyz; let r2 = dot(d, d); if (r2 >= gridU.r2${extra}) { continue; } let j = gridOrder[k];\n${body}\n`;
    return this.dense ? /* wgsl */`{ let g_x = ${x}; let g_c = gridCell(g_x); let g_lo = max(g_c - 1, vec3i(0)); let g_hi = min(g_c + 1, gridU.dims - 1);
for (var g_z = g_lo.z; g_z <= g_hi.z; g_z++) { for (var g_y = g_lo.y; g_y <= g_hi.y; g_y++) { let g_e = gridStart[gridKey(vec3i(g_hi.x, g_y, g_z)) + 1u];
for (var k = gridStart[gridKey(vec3i(g_lo.x, g_y, g_z))]; k < g_e; k++) { ${inner('')} } } } }`
      : /* wgsl */`{ let g_x = ${x}; let g_c = gridCell(g_x); for (var g_i = 0; g_i < 27; g_i++) { let g_n = g_c + vec3i(g_i % 3, (g_i / 3) % 3, g_i / 9) - 1; let g_h = gridKey(g_n); let g_e = gridStart[g_h + 1u];
for (var k = gridStart[g_h]; k < g_e; k++) { ${inner(' || any(gridCell(q.xyz) != g_n)')} } } }`;
  }
  /** Bindings for wgsl(). */
  get binds() { return { gridU: this.U, gridStart: this.starts, gridPos: this.sorted, gridOrder: this.order }; }
  /** Change the search radius. Hash grids: any radius. Dense grids: only larger than the constructed one (the cell count shrinks). */
  setRadius(r) { this.radius = r; if (this.dense) { const d = this.max.map((x, i) => Math.max(1, Math.ceil((x - this.min[i]) / r))); if (d[0] * d[1] * d[2] > this.cells) throw new Error('NeighborGrid.setRadius: grid would outgrow its buffers'); this.dims = d; } this.U.set({ cell: r, r2: r * r, dims: this.dims }); }
  destroy() { for (const b of [this.starts, this.keys, this.order, this.sorted]) b.destroy(); this.scan.destroy(); this.sort.destroy(); this.U.destroy(); this.RU.destroy(); }
}
