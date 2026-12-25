/** lib/pathtrace/scene.js — geometry pool, instances, analytic shapes, area lights and the top-level BVH. */
import { M, V, Q } from '../../core/math.js';
import { buildBVH2, collapseBVH4, triangleBoxes, sahCost, NODE_WORDS } from './bvh.js';
import { GeometryBuilder, Lbvh } from './builders.js';
import { Material } from './materials.js';
import { FilmTables } from './film.js';

const SHAPES = { sphere: 1, box: 2, rect: 3, disk: 4, cylinder: 5, plane: 6 }, OBJ = 32, MAX_LIGHTS = 32;
const boundsOf = (p, stride = 3) => { const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < p.length; i += stride) for (let k = 0; k < 3; k++) { const v = p[i + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; } return [lo, hi]; };

export class Mesh {
  /** Move vertices (same topology). The BVH is refitted on the GPU at the next render. Omit normals to keep the old ones. */
  update({ positions, normals }) { const g = this.scene.gpu; if (!this.dynamic) throw new Error('pathtrace: create the mesh with { dynamic: true } to update it'); g.flush(); if (positions) { g.write(this.src.pos, positions); this.bounds = boundsOf(positions); } if (normals && this.src.nrm) g.write(this.src.nrm, normals); this.dirty = this.scene.objDirty = true; return this; }
  /** GPU meshes: call after your buffers changed; optionally move the conservative bounds. */
  invalidate(bounds) { if (bounds) this.bounds = bounds; this.dirty = this.scene.objDirty = true; return this; }
}
export class Instance {
  constructor(scene, o) { this.scene = scene; this.o = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: 1, visible: true, hidden: false, castShadow: true }; this.set(o); }
  /** { position, rotation (quaternion), scale (number|[x,y,z]), transform (mat4, overrides), material, visible, hidden (from camera only), castShadow } */
  set(o) { Object.assign(this.o, o); if (!o.transform && (o.position || o.rotation || o.scale != null)) this.o.transform = null; this.matrix = this.o.transform || M.trs(this.o.position, this.o.rotation, this.o.scale); this.scene.objDirty = true; return this; }
  remove() { this.scene.instances = this.scene.instances.filter((i) => i !== this); this.scene.objDirty = true; }
}
/** Area light: rect | disk | sphere. Black body in its own right: it blocks and emits but does not reflect. */
export class Light {
  constructor(scene, o) { this.scene = scene; this.o = { type: 'rect', position: [0, 1, 0], target: [0, 0, 0], up: [0, 1, 0], size: [1, 1], radius: 0.1, color: [1, 1, 1], intensity: 1, power: null, feather: 0, gradient: 0, falloff: 0, spread: 0, twoSided: false, visible: false, on: true }; this.inst = new Instance(scene, { shape: 'rect' }); this.inst.light = this; scene.instances.push(this.inst); this.set(o); }
  set(o) {
    Object.assign(this.o, o); const l = this.o; let u, v, n, area; const s = typeof l.size === 'number' ? [l.size, l.size] : l.size;
    if (l.type === 'sphere') { n = [0, 1, 0]; u = [l.radius, 0, 0]; v = [0, 0, l.radius]; area = 4 * Math.PI * l.radius ** 2; this.inst.shape = SHAPES.sphere; this.inst.set({ transform: M.trs(l.position, [0, 0, 0, 1], l.radius) }); }
    else { n = V.norm(l.direction || V.sub(l.target, l.position)); let r = V.cross(n, l.up); if (V.len(r) < 1e-5) r = V.cross(n, [0, 0, 1]); r = V.norm(r); const w = V.cross(r, n), disk = l.type === 'disk', hx = disk ? l.radius : s[0] / 2, hy = disk ? l.radius : s[1] / 2; u = V.mul(r, hx); v = V.mul(w, hy); area = disk ? Math.PI * hx * hx : 4 * hx * hy; this.inst.shape = disk ? SHAPES.disk : SHAPES.rect; this.inst.set({ transform: new Float32Array([...u, 0, ...n, 0, ...v, 0, ...l.position, 1]) }); }
    this.inst.set({ visible: l.on, hidden: !l.visible, castShadow: l.castShadow !== false });
    const k = l.power != null ? l.power / (area * Math.PI) : l.intensity, e = l.color.map((c) => c * k), lum = 0.2126 * e[0] + 0.7152 * e[1] + 0.0722 * e[2];
    this.data = [...l.position, l.type === 'sphere' ? 2 : l.type === 'disk' ? 1 : 0, ...u, area, ...v, l.feather, ...n, l.twoSided ? 1 : 0, ...e, lum, l.radius, l.gradient, l.spread, l.falloff]; return this;
  }
  remove() { this.inst.remove(); }
}

