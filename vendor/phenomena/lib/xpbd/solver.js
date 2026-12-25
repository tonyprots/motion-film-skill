/** lib/xpbd/solver.js: GPU XPBD with small sub-steps (one Gauss-Seidel sweep per sub-step over graph-coloured constraints). */
import * as W from './kernels.js';
import { Colliders } from './colliders.js';

export class Solver {
  /**
   * @param gpu core Gpu
   * @param model Model
   * @param o { substep, gravity, wind, airDensity, maxSpeed, colliders, hooks: {wgsl, wind, force, binds}, rehash, contactRelax, chunk, smoothing, tearEvery }
   */
  constructor(gpu, model, o = {}) {
    this.gpu = gpu; this.model = model; this.o = o; this.h = o.substep || 1 / 6000; this.colliders = o.colliders || new Colliders(); this.acc = 0; this.time = 0; this.substeps = 0; this.steps = 0; this.chunk = o.chunk || 24; this.rehash = o.rehash || 8; this.tearEvery = o.tearEvery || 6;
    const m = (this.data = model.build()); this.count = m.N; this.bodies = model.bodies; this.materials = model.materials.map((x) => ({ ...x })); const n = m.N, b = (x, label) => gpu.buffer(x, { label: 'xpbd ' + label });
    this.self = model.bodies.some((x) => x.params.selfThickness > 0); this.triangles = m.idx.length > 0; this.aero = this.triangles && model.bodies.some((x) => x.params.drag > 0);
    const hashSize = 2 ** Math.ceil(Math.log2(Math.max(1024, n * 2))), pinTarget = new Float32Array(Math.max(1, m.pins.length) * 4), pinDef = new ArrayBuffer(Math.max(1, m.pins.length) * 8), pu = new Uint32Array(pinDef), pf = new Float32Array(pinDef);
    m.pins.forEach((i, k) => { pu[k * 2] = i; pf[k * 2 + 1] = m.pinW[k]; pinTarget.set([m.X[i * 4], m.X[i * 4 + 1], m.X[i * 4 + 2], 1], k * 4); }); this.pinCount = m.pins.length; this.pinData = pinTarget;
    const B = (this.buffers = {
      X: b(m.X, 'X'), D: b(m.D, 'D'), P: b(n * 16, 'P'), V: b(n * 16, 'V'), N: b(n * 16, 'N'), C: b(this.self ? n * 16 : 16, 'C'), R: b(m.R, 'rest'), info: b(m.info, 'info'), idx: b(m.idx.length ? m.idx : new Uint32Array(4), 'index'), adjOff: b(m.adjOff, 'adjOff'), adj: b(m.adj, 'adj'), pos: b(m.X, 'position'), nrm: b(n * 16, 'normal'), uv: b(m.uv, 'uv'),
      pins: b(new Uint32Array(pinDef), 'pins'), pinA: b(pinTarget, 'pinA'), pinB: b(pinTarget, 'pinB'), dist: b(m.dist, 'dist'), bend: b(m.bend, 'bend'), vol: b(m.vol, 'vol'), torn: b(16, 'torn'),
      ...(this.self ? { heads: b(hashSize * 4, 'heads'), next: b(n * 4, 'next'), near: b(n * W.K * 4, 'near') } : {}), ...(m.distRef ? { distRef: b(m.distRef, 'distRef'), bendRef: b(m.bendRef, 'bendRef') } : {}) });
    /** Render buffers. position/normal: vec4f per particle; velocity: vec4f (m/s); uv: vec2f; index: u32 triangle list (changes when the cloth tears). */
    this.position = B.pos; this.normal = B.nrm; this.uv = B.uv; this.velocity = B.V; this.index = B.idx; this.indexCount = m.idx.length; this.pinTarget = B.pinB;
    const t = model.bodies.map((x) => x.params.selfThickness); this.sim = gpu.uniforms('Sim', W.SIM_FIELDS, { gravity: o.gravity || [0, -9.81, 0], wind: o.wind || [0, 0, 0], airDensity: o.airDensity ?? 1.2, maxSpeed: o.maxSpeed || 60, particles: n, hashSize, cell: Math.max(1e-6, 2.1 * Math.max(0, ...t)), contactRelax: o.contactRelax ?? 0.4, h: this.h, rehash: this.h * this.rehash }); this.sim.strict = true; this._tables();
    const UB = GPUBufferUsage.UNIFORM, S = (this._S = gpu.device.createBuffer({ size: this.sim.byteLength, usage: UB | GPUBufferUsage.COPY_DST })), nb = m.batches.length; this.batches = m.batches;
    const bu = new Uint32Array(Math.max(1, nb) * 64); m.batches.forEach((x, i) => { bu[i * 64] = x.first; bu[i * 64 + 1] = x.count; }); this._batch = gpu.buffer(bu, { usage: UB }); this._sub = gpu.buffer(256 * 512, { usage: UB }); this._subData = new Float32Array(64 * 512); this._subU = new Uint32Array(this._subData.buffer);
    this._col = gpu.buffer(this.colliders.pack()); const hooks = o.hooks || {}, base = { S: { buffer: S }, ...B, col: this._col, distC: B.dist }, slice = (buf, i) => ({ buffer: buf, offset: i * 256, size: 16 }), k = (label, code, entry = 'main') => gpu.kernel({ label: 'xpbd ' + label, code, entry });
    // Bindings supplied by the user are resolved again on every advance: Uniforms move to a new slot on each set(), textures may be swapped, values may be functions.
    const resolve = (o) => Object.fromEntries(Object.entries(o || {}).map(([n, x]) => [n, typeof x === 'function' ? x() : x])); this._live = {};
    // Capture bind groups once: thousands of dispatches per frame must not rebuild cache keys.
    const groups = (kernel, binds) => { const g = []; kernel.bind({ setBindGroup: (i, x) => (g[i] = x) }, { ...base, ...binds }); return g; };
    const prep = (kernel, binds, count, live) => { const g = groups(kernel, binds); const wg = Math.ceil(count / kernel.wg[0]); return (p) => { p.setPipeline(kernel.pipeline); for (let i = 0; i < g.length; i++) p.setBindGroup(i, i && live ? this._live[live][i] : g[i]); p.dispatchWorkgroups(wg); }; };
    const U = this.sim, b0 = slice(this._sub, 0), K = { predict: k('predict', W.predictWGSL(U, hooks)), finish: k('finish', W.finishWGSL(U, this.colliders, this.self)) }; if (this.pinCount) { K.pins = k('pins', W.pinsWGSL(U)); K.pinEnd = k('pinEnd', W.pinEndWGSL(U)); }
    this._refresh = () => { this._live.predict = groups(K.predict, { B: b0, ...resolve(hooks.binds) }); this._live.finish = groups(K.finish, { B: b0, ...resolve(this.colliders.binds) }); };
    for (const [type, w] of [['dist', W.distWGSL], ['bend', W.bendWGSL], ['vol', W.volWGSL]]) if (m[type + 'Count']) K[type] = k(type, w(U));
    this._cons = m.batches.map((x, i) => prep(K[x.type], { B: slice(this._batch, i), cons: B[x.type] }, x.count)); this._sb = new Map();
    this._perSub = (i) => { let s = this._sb.get(i); if (!s) { const q = slice(this._sub, i); this._sb.set(i, (s = { predict: prep(K.predict, { B: q, ...resolve(hooks.binds) }, n, 'predict'), finish: prep(K.finish, { B: q, ...resolve(this.colliders.binds) }, n, 'finish'), pins: K.pins && prep(K.pins, { B: q }, this.pinCount), pinEnd: K.pins && prep(K.pinEnd, { B: q }, this.pinCount), tear: this._tears ? [...this._tears.map((f) => f(i)), ...this._retopo] : null })); } return s; };
    if (this.self) { const c = W.hashWGSL(U), h = (e, cnt) => prep(k(e, c, e), { B: b0 }, cnt); this._hash = [h('clear', hashSize), h('insert', n), h('gather', n)]; this._contact = h('solve', n); }
    if (this.triangles) this._area = prep(k('area', W.areaWGSL(U)), {}, n); const oc = W.outputWGSL(U); const step = (e) => prep(k(e, oc, e), {}, n), sm = this.triangles ? Math.ceil((o.smoothing ?? 2) / 2) : 0, pair = sm && model.bodies.some((x) => x.params.smooth > 0) ? [step('smoothA'), step('smoothB')] : []; this._rebase = step('rebase'); this._out = [step('place'), ...Array(sm).fill(pair).flat(), step('normals')];
    if (m.tears.length) { const kt = k('tear', W.tearWGSL(U, m.tearSlots)); this._retopo = []; this._tearU = []; this._tears = m.tears.map((x) => { const d = new ArrayBuffer(32), u = new Uint32Array(d), f = new Float32Array(d); u.set([x.first, x.count, x.spare]); f[3] = x.strain; f[4] = x.variation; f[5] = x.tip; const T = { buffer: gpu.buffer(new Uint8Array(d), { usage: UB }) }; this._tearU.push(T.buffer); return (i) => prep(kt, { B: slice(this._sub, i), T, tornCount: B.torn }, x.count); }); for (const y of ['dist', 'bend']) if (m[y + 'Count']) this._retopo.push(prep(k('retopo ' + y, W.retopoWGSL(U, y)), { cons: B[y], refs: B[y + 'Ref'] }, m[y + 'Count'])); }
    this._kernels = K; this.memory = Object.values(B).reduce((s, x) => s + x.size, 0); this.bytes = this.memory; this._upload(0); this._pass([...(this._area ? [this._area] : []), ...this._out]); gpu.flush();
  }
  _tables() { const bo = new Float32Array(192), mt = new Float32Array(384); this.bodies.forEach((x, i) => { const p = x.params; bo.set([p.thickness, p.friction, p.damping, p.drag, p.selfThickness, p.selfFriction, p.smooth, 0, p.dragArea, p.settle, p.tangentDrag, 0], i * 12); }); this.materials.forEach((x, i) => mt.set([x.damping || 0, x.creep ?? 0, x.maxPlastic ?? 1e9, x.yield || 0, x.flags || 0, x.scale ?? 1, x.compress ?? 1, x.hardening || 0], i * 8)); this.sim.set({ bodies: bo, mats: mt }); }
  _upload(time) { this.gpu.flush(); this.sim.set({ time, stepIndex: this.steps, lead: this.acc }); this.gpu.device.queue.writeBuffer(this._S, 0, this.sim.data); }
  _pass(list) { const p = this.gpu.enc.beginComputePass({ label: 'xpbd' }); for (const f of list) f(p); p.end(); }

