/**
 * lib/mesh/isosurface.js — GPU marching cubes with shared vertices.
 * bake field → count per 4³ block → prefix sum → emit only the active blocks, indirectly. Output order is deterministic.
 */
import { GpuScan } from './gpumesh.js';
import { mcTableData, EDGE_BASE } from './tables.js';
// Internal names are prefixed so that a user field may freely declare u, grad, at, ...; the field goes on its own lines because #include must start a line.
const NAMES = /\b(u|raw|grad|gradExact|fv|at|ins|cnt|centre|disp|nv|nt|before|onRim|insideAt|loadCorner|loadBlock|edgeMask|cubeCase|unflat|blockId|blockPos|pointPos|BASE|pointBase|blockScan|activeBlocks|fieldTex|fieldOut|outPos|outNor)\b/g;
const wrap = (code, field = '') => code.replace(NAMES, 'iso_$1').replace('/*FIELD*/', () => `\n${field}\n`), prefixed = (o) => Object.fromEntries(Object.entries(o).flatMap(([k, v]) => { const m = k.replace(NAMES, 'iso_$1'); return [[m, v]]; }));
const v3 = (x) => (x?.length ? Array.from(x) : [x, x, x]);

/** Byte offsets into Isosurface.args (u32 words × 4). */
export const ISO_ARGS = { drawIndexed: 0, draw: 32, dispatchVertices: 64, dispatchTriangles: 80, counts: 96 };