export class Scene {
  constructor(gpu) {
    this.gpu = gpu; this.materials = []; this.meshes = []; this.instances = []; this.builder = new GeometryBuilder(gpu); this.film = new FilmTables(gpu); this.matDirty = this.objDirty = true; this.stats = {};
    this.pool = { nodes: gpu.buffer(4096 * NODE_WORDS * 4), tri: gpu.buffer(4096 * 48), triX: gpu.buffer(4096 * 16) }; this.nNodes = 0; this.nTris = 0; this.tlas = { base: 0, cap: 0 };
    this.lightU = gpu.uniforms('PtLights', { v: `vec4f[${MAX_LIGHTS * 6}]` }); this.version = 0;
    /** Homogeneous fog in a box, or null: { sigmaS, sigmaA, g, bounds: [lo, hi] } in 1/m. */
    this.fog = null; this.objBuf = gpu.buffer(OBJ * 4 * 64); this.matBuf = gpu.buffer(160 * 32);
  }
  /** Register a material; see materials.js for the definition fields. */
  material(def = {}) { if (this.materials.length >= 254) throw new Error('pathtrace: at most 254 materials'); const m = new Material(this, this.materials.length, def); this.materials.push(m); return m; }
  _alloc(nodes, tris) {
    const g = this.gpu, grow = (key, need, stride) => { const old = this.pool[key], bytes = need * stride; if (bytes <= old.size) return; const b = g.buffer(Math.ceil(Math.max(bytes, old.size * 1.5) / 256) * 256); g.enc.copyBufferToBuffer(old, 0, b, 0, old.size); g.flush(); old.destroy(); this.pool[key] = b; };
    grow('nodes', this.nNodes + nodes, NODE_WORDS * 4); grow('tri', this.nTris + tris, 48); grow('triX', this.nTris + tris, 16); const r = { nodeBase: this.nNodes, triBase: this.nTris }; this.nNodes += nodes; this.nTris += tris; return r;
  }
  /**
   * Triangle mesh { positions, normals?, uvs?, indices? } with a CPU binned-SAH BVH. Omit normals for flat facets.
   * opts: dynamic (allow update()), materials (Uint32Array, one absolute material id per triangle), leafSize.
   */
  mesh(src, { dynamic = false, materials = null, leafSize = 4 } = {}) {
    const t0 = performance.now(), g = this.gpu, m = new Mesh(); m.scene = this; m.dynamic = dynamic; m.triCount = (src.indices ? src.indices.length : src.positions.length / 3) / 3; m.posStride = m.nrmStride = 3; m.bounds = boundsOf(src.positions);
    const b2 = buildBVH2(triangleBoxes(src.positions, src.indices), m.triCount, { leafSize }); const est = Math.max(1, b2.nodes); Object.assign(m, this._alloc(0, m.triCount));
    const b4 = collapseBVH4(b2, { nodeBase: this.nNodes, leafBase: m.triBase }); m.nodeBase = this._alloc(b4.count, 0).nodeBase; m.levels = b4.levels; m.root = m.nodeBase; m.nodeCount = b4.count;
    g.flush(); g.write(this.pool.nodes, b4.words, m.nodeBase * NODE_WORDS * 4); const idx = src.indices && (src.indices instanceof Uint32Array ? src.indices : new Uint32Array(src.indices));
    m.src = { pos: g.buffer(src.positions), nrm: src.normals ? g.buffer(src.normals) : null, uv: src.uvs ? g.buffer(src.uvs) : null, idx: idx ? g.buffer(idx) : null, order: g.buffer(b2.order), mat: materials ? g.buffer(Uint32Array.from(materials, (x) => (x.id ?? x) + 1)) : null };
    this.builder.gather(m, this.pool); g.flush(); if (!dynamic) for (const k in m.src) m.src[k]?.destroy(); m.sah = sahCost(collapseBVH4Rebased(b4, m.nodeBase), b4.count); m.buildMs = performance.now() - t0; this.meshes.push(m); return m;
  }
  /**
   * Mesh living in GPU buffers, rebuilt with a GPU LBVH whenever invalidate() is called.
   * { positions, normals?, uvs?, indices?: GPUBuffer, maxTriangles, bounds: [lo, hi], stride?: 3|4 floats, normalStride?, count?: { buffer, offset (bytes), divisor } }
   * count.buffer[offset] / divisor = live triangle count (divisor 3 for an index/vertex count).
   */
  gpuMesh({ positions, normals = null, uvs = null, indices = null, maxTriangles, bounds, stride = 3, normalStride = stride, count = null }) {
    const m = new Mesh(); m.scene = this; m.gpu = true; m.triCount = Math.max(4, maxTriangles); m.posStride = stride; m.nrmStride = normalStride; m.bounds = bounds; m.src = { pos: positions, nrm: normals, uv: uvs, idx: indices, order: null, mat: null };
    if (count) { m.countBuffer = count.buffer; m.countOffset = (count.offset || 0) / 4; m.countDivisor = count.divisor || 1; } else if (maxTriangles < 4) throw new Error('pathtrace: gpuMesh needs at least 4 triangles or a count buffer');
    Object.assign(m, this._alloc(m.triCount, m.triCount)); m.root = m.nodeBase; m.lbvh = new Lbvh(this.gpu, this.builder, m.triCount); m.dirty = true; this.meshes.push(m); return m;
  }
  /** Place a Mesh or an analytic shape ('sphere' r=1, 'box' half=1, 'rect' half=1 xz, 'disk' r=1 xz, 'cylinder' r=1 y in [-1,1], 'plane' infinite xz). */
  add(what, opts = {}) { const i = new Instance(this, opts); if (what instanceof Mesh) { i.mesh = what; i.shape = 0; } else { i.shape = SHAPES[what]; if (!i.shape) throw new Error(`pathtrace: unknown shape "${what}"`); } this.instances.push(i); return i; }
  light(opts) { return new Light(this, opts); }
  get features() { const f = { sss: false, film: false, media: !!this.fog, disperse: false, tshadow: false }; for (const m of this.materials) { const x = m.features; for (const k in f) f[k] ||= x[k]; } return f; }
  /** Upload everything that changed. Called by PathTracer.render. Returns true when something changed. */
  commit() {
    const g = this.gpu; if (!this.matDirty && !this.objDirty) return false; g.flush(); this.version++;
    if (this.matDirty) { this.film.build(this.materials); const n = Math.max(1, this.materials.length), F = new Float32Array(n * 40), U = new Uint32Array(F.buffer); this.materials.forEach((m, i) => m.pack(F, U, i * 40)); if (F.byteLength > this.matBuf.size) { this.matBuf.destroy(); this.matBuf = g.buffer(F.byteLength * 2); } g.write(this.matBuf, F); this.matDirty = false; }
    if (this.objDirty) {
      const live = this.instances.filter((i) => i.o.visible), rank = (i) => (i.shape === 6 ? 0 : 1); live.sort((a, b) => rank(a) - rank(b)); const n = live.length, planes = live.filter((i) => i.shape === 6).length;
      const F = new Float32Array(Math.max(1, n) * OBJ), U = new Uint32Array(F.buffer), boxes = new Float32Array((n - planes) * 6); let nl = 0; const L = new Float32Array(MAX_LIGHTS * 24);
      live.forEach((it, i) => {
        const m = it.matrix, w = M.invert(m), o = i * OBJ; for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) { F[o + r * 4 + c] = w[c * 4 + r]; F[o + 12 + r * 4 + c] = m[c * 4 + r]; }
        let li = 0; if (it.light) { if (nl >= MAX_LIGHTS) throw new Error(`pathtrace: at most ${MAX_LIGHTS} lights`); L.set(it.light.data, nl * 24); li = ++nl; }
        const mat = it.o.material, id = mat == null ? 0 : mat.id ?? mat; U.set([it.shape, id, it.mesh ? it.mesh.root : 0, li], o + 24); U[o + 28] = (it.o.hidden ? 1 : 0) | (this.materials[id]?.m.transparentShadow && !it.light ? 2 : 0) | (it.o.castShadow ? 0 : 4);
        if (i >= planes) { const b = it.mesh ? it.mesh.bounds : it.shape === 3 || it.shape === 4 ? [[-1, 0, -1], [1, 0, 1]] : [[-1, -1, -1], [1, 1, 1]], q = (i - planes) * 6;
          for (let r = 0; r < 3; r++) { let lo = m[12 + r], hi = lo; for (let c = 0; c < 3; c++) { const x = m[c * 4 + r] * b[0][c], y = m[c * 4 + r] * b[1][c]; lo += Math.min(x, y); hi += Math.max(x, y); } const e = 1e-6 + 1e-6 * Math.max(Math.abs(lo), Math.abs(hi)); boxes[q + r] = lo - e; boxes[q + 3 + r] = hi + e; } }
      });
      if (F.byteLength > this.objBuf.size) { this.objBuf.destroy(); this.objBuf = g.buffer(F.byteLength * 2); } g.write(this.objBuf, F); this.lightU.set({ v: L }); this.nLights = nl; this.lights = L; this.planes = planes;
      const cnt = Math.max(1, n - planes); if (cnt > this.tlas.cap) { this.tlas = { base: this._alloc(cnt * 2, 0).nodeBase, cap: cnt * 2 }; }
      if (n > planes) { const b4 = collapseBVH4(buildBVH2(boxes, n - planes, { leafSize: 1 }), { nodeBase: this.tlas.base, leafMap: (i) => i + planes }); g.write(this.pool.nodes, b4.words, this.tlas.base * NODE_WORDS * 4); this.root = this.tlas.base; } else this.root = 0xffffffff;
      for (const m of this.meshes) if (m.dirty) { if (m.gpu) m.lbvh.build(m, this.pool); else { this.builder.gather(m, this.pool); this.builder.refit(m, this.pool); } m.dirty = false; }
      this.objDirty = false; this.stats = { objects: n, lights: nl, triangles: this.nTris, nodes: this.nNodes };
    }
    return true;
  }
  destroy() { for (const m of this.meshes) { m.lbvh?.destroy(); if (m.dynamic) for (const k in m.src) m.src[k]?.destroy(); } for (const b of Object.values(this.pool)) b.destroy(); this.objBuf.destroy(); this.matBuf.destroy(); this.lightU.destroy(); this.film.destroy(); }
}
const collapseBVH4Rebased = (b4, base) => { const w = b4.words.slice(); for (let i = 0; i < b4.count; i++) for (let k = 24; k < 28; k++) { const c = w[i * NODE_WORDS + k]; if (c < 0x80000000) w[i * NODE_WORDS + k] = c - base; } return w; };
export { V, Q };