  /** Change live parameters: { gravity, wind, airDensity, maxSpeed, contactRelax }. */
  set(o) { this.sim.set(o); return this; }
  /** Change body parameters (thickness, friction, damping, drag, selfThickness (<= initial), selfFriction, settle, tangentDrag, smooth). */
  setBody(body, o) { Object.assign((typeof body === 'number' ? this.bodies[body] : body).params, o); this._tables(); return this; }
  /** Change a constraint material: { scale (multiplies compliance), damping, compress, creep, yield, maxPlastic, hardening }. */
  setMaterial(id, o) { Object.assign(this.materials[id], o); this._tables(); return this; }
  /** Pin targets reached at the end of the next advance(): xyz per pin starting at pin slot `first`. */
  setPins(xyz, first = 0) { for (let i = 0; i < xyz.length / 3; i++) for (let k = 0; k < 3; k++) this.pinData[(first + i) * 4 + k] = xyz[i * 3 + k]; this._pinDirty = true; return this; }
  /** Free (or with on = true re-grab) pins [first, first + count). */
  releasePins(first = 0, count = this.pinCount - first, on = false) { for (let i = first; i < first + count; i++) this.pinData[i * 4 + 3] = on ? 1 : 0; this._pinDirty = true; return this; }

  /**
   * Advance by dt seconds: runs floor((dt + carry) / substep) sub-steps, then refreshes position/normal. Records and submits; returns the sub-step count.
   * Collider and pin targets belong to the requested time; the sub-steps cover only their share of the way there and position is extrapolated over the
   * remaining fraction of a sub-step, so motion stays even when dt is not a multiple of the sub-step, or shorter than one.
   */
  advance(dt) {
    this.acc += dt; let n = Math.floor(this.acc / this.h + 1e-6); this.acc = Math.max(0, this.acc - n * this.h); if (!n) { if (dt > 0) { this._upload(this.time); this._pass(this._out); this.gpu.flush(); } return 0; } const total = n, F = Math.min(1, (n * this.h) / (n * this.h + this.acc)); this._refresh();
    while (n > 0) { const c = Math.min(n, 512); this._run(c, (F * (total - n)) / total, (F * (total - n + c)) / total, n === c); n -= c; }
    this.colliders.commit(F); this.steps++; return total;
  }
  _run(n, a0, a1, last) {
    const g = this.gpu, q = g.device.queue, s = this._subData; this._upload(this.time); for (let i = 0; i < n; i++) { this._subU[i * 64] = this.substeps + i; s[i * 64 + 1] = (i + 1) * this.h; s[i * 64 + 2] = a0 + ((a1 - a0) * i) / n; s[i * 64 + 3] = a0 + ((a1 - a0) * (i + 1)) / n; } q.writeBuffer(this._sub, 0, s, 0, n * 64); q.writeBuffer(this._col, 0, this.colliders.pack());
    if (this._pinDirty) { q.writeBuffer(this.buffers.pinB, 0, this.pinData); this._pinDirty = false; }
    for (let i = 0; i < n; i += this.chunk) { const l = []; for (let j = i; j < Math.min(n, i + this.chunk); j++) { const p = this._perSub(j), k = this.substeps++;
        if (this.aero && k % 4 === 0) l.push(this._area); if (this.self && k % this.rehash === 0) l.push(...this._hash);
        l.push(p.predict); if (p.pins) l.push(p.pins); l.push(...this._cons); if (this.self) l.push(this._contact); l.push(p.finish); if (p.tear && k % this.tearEvery === 0) l.push(...p.tear); }
      if (i + this.chunk >= n) { if (last && this.pinCount) l.push(this._perSub(n - 1).pinEnd); l.push(this._rebase); l.push(...this._out); } this._pass(l); g.flush(); }
    this.time += n * this.h;
  }