export class Isosurface {
  /**
   * @param {object} o
   * dims: samples per axis (number or [x,y,z], up to 256³ comfortably). min/max: world box; sample i sits at min + (i + 0.5) * (max - min) / dims (texel centres).
   * field: WGSL source defining `fn isoField(p: vec3f) -> f32` in world space, may declare its own bindings in @group(1). Omit it to extract from a texture given to run().
   * If it also defines `fn isoAttribute(p: vec3f, n: vec3f) -> f32`, the result goes to positions.w (n = outward normal).
   * iso: threshold. inside: 'below' (SDF-like) or 'above' (density-like).
   * capped: close the surface where it leaves the box. lipschitz: upper bound of |grad isoField|; lets the bake skip empty 4³ blocks.
   * exactNormals: evaluate isoField around each vertex for normals (field mode). refine: root-finding steps per vertex (field mode).
   * maxVertices/maxTriangles: output capacity; overflow is truncated and reported by counts().
   */
  constructor(gpu, { dims = 128, min = [-1, -1, -1], max = [1, 1, 1], field, iso = 0, inside = 'below', capped = true, lipschitz = 0, exactNormals = true, refine = 2, normalEps = 0.5, channel = 'r', maxVertices, maxTriangles, label = 'iso' } = {}) {
    this.gpu = gpu; const d = (this.dims = v3(dims)); this.min = v3(min); this.max = v3(max); this.cell = d.map((n, k) => (this.max[k] - this.min[k]) / n); this.iso = iso; this.sign = inside === 'above' ? -1 : 1; this.hasField = !!field; this.lipschitz = lipschitz; this.normalEps = normalEps;
    const attr = /\bfn\s+isoAttribute\s*\(/.test(field || '');
    const surf = d[0] * d[1] + d[1] * d[2] + d[2] * d[0]; this.maxVertices = maxVertices || Math.min(4e6, Math.max(4096, surf * 6)) | 0; this.maxTriangles = maxTriangles || this.maxVertices * 2; const B = (this.blocks = d.map((n) => Math.ceil(n / 4))), nb = B[0] * B[1] * B[2];
    const U = (this.U = gpu.uniforms('IsoU', { lo: 'vec3f', iso: 'f32', cell: 'vec3f', sgn: 'f32', dims: 'vec3u', capped: 'u32', blocks: 'vec3u', maxV: 'u32', maxT: 'u32', skip: 'f32', neps: 'f32' }));
    U.set({ lo: this.min, cell: this.cell, sgn: this.sign, iso, dims: d, capped: capped ? 1 : 0, blocks: B, maxV: this.maxVertices, maxT: this.maxTriangles }); this.setBox(this.min, this.max);
    const S = (n, l) => gpu.buffer(n, { label: `${label}.${l}` });
    /** Output buffers: array<vec4f> xyz + isoAttribute or 1, array<vec4f> unit normal + |gradient|, array<u32>. */
    this.positions = S(this.maxVertices * 16, 'positions'); this.normals = S(this.maxVertices * 16, 'normals'); this.indices = S(this.maxTriangles * 12, 'indices'); this.args = S(128, 'args');
    this.blockCounts = S(nb * 16, 'blockCounts'); this.blockScan = S(nb * 16, 'blockScan'); this.active = S(nb * 4, 'active'); this.pointBase = S(d[0] * d[1] * d[2] * 4, 'pointBase'); this.dispatch = S(16, 'dispatch'); this.table = gpu.buffer(mcTableData()); this.scan = new GpuScan(gpu, nb);
    if (field) this.field = gpu.texture({ label: label + '.field', size: d, format: 'r32float', dim: '3d' });
    const grid = U.wgsl + /* wgsl */`
      @group(0) @binding(0) var<uniform> u: IsoU;
      fn pointPos(i: vec3f) -> vec3f { return u.lo + (i + 0.5) * u.cell; }`;
    if (field) this.bake = gpu.kernel({ label: label + '.bake', code: wrap(grid + '/*FIELD*/' + /* wgsl */`
      @group(0) @binding(1) var fieldOut: texture_storage_3d<r32float, write>; var<workgroup> centre: f32;
      @compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) li: u32, @builtin(workgroup_id) g: vec3u) {
        ${lipschitz ? 'if (li == 0u) { centre = isoField(pointPos(vec3f(g * 4u) + 1.5)); } let c = workgroupUniformLoad(&centre); if (abs(c - u.iso) > u.skip) { if (all(id < u.dims)) { textureStore(fieldOut, id, vec4f(c)); } return; }' : ''}
        if (all(id < u.dims)) { textureStore(fieldOut, id, vec4f(isoField(pointPos(vec3f(id))))); } }`, field) });
    const read = grid + /* wgsl */`
      @group(0) @binding(1) var fieldTex: texture_3d<f32>;
      fn raw(i: vec3i) -> f32 { return (textureLoad(fieldTex, clamp(i, vec3i(0), vec3i(u.dims) - 1), 0).${channel} - u.iso) * u.sgn; }
      fn onRim(i: vec3i) -> bool { return u.capped == 1u && (any(i <= vec3i(0)) || any(i >= vec3i(u.dims) - 1)); }
      fn insideAt(i: vec3i) -> bool { return raw(i) < 0.0 && !onRim(i); }
      var<workgroup> ins: array<u32, 125>;
      fn at(c: vec3u) -> u32 { return ins[c.x + 5u * (c.y + 5u * c.z)]; }
      fn loadCorner(b: vec3u, i: u32) { let c = vec3u(i % 5u, (i / 5u) % 5u, i / 25u); ins[i] = select(0u, 1u, insideAt(vec3i(b * 4u + c))); }
      fn loadBlock(b: vec3u, li: u32) { loadCorner(b, li); if (li < 61u) { loadCorner(b, li + 64u); } }
      fn edgeMask(p: vec3u, l: vec3u) -> u32 { if (any(p >= u.dims)) { return 0u; } let a = at(l); var m = 0u;
        if (p.x + 1u < u.dims.x && at(l + vec3u(1u, 0u, 0u)) != a) { m |= 1u; } if (p.y + 1u < u.dims.y && at(l + vec3u(0u, 1u, 0u)) != a) { m |= 2u; } if (p.z + 1u < u.dims.z && at(l + vec3u(0u, 0u, 1u)) != a) { m |= 4u; } return m; }
      fn cubeCase(p: vec3u, l: vec3u) -> u32 { if (any(p + 1u >= u.dims)) { return 0u; } var c = 0u; for (var k = 0u; k < 8u; k++) { c |= at(l + vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u)) << k; } return c; }
      fn unflat(li: u32) -> vec3u { return vec3u(li & 3u, (li >> 2u) & 3u, li >> 4u); }`;
    this.count = gpu.kernel({ label: label + '.count', code: wrap(read + /* wgsl */`
      @group(0) @binding(2) var<storage, read_write> blockCounts: array<vec4u>; @group(0) @binding(3) var<storage, read> mcTable: array<vec2u>; var<workgroup> nv: atomic<u32>; var<workgroup> nt: atomic<u32>;
      @compute @workgroup_size(4, 4, 4) fn main(@builtin(workgroup_id) g: vec3u, @builtin(local_invocation_index) li: u32) {
        loadBlock(g, li); workgroupBarrier(); let l = unflat(li); let p = g * 4u + l;
        let m = edgeMask(p, l); if (m != 0u) { atomicAdd(&nv, countOneBits(m)); } let c = cubeCase(p, l); if (c != 0u && c != 255u) { atomicAdd(&nt, mcTable[c].x & 15u); }
        workgroupBarrier(); if (li == 0u) { let a = atomicLoad(&nv); let b = atomicLoad(&nt); blockCounts[g.x + u.blocks.x * (g.y + u.blocks.y * g.z)] = vec4u(a, b, select(0u, 1u, a + b > 0u), 0u); } }`) });
    this.compact = gpu.kernel({ label: label + '.compact', code: U.wgsl + /* wgsl */`
      @group(0) @binding(0) var<uniform> u: IsoU; @group(0) @binding(2) var<storage, read> blockCounts: array<vec4u>; @group(0) @binding(3) var<storage, read> blockScan: array<vec4u>; @group(0) @binding(4) var<storage, read_write> activeBlocks: array<u32>;
      @compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) { if (any(id >= u.blocks)) { return; } let b = id.x + u.blocks.x * (id.y + u.blocks.y * id.z); if (blockCounts[b].z != 0u) { activeBlocks[blockScan[b].z] = b; } }` });
    this.mkArgs = gpu.kernel({ label: label + '.args', code: U.wgsl + /* wgsl */`
      @group(0) @binding(0) var<uniform> u: IsoU; @group(0) @binding(1) var<storage, read> total: array<vec4u>; @group(0) @binding(2) var<storage, read_write> a: array<u32>; @group(0) @binding(3) var<storage, read_write> disp: array<u32>;
      @compute @workgroup_size(1) fn main() { let t = total[0]; let v = min(t.x, u.maxV); let n = min(t.y, u.maxT); let i = n * 3u;
        a[0] = i; a[1] = 1u; a[2] = 0u; a[3] = 0u; a[4] = 0u; a[8] = i; a[9] = 1u; a[10] = 0u; a[11] = 0u; a[16] = (v + 63u) / 64u; a[17] = 1u; a[18] = 1u; a[20] = (n + 63u) / 64u; a[21] = 1u; a[22] = 1u; a[24] = v; a[25] = n; a[26] = t.x; a[27] = t.y; a[28] = t.z;
        disp[0] = min(t.z, 32768u); disp[1] = (t.z + 32767u) / 32768u; disp[2] = 1u; disp[3] = t.z; }` });
    const emit = read + /* wgsl */`
      @group(0) @binding(2) var<storage, read> activeBlocks: array<u32>; @group(0) @binding(3) var<storage, read> blockScan: array<vec4u>; @group(0) @binding(4) var<storage, read> disp: array<u32>;
      var<workgroup> cnt: array<u32, 64>; fn before(li: u32) -> u32 { var s = 0u; for (var i = 0u; i < li; i++) { s += cnt[i]; } return s; }
      fn blockId(w: vec3u) -> u32 { let k = w.x + w.y * 32768u; if (k >= disp[3]) { return 0xffffffffu; } return activeBlocks[k]; }
      fn blockPos(b: u32) -> vec3u { return vec3u(b % u.blocks.x, (b / u.blocks.x) % u.blocks.y, b / (u.blocks.x * u.blocks.y)); }`;
    const exact = !!field;
    this.vertices = gpu.kernel({ label: label + '.vertices', code: wrap(emit + '/*FIELD*/' + /* wgsl */`
      @group(0) @binding(5) var<storage, read_write> pointBase: array<u32>; @group(0) @binding(6) var<storage, read_write> outPos: array<vec4f>; @group(0) @binding(7) var<storage, read_write> outNor: array<vec4f>;
      fn grad(i: vec3i) -> vec3f { let hi = vec3i(u.dims) - 1; let a = max(i - 1, vec3i(0)); let b = min(i + 1, hi); let d = vec3f(b - a) * u.cell;
        return vec3f(raw(vec3i(b.x, i.yz)) - raw(vec3i(a.x, i.yz)), raw(vec3i(i.x, b.y, i.z)) - raw(vec3i(i.x, a.y, i.z)), raw(vec3i(i.xy, b.z)) - raw(vec3i(i.xy, a.z))) / d; }
      ${exact ? `fn fv(p: vec3f) -> f32 { return (isoField(p) - u.iso) * u.sgn; }
      fn gradExact(p: vec3f) -> vec3f { let e = u.neps; return vec3f(fv(p + vec3f(e, 0.0, 0.0)) - fv(p - vec3f(e, 0.0, 0.0)), fv(p + vec3f(0.0, e, 0.0)) - fv(p - vec3f(0.0, e, 0.0)), fv(p + vec3f(0.0, 0.0, e)) - fv(p - vec3f(0.0, 0.0, e))) / (2.0 * e); }` : ''}
      @compute @workgroup_size(64) fn main(@builtin(workgroup_id) w: vec3u, @builtin(local_invocation_index) li: u32) {
        let b = blockId(w); let ok = b != 0xffffffffu; let g = blockPos(select(0u, b, ok)); loadBlock(g, li); workgroupBarrier();
        let l = unflat(li); let p = g * 4u + l; var m = edgeMask(p, l); if (!ok) { m = 0u; } cnt[li] = countOneBits(m); workgroupBarrier(); if (m == 0u) { return; }
        var o = blockScan[b].x + before(li); pointBase[p.x + u.dims.x * (p.y + u.dims.y * p.z)] = o | (m << 29u); let i0 = vec3i(p); let a0 = raw(i0); let rim0 = onRim(i0) && a0 < 0.0;
        for (var ax = 0u; ax < 3u; ax++) { if ((m & (1u << ax)) == 0u) { continue; } if (o >= u.maxV) { return; }
          var e = vec3i(0); e[ax] = 1; let i1 = i0 + e; let a1 = raw(i1); let rim1 = onRim(i1) && a1 < 0.0; var t = 0.0; var n = vec3f(0.0); var gl = 1.0;
          if (rim0 || rim1) { t = select(0.999, 0.001, rim0); n[ax] = select(1.0, -1.0, rim0); }
          else { t = clamp(a0 / (a0 - a1), 0.001, 0.999);
            ${exact && refine ? `{ var lo = 0.0; var hi = 1.0; var flo = a0; var fhi = a1; let q0 = pointPos(vec3f(i0)); let dq = vec3f(e) * u.cell; for (var r = 0; r < ${refine | 0}; r++) { let f = fv(q0 + dq * t); if ((f < 0.0) == (a0 < 0.0)) { lo = t; flo = f; fhi = select(fhi * 0.5, fhi, r == 0); } else { hi = t; fhi = f; flo = select(flo * 0.5, flo, r == 0); } t = clamp(lo + (hi - lo) * flo / (flo - fhi), 0.001, 0.999); } }` : ''}
            ${exact && exactNormals ? 'n = gradExact(pointPos(vec3f(i0) + vec3f(e) * t));' : 'n = mix(grad(i0), grad(i1), t);'} gl = length(n); if (gl > 1e-20) { n /= gl; } else { n = vec3f(0.0); n[ax] = select(-1.0, 1.0, a0 < 0.0); } }
          let vp = pointPos(vec3f(i0) + vec3f(e) * t); outPos[o] = vec4f(vp, ${attr ? 'isoAttribute(vp, n)' : '1.0'}); outNor[o] = vec4f(n, gl); o++; } }`, field) });
    this.triangles = gpu.kernel({ label: label + '.triangles', code: wrap(emit + /* wgsl */`
      const BASE = array<u32, 12>(${EDGE_BASE.map((x) => x + 'u').join(', ')});
      @group(0) @binding(5) var<storage, read> pointBase: array<u32>; @group(0) @binding(6) var<storage, read_write> outIdx: array<u32>; @group(0) @binding(7) var<storage, read> mcTable: array<vec2u>;
      @compute @workgroup_size(64) fn main(@builtin(workgroup_id) w: vec3u, @builtin(local_invocation_index) li: u32) {
        let b = blockId(w); let ok = b != 0xffffffffu; let g = blockPos(select(0u, b, ok)); loadBlock(g, li); workgroupBarrier();
        let l = unflat(li); let p = g * 4u + l; var c = cubeCase(p, l); if (!ok) { c = 0u; } let row = mcTable[c]; let n = row.x & 15u; cnt[li] = n; workgroupBarrier(); if (n == 0u) { return; }
        let first = blockScan[b].y + before(li); for (var t = 0u; t < n; t++) { if (first + t >= u.maxT) { return; } var v: vec3u; var bad = false;
          for (var k = 0u; k < 3u; k++) { let s = t * 3u + k + 1u; let e = (row[s >> 3u] >> ((s & 7u) * 4u)) & 15u; let bc = BASE[e]; let q = p + vec3u(bc & 1u, (bc >> 1u) & 1u, bc >> 2u); let r = pointBase[q.x + u.dims.x * (q.y + u.dims.y * q.z)]; v[k] = (r & 0x1fffffffu) + countOneBits((r >> 29u) & ((1u << (e >> 2u)) - 1u)); bad = bad || v[k] >= u.maxV; }
          if (bad) { v = vec3u(0u); } let o = (first + t) * 3u; outIdx[o] = v.x; outIdx[o + 1u] = v.y; outIdx[o + 2u] = v.z; } }`) });
  }
  /** Move or resize the world box (same dims), e.g. to follow a subject. Takes effect at the next run(). Move in whole cells to keep the triangulation still. */
  setBox(min, max) { this.min = v3(min); this.max = v3(max); this.cell = this.dims.map((n, k) => (this.max[k] - this.min[k]) / n); this.U.set({ lo: this.min, cell: this.cell, skip: this.lipschitz * Math.hypot(...this.cell) * 3.51, neps: this.normalEps * Math.min(...this.cell) }); return this; }
  /** Record a full extraction into gpu.enc. binds: resources for the field's @group(1). texture: 3D Tex of size dims (texture mode). iso: new threshold. */
  run({ binds = {}, texture, iso } = {}) {
    if (iso !== undefined) { this.iso = iso; this.U.set({ iso }); } const u = this.U; if (this.hasField) { this.bake.over({ ...binds, iso_u: u, iso_fieldOut: this.field }, this.dims); texture = this.field; } if (!texture) throw new Error('Isosurface.run: pass { texture } or construct with { field }');
    if (texture.size && texture.size.some((n, k) => n !== this.dims[k])) throw new Error(`Isosurface.run: texture is ${texture.size.join('x')} but dims are ${this.dims.join('x')}`);
    const c = prefixed({ u, fieldTex: texture, blockCounts: this.blockCounts, blockScan: this.blockScan, activeBlocks: this.active, disp: this.dispatch, mcTable: this.table, pointBase: this.pointBase, outPos: this.positions, outNor: this.normals });
    this.count.run(c, ...this.blocks); this.scan.run(this.blockCounts, this.blockScan); this.compact.over({ u, blockCounts: this.blockCounts, blockScan: this.blockScan, activeBlocks: this.active }, this.blocks); this.mkArgs.run({ u, total: this.scan.total, a: this.args, disp: this.dispatch });
    // the dispatch arguments are also read inside the shader, so indirect use goes through a copy
    this._ind ||= this.gpu.buffer(16); this.gpu.copy(this.dispatch, this._ind, 16); this.vertices.indirect({ ...binds, ...c }, this._ind); this.triangles.indirect({ ...c, iso_outIdx: this.indices, outIdx: this.indices }, this._ind); return this;
  }
  get binds() { return { positions: this.positions, normals: this.normals, indices: this.indices }; }
  /** Indexed indirect draw; vertex_index is the vertex id. */
  draw(pass, raster, binds) { pass.setPipeline(raster.pipeline); raster.bind(pass, { ...this.binds, ...binds }); pass.setIndexBuffer(this.indices, 'uint32'); pass.drawIndexedIndirect(this.args, ISO_ARGS.drawIndexed); }
  /** Non-indexed indirect draw; the vertex shader reads indices[vi]. */
  drawPulled(pass, raster, binds) { raster.drawIndirect(pass, { ...this.binds, ...binds }, this.args, ISO_ARGS.draw); }
  /** Write flat triangle soup (array<vec4f> positions, array<vec4f> normals, 3 per triangle) into this.soupPositions / this.soupNormals. Call after run(). */
  soup() {
    this._soup ||= this.gpu.kernel({ label: 'iso.soup', code: /* wgsl */`@group(0) @binding(0) var<storage, read> positions: array<vec4f>; @group(0) @binding(1) var<storage, read> normals: array<vec4f>; @group(0) @binding(2) var<storage, read> indices: array<u32>; @group(0) @binding(3) var<storage, read_write> sp: array<vec4f>; @group(0) @binding(4) var<storage, read_write> sn: array<vec4f>; @group(0) @binding(5) var<storage, read> a: array<u32>;
      @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) { if (id.x >= a[25]) { return; } for (var k = 0u; k < 3u; k++) { let o = id.x * 3u + k; let v = indices[o]; sp[o] = positions[v]; sn[o] = normals[v]; } }` });
    this.soupPositions ||= this.gpu.buffer(this.maxTriangles * 48); this.soupNormals ||= this.gpu.buffer(this.maxTriangles * 48); this._sargs ||= this.gpu.buffer(128); this.gpu.copy(this.args, this._sargs, 128); this._soup.indirect({ ...this.binds, sp: this.soupPositions, sn: this.soupNormals, a: this.args }, this._sargs, ISO_ARGS.dispatchTriangles); return this;
  }
  /** Await the sizes: { vertices, triangles, neededVertices, neededTriangles, activeBlocks, overflow }. */
  async counts() { const c = await this.gpu.read(this.args, Uint32Array, 20, ISO_ARGS.counts); return { vertices: c[0], triangles: c[1], neededVertices: c[2], neededTriangles: c[3], activeBlocks: c[4], overflow: c[2] > c[0] || c[3] > c[1] }; }
  /** Await a CPU mesh { positions, normals, indices }. */
  async readback() {
    const n = await this.counts(); if (!n.triangles) return { positions: new Float32Array(0), normals: new Float32Array(0), indices: new Uint32Array(0) }; const P = await this.gpu.read(this.positions, Float32Array, n.vertices * 16), N = await this.gpu.read(this.normals, Float32Array, n.vertices * 16), indices = await this.gpu.read(this.indices, Uint32Array, n.triangles * 12);
    const strip = (a) => { const o = new Float32Array(n.vertices * 3); for (let i = 0; i < n.vertices; i++) for (let k = 0; k < 3; k++) o[i * 3 + k] = a[i * 4 + k]; return o; }; return { positions: strip(P), normals: strip(N), indices };
  }
  destroy() { for (const b of [this.positions, this.normals, this.indices, this.args, this.blockCounts, this.blockScan, this.active, this.pointBase, this.dispatch, this.table, this._ind, this._sargs, this.soupPositions, this.soupNormals, this.field, this.scan, this.U]) b?.destroy(); }
}