  /**
   * Quasi-static projection of the start pose: `steps` sub-steps in which velocities are discarded, so a pose that does not match the rest shape is
   * pulled into it without the stored strain turning into motion. Simulated time does not advance.
   */
  relax(steps = 300) {
    const damp = this.bodies.map((b) => b.params.damping), t = this.time, a = this.acc; for (const b of this.bodies) b.params.damping = 1e9; this._tables(); this.acc = 0; this.advance(steps * this.h);
    this.bodies.forEach((b, i) => (b.params.damping = damp[i])); this._tables(); this.time = t; this.acc = a; this.gpu.clear(this.velocity); this.gpu.flush(); return this;
  }

  /** Copy a body (or everything) to the CPU as a Mesh { positions, normals, uvs, indices }, e.g. for a path tracer BVH. Unused tear slots are left out of the index list. */
  async readMesh(body) {
    const [p, m, idx] = [await this.gpu.read(this.position), await this.gpu.read(this.normal), await this.gpu.read(this.index, Uint32Array)], first = body ? body.first : 0, ranges = body ? [[body.first, body.count], ...(body.spareCount ? [[body.spareFirst, body.spareCount]] : [])] : [[0, this.count]], n = ranges.reduce((s, r) => s + r[1], 0);
    const positions = new Float32Array(n * 3), normals = new Float32Array(n * 3), uvs = new Float32Array(n * 2); let k = 0; for (const [f, c] of ranges) for (let i = f; i < f + c; i++, k++) { for (let a = 0; a < 3; a++) { positions[k * 3 + a] = p[i * 4 + a]; normals[k * 3 + a] = m[i * 4 + a]; } uvs[k * 2] = this.data.uv[i * 2]; uvs[k * 2 + 1] = this.data.uv[i * 2 + 1]; }
    const i0 = body ? body.firstIndex : 0, ic = body ? body.indexCount : this.indexCount, off = body?.spareCount ? body.spareFirst - body.count : 0; return { positions, normals, uvs, indices: idx.slice(i0, i0 + ic).map((i) => (body && body.spareCount && i >= body.spareFirst ? i - off : i - first)) };
  }
  /** Diagnostics (slow, reads back): speeds, kinetic energy, strain statistics of the stretch layer, tetra volume, vertices split by tearing. */
  async measure() {
    const p = await this.gpu.read(this.position), v = await this.gpu.read(this.buffers.V), d = await this.gpu.read(this.buffers.D), c = await this.gpu.read(this.buffers.dist), cu = new Uint32Array(c.buffer), torn = (await this.gpu.read(this.buffers.torn, Uint32Array))[0]; let ke = 0, vmax = 0, vs = 0, n = 0, bad = 0, minY = 1e9;
    for (let i = 0; i < this.count; i++) { const w = d[i * 4 + 3]; if (w < 0) continue; const s2 = v[i * 4] ** 2 + v[i * 4 + 1] ** 2 + v[i * 4 + 2] ** 2; if (!Number.isFinite(p[i * 4] + s2)) { bad++; continue; } if (w > 0) ke += (0.5 * s2) / w; vmax = Math.max(vmax, Math.sqrt(s2)); vs += s2; n++; minY = Math.min(minY, p[i * 4 + 1]); }
    const e = []; for (const b of this.batches) if (b.type === 'dist' && b.layer === 40) for (let k = b.first; k < b.first + b.count; k++) { const a = cu[k * 6], q = cu[k * 6 + 1]; if (a === 0xffffffff) continue; e.push(Math.hypot(p[a * 4] - p[q * 4], p[a * 4 + 1] - p[q * 4 + 1], p[a * 4 + 2] - p[q * 4 + 2]) / c[k * 6 + 2] - 1); } e.sort((a, b) => a - b);
    let vol = 0; const T = new Uint32Array(this.data.vol.buffer); for (let k = 0; k < this.data.volCount; k++) { const [a, b, q, r] = T.subarray(k * 7, k * 7 + 4), P = (i, j) => p[i * 4 + j] - p[a * 4 + j]; vol += (P(b, 0) * (P(q, 1) * P(r, 2) - P(q, 2) * P(r, 1)) - P(b, 1) * (P(q, 0) * P(r, 2) - P(q, 2) * P(r, 0)) + P(b, 2) * (P(q, 0) * P(r, 1) - P(q, 1) * P(r, 0))) / 6; }
    const at = (x) => (e.length ? e[Math.min(e.length - 1, Math.floor(x * e.length))] : 0); return { time: this.time, kinetic: ke, maxSpeed: vmax, rmsSpeed: Math.sqrt(vs / n), strainP01: at(0.01), strainMedian: at(0.5), strainP99: at(0.99), strainMax: at(1), volume: vol, torn, bad, minY };
  }
  dispose() { for (const b of Object.values(this.buffers)) b.destroy(); for (const b of [this._S, this._batch, this._sub, this._col, ...(this._tearU || [])]) b.destroy(); this.sim.destroy(); }
}
