/**
 * core/gpu.js — a thin, dependency-free convenience layer over raw WebGPU.
 *
 *  - Named bindings: kernels/pipelines reflect their WGSL, so you bind by variable name.
 *  - `#include <chunk>`: deduplicated WGSL includes (see core/wgsl/).
 *  - Uniforms: struct layout generated from JS, every set() is safe mid-frame (ring-allocated).
 *  - One implicit command encoder: `gpu.enc`; `gpu.flush()` submits it.
 */
import { resolveIncludes } from './wgsl/index.js';

const CS = 4, VS = 1, FS = 2; // GPUShaderStage
let uid = 1;
const ids = new WeakMap();
const idOf = (o) => { let i = ids.get(o); if (!i) ids.set(o, (i = uid++)); return i; };

/* ------------------------------------------------------------------ reflection */
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');

function reflect(code) {
  const src = stripComments(code);
  const vars = {};
  const re = /@group\(\s*(\d+)\s*\)\s*@binding\(\s*(\d+)\s*\)\s*var\s*(<[^>]*>)?\s*(\w+)\s*:\s*([^;]+);/g;
  let m;
  while ((m = re.exec(src))) vars[m[4]] = { group: +m[1], binding: +m[2], space: (m[3] || '').replace(/[<>\s]/g, ''), type: m[5].replace(/\s+/g, '') };
  // functions, with bodies found by brace matching
  const fns = {};
  const fre = /((?:@\w+(?:\([^)]*\))?\s*)*)fn\s+(\w+)\s*\(/g;
  while ((m = fre.exec(src))) {
    let i = src.indexOf('{', fre.lastIndex), depth = 0, j = i;
    for (; j < src.length; j++) { if (src[j] === '{') depth++; else if (src[j] === '}' && --depth === 0) break; }
    const body = src.slice(i, j + 1);
    const wg = /@workgroup_size\(([^)]*)\)/.exec(m[1]);
    fns[m[2]] = { attrs: m[1], ids: new Set(body.match(/[A-Za-z_]\w*/g) || []), wg: wg && wg[1] };
    fre.lastIndex = j;
  }
  // module-scope consts used in workgroup_size
  const consts = {};
  for (const c of src.matchAll(/const\s+(\w+)\s*(?::\s*\w+)?\s*=\s*(\d+)[ui]?\s*;/g)) consts[c[1]] = +c[2];
  const used = (entry) => {
    const seen = new Set(), out = new Set(), st = [entry];
    while (st.length) {
      const f = st.pop(); if (seen.has(f)) continue; seen.add(f);
      if (!fns[f]) throw new Error(`WGSL entry point "${f}" not found`);
      for (const id of fns[f].ids) { if (vars[id]) out.add(id); if (fns[id] && !seen.has(id)) st.push(id); }
    }
    return out;
  };
  const wgSize = (entry) => { const w = (fns[entry].wg || '1').split(',').map((s) => { s = s.trim(); return consts[s] ?? (parseInt(s) || 1); }); return [w[0], w[1] || 1, w[2] || 1]; };
  return { vars, used, wgSize };
}

function layoutEntry(v, visibility) {
  const e = { binding: v.binding, visibility }, t = v.type;
  if (v.space.startsWith('uniform')) e.buffer = { type: 'uniform' };
  else if (v.space.startsWith('storage')) e.buffer = { type: v.space.includes('read_write') ? 'storage' : 'read-only-storage' };
  else if (t === 'sampler') e.sampler = { type: 'filtering' };
  else if (t === 'sampler_comparison') e.sampler = { type: 'comparison' };
  else {
    const dimOf = (s) => ({ '1d': '1d', '2d': '2d', '2d_array': '2d-array', '3d': '3d', cube: 'cube', cube_array: 'cube-array' })[s];
    let m;
    if ((m = /^texture_storage_(\w+?)<(\w+),(\w+)>$/.exec(t))) e.storageTexture = { format: m[2], access: { write: 'write-only', read: 'read-only', read_write: 'read-write' }[m[3]], viewDimension: dimOf(m[1]) };
    else if ((m = /^texture_depth_multisampled_2d$/.exec(t))) e.texture = { sampleType: 'depth', multisampled: true };
    else if ((m = /^texture_depth_(\w+)$/.exec(t))) e.texture = { sampleType: 'depth', viewDimension: dimOf(m[1]) };
    else if ((m = /^texture_multisampled_2d<(\w+)>$/.exec(t))) e.texture = { sampleType: 'unfilterable-float', multisampled: true };
    else if ((m = /^texture_(\w+?)<(\w+)>$/.exec(t))) e.texture = { sampleType: { f32: 'float', u32: 'uint', i32: 'sint' }[m[2]], viewDimension: dimOf(m[1]) };
    else throw new Error(`Cannot reflect binding type "${t}"`);
  }
  return e;
}

/* ------------------------------------------------------------------ resources */
export class Tex {
  constructor(gpu, d) {
    const s = Array.isArray(d.size) ? d.size : [d.size, d.size];
    this.gpu = gpu; this.width = s[0]; this.height = s[1] ?? 1; this.depth = s[2] ?? 1; this.size = [this.width, this.height, this.depth];
    this.format = d.format || 'rgba16float'; this.dim = d.dim || (s[2] > 1 && !d.array && !d.cube ? '3d' : '2d'); this.mips = d.mips === true ? 1 + Math.floor(Math.log2(Math.max(this.width, this.height, this.dim === '3d' ? this.depth : 1))) : d.mips || 1;
    this.cube = !!d.cube; this.array = !!d.array;
    const depthFmt = this.format.startsWith('depth'), srgb = this.format.endsWith('srgb');
    const TU = GPUTextureUsage;
    let usage = d.usage;
    if (usage == null) {
      usage = TU.TEXTURE_BINDING | TU.COPY_SRC | TU.COPY_DST;
      if (this.dim !== '1d') usage |= TU.RENDER_ATTACHMENT;
      if (!depthFmt && !srgb && !d.samples) usage |= TU.STORAGE_BINDING;
      if (depthFmt) usage &= ~TU.COPY_DST;
    }
    this.handle = gpu.device.createTexture({ label: d.label, size: s, format: this.format, dimension: this.dim, mipLevelCount: this.mips, sampleCount: d.samples || 1, usage });
    this._v = new Map();
  }
  /** Default view (all mips), or a specific {mip, layer, ...}. Views are cached. */
  view(o) {
    const k = o ? JSON.stringify(o) : '';
    let v = this._v.get(k);
    if (!v) {
      const d = {};
      if (this.cube) d.dimension = 'cube'; else if (this.array) d.dimension = '2d-array';
      if (o) { if (o.mip != null) { d.baseMipLevel = o.mip; d.mipLevelCount = 1; } if (o.layer != null) { d.baseArrayLayer = o.layer; d.arrayLayerCount = 1; d.dimension = '2d'; } if (o.aspect) d.aspect = o.aspect; if (o.dimension) d.dimension = o.dimension; }
      this._v.set(k, (v = this.handle.createView(d)));
    }
    return v;
  }
  write(data, { mip = 0, layer = 0, bytesPerPixel } = {}) {
    const bpp = bytesPerPixel || { r8unorm: 1, rgba8unorm: 4, r32float: 4, rg32float: 8, rgba32float: 16, rgba16float: 8, r16float: 2, rg16float: 4, r32uint: 4 }[this.format];
    const w = Math.max(1, this.width >> mip), h = Math.max(1, this.height >> mip), z = this.dim === '3d' ? Math.max(1, this.depth >> mip) : 1;
    this.gpu.device.queue.writeTexture({ texture: this.handle, mipLevel: mip, origin: [0, 0, layer] }, data, { bytesPerRow: w * bpp, rowsPerImage: h }, [w, h, z]);
    return this;
  }
  destroy() { this.handle.destroy(); }
}

/** Two identical resources; read from `.read`, write to `.write`, then `.swap()`. */
export class PingPong { constructor(a, b) { this.read = a; this.write = b; } swap() { const t = this.read; this.read = this.write; this.write = t; } destroy() { this.read.destroy(); this.write.destroy(); } }

const TYPES = { f32: [4, 4, 1], u32: [4, 4, 1], i32: [4, 4, 1], vec2f: [8, 8, 2], vec3f: [16, 12, 3], vec4f: [16, 16, 4], vec2u: [8, 8, 2], vec3u: [16, 12, 3], vec4u: [16, 16, 4], vec2i: [8, 8, 2], vec3i: [16, 12, 3], vec4i: [16, 16, 4], mat4x4f: [16, 64, 16] };
/**
 * Uniform block. `fields` maps names to WGSL types ('f32','vec3f','mat4x4f','vec4f[8]'; arrays need 16-byte elements).
 * `.wgsl` is the struct source. `.set({...})` may be called any number of times per frame: each call gets its own slot.
 */
export class Uniforms {
  constructor(gpu, name, fields, init) {
    this.gpu = gpu; this.name = name; this.f = {}; let off = 0, src = `struct ${name} {\n`;
    for (const [k, t] of Object.entries(fields)) {
      const a = /^(\w+)\[(\d+)\]$/.exec(t), base = TYPES[a ? a[1] : t]; if (!base) throw new Error(`Uniform type ${t}?`);
      const [al, sz, n] = base; const cnt = a ? +a[2] : 1; if (a && sz % 16) throw new Error(`Uniform array ${k}: element must be 16-byte sized`);
      off = Math.ceil(off / (a ? 16 : al)) * (a ? 16 : al); this.f[k] = { off, n: n * cnt, kind: (a ? a[1] : t).endsWith('u') || t === 'u32' ? 'u' : (a ? a[1] : t).endsWith('i') || t === 'i32' ? 'i' : 'f' };
      off += sz * cnt; src += `  ${k}: ${a ? `array<${a[1]}, ${cnt}>` : t},\n`;
    }
    this.wgsl = src + '}\n'; this.byteLength = Math.ceil(off / 16) * 16; this.stride = Math.ceil(this.byteLength / 256) * 256; this.slots = 128; this.slot = 0; this.epoch = 0; this.used = 0;
    this.buffer = gpu.device.createBuffer({ label: name, size: this.stride * this.slots, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.data = new ArrayBuffer(this.byteLength); this.v = { f: new Float32Array(this.data), u: new Uint32Array(this.data), i: new Int32Array(this.data) }; this.values = {};
    this.set(init || {});
  }
  set(vals) {
    for (const k in vals) {
      const f = this.f[k]; if (!f) { if (this.strict) throw new Error(`Uniform ${this.name}.${k}?`); continue; }
      const x = vals[k], o = f.off >> 2; this.values[k] = x;
      if (typeof x === 'number' || typeof x === 'boolean') this.v[f.kind][o] = +x; else { const flat = Array.isArray(x[0]) ? x.flat() : x; for (let i = 0; i < Math.min(f.n, flat.length); i++) this.v[f.kind][o + i] = flat[i]; }
    }
    if (this.epoch !== this.gpu.epoch) { this.epoch = this.gpu.epoch; this.used = 0; }
    if (++this.used >= this.slots) { this.gpu.flush(); this.epoch = this.gpu.epoch; this.used = 1; }
    this.slot = (this.slot + 1) % this.slots;
    this.gpu.device.queue.writeBuffer(this.buffer, this.slot * this.stride, this.data);
    return this;
  }
  get binding() { return { buffer: this.buffer, offset: this.slot * this.stride, size: this.byteLength }; }
  destroy() { this.buffer.destroy(); }
}

/* ------------------------------------------------------------------ programs */
class Program {
  constructor(gpu, code, entries, label) {
    this.gpu = gpu; this.label = label; this.code = resolveIncludes(code);
    this.module = gpu.module(this.code, label);
    const r = reflect(this.code); this.vars = {}; const groups = [];
    for (const [entry, stage] of entries) for (const n of r.used(entry)) { const v = r.vars[n]; (this.vars[n] ||= { ...v, vis: 0 }).vis |= stage; }
    for (const n in this.vars) { const v = this.vars[n]; (groups[v.group] ||= []).push([n, v]); }
    for (let i = 0; i < groups.length; i++) groups[i] ||= [];
    this.groups = groups;
    this.bgls = groups.map((g, i) => gpu.device.createBindGroupLayout({ label: `${label}:${i}`, entries: g.map(([, v]) => layoutEntry(v, v.vis)) }));
    this.layout = gpu.device.createPipelineLayout({ bindGroupLayouts: this.bgls }); this.r = r; this.cache = new Map();
  }
  bind(pass, b) {
    this.groups.forEach((g, gi) => {
      let key = ''; const ent = [];
      for (const [n, v] of g) {
        let x = b[n]; if (x === undefined || x === null) throw new Error(`${this.label}: missing binding "${n}" (needs: ${Object.keys(this.vars).join(', ')})`);
        let res;
        if (x instanceof Tex) res = x.view(); else if (x instanceof Uniforms) res = x.binding; else if (x instanceof GPUBuffer) res = { buffer: x }; else res = x;
        key += res.buffer ? `${idOf(res.buffer)}+${res.offset || 0}:${res.size || 0},` : `${idOf(res)},`;
        ent.push({ binding: v.binding, resource: res });
      }
      let bg = this.cache.get(gi + '|' + key);
      if (!bg) { if (this.cache.size > 2048) this.cache.clear(); bg = this.gpu.device.createBindGroup({ label: this.label, layout: this.bgls[gi], entries: ent }); this.cache.set(gi + '|' + key, bg); }
      pass.setBindGroup(gi, bg);
    });
  }
}

/** Compute kernel. */
export class Kernel extends Program {
  constructor(gpu, { code, entry = 'main', label = entry, constants }) {
    super(gpu, code, [[entry, CS]], label); this.wg = this.r.wgSize(entry);
    this.pipeline = gpu.device.createComputePipeline({ label, layout: this.layout, compute: { module: this.module, entryPoint: entry, constants } });
  }
  /** Dispatch explicit workgroup counts. */
  run(binds, x = 1, y = 1, z = 1) { const p = this.gpu.enc.beginComputePass({ label: this.label }); p.setPipeline(this.pipeline); this.bind(p, binds); p.dispatchWorkgroups(x, y, z); p.end(); return this; }
  /** Dispatch enough workgroups to cover this many invocations. */
  over(binds, nx, ny = 1, nz = 1) {
    if (nx?.length) [nx, ny = 1, nz = 1] = nx; return this.run(binds, Math.ceil(nx / this.wg[0]), Math.ceil(ny / this.wg[1]), Math.ceil(nz / this.wg[2]));
  }
  indirect(binds, buffer, offset = 0) { const p = this.gpu.enc.beginComputePass({ label: this.label }); p.setPipeline(this.pipeline); this.bind(p, binds); p.dispatchWorkgroupsIndirect(buffer, offset); p.end(); return this; }
}

export const BLEND = {
  add: { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: { srcFactor: 'one', dstFactor: 'one' } },
  premultiplied: { color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } },
  alpha: { color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } },
  multiply: { color: { srcFactor: 'zero', dstFactor: 'src' }, alpha: { srcFactor: 'zero', dstFactor: 'one' } },
};
/** Raster pipeline. Vertex pulling from storage buffers is the expected style, `buffers` is available for classic layouts. */
export class Raster extends Program {
  constructor(gpu, { code, vs = 'vs', fs = 'fs', targets = ['rgba16float'], depth, topology = 'triangle-list', cull = 'none', buffers, samples = 1, label = fs || vs, stripIndexFormat }) {
    super(gpu, code, fs ? [[vs, VS], [fs, FS]] : [[vs, VS]], label);
    const dp = depth && (depth === true ? {} : depth);
    this.pipeline = gpu.device.createRenderPipeline({
      label, layout: this.layout, vertex: { module: this.module, entryPoint: vs, buffers },
      fragment: fs ? { module: this.module, entryPoint: fs, targets: targets.map((t) => typeof t === 'string' ? { format: t } : { ...t, blend: typeof t.blend === 'string' ? BLEND[t.blend] : t.blend }) } : undefined,
      primitive: { topology, cullMode: cull, stripIndexFormat }, multisample: { count: samples },
      depthStencil: dp ? { format: dp.format || 'depth32float', depthWriteEnabled: dp.write ?? true, depthCompare: dp.compare || 'less', depthBias: dp.bias || 0, depthBiasSlopeScale: dp.slope || 0 } : undefined,
    });
  }
  /** Draw inside an open pass. */
  draw(pass, binds, count, instances = 1, first = 0) { pass.setPipeline(this.pipeline); this.bind(pass, binds); pass.draw(count, instances, first); return this; }
  drawIndexed(pass, binds, indexBuffer, count, instances = 1, format = 'uint32') { pass.setPipeline(this.pipeline); this.bind(pass, binds); pass.setIndexBuffer(indexBuffer, format); pass.drawIndexed(count, instances); return this; }
  drawIndirect(pass, binds, buffer, offset = 0) { pass.setPipeline(this.pipeline); this.bind(pass, binds); pass.drawIndirect(buffer, offset); return this; }
  /** Fullscreen triangle straight to one or several targets. */
  full(binds, targets, { clear, load = !clear } = {}) { const p = this.gpu.pass(targets, { clear, load }); this.draw(p, binds, 3); p.end(); return this; }
}

const FULLSCREEN_VS = /* wgsl */`
struct FsIn { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> FsIn { var o: FsIn; let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u)); o.pos = vec4f(p * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0); o.uv = p; return o; }
`;

/* ------------------------------------------------------------------ device */
export class Gpu {
  static async create({ onError } = {}) {
    if (!navigator.gpu) throw new Error('WebGPU is not available. Use a recent Chrome, Edge or Safari.');
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }); if (!adapter) throw new Error('No WebGPU adapter found.');
    const want = ['float32-filterable', 'float32-blendable', 'timestamp-query', 'shader-f16', 'subgroups', 'texture-formats-tier1', 'texture-formats-tier2', 'rg11b10ufloat-renderable', 'indirect-first-instance', 'clip-distances', 'dual-source-blending'];
    const L = adapter.limits, limits = {};
    for (const k of ['maxBufferSize', 'maxStorageBufferBindingSize', 'maxStorageBuffersPerShaderStage', 'maxStorageTexturesPerShaderStage', 'maxComputeInvocationsPerWorkgroup', 'maxComputeWorkgroupStorageSize', 'maxComputeWorkgroupSizeX', 'maxComputeWorkgroupSizeY', 'maxComputeWorkgroupSizeZ', 'maxSampledTexturesPerShaderStage', 'maxTextureDimension2D', 'maxTextureDimension3D', 'maxColorAttachmentBytesPerSample', 'maxColorAttachments']) if (L[k] != null) limits[k] = L[k];
    const device = await adapter.requestDevice({ requiredFeatures: want.filter((f) => adapter.features.has(f)), requiredLimits: limits });
    return new Gpu(device, adapter, onError);
  }
  constructor(device, adapter, onError) {
    this.device = device; this.adapter = adapter; this.epoch = 1; this._enc = null; this.errors = []; this.modules = new Map();
    this.onError = onError || ((m) => console.error(m));
    device.onuncapturederror = (e) => this.report(e.error.message); device.lost.then((i) => { if (i.reason !== 'destroyed') this.report('DEVICE LOST: ' + i.message); this.lost = true; });
    const s = (o) => device.createSampler(o);
    /** Shared samplers. */
    this.samplers = { linear: s({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' }), repeat: s({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat', addressModeW: 'repeat', maxAnisotropy: 8 }), nearest: s({}), env: s({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'clamp-to-edge' }), shadow: s({ compare: 'less', magFilter: 'linear', minFilter: 'linear' }) };
  }
  report(m) { if (this.errors.length < 40) { this.errors.push(m); this.onError(m); } }
  module(code, label) {
    let m = this.modules.get(code); if (m) return m;
    m = this.device.createShaderModule({ code, label }); this.modules.set(code, m);
    m.getCompilationInfo().then((info) => { for (const x of info.messages) if (x.type === 'error') { const L = code.split('\n'); this.report(`WGSL ${label}:${x.lineNum}:${x.linePos} ${x.message}\n` + L.slice(Math.max(0, x.lineNum - 3), x.lineNum + 2).map((l, i) => `${Math.max(1, x.lineNum - 2) + i} | ${l}`).join('\n')); } });
    return m;
  }
  /** Current command encoder (created lazily). */
  get enc() { return (this._enc ||= this.device.createCommandEncoder()); }
  /** Submit everything recorded so far. */
  flush() { if (this._enc) { const c = this._enc.finish(); this._enc = null; this.device.queue.submit([c]); } this.epoch++; }
  /** Submit and wait for the GPU to finish. Use between heavy chunks so no single submission runs > ~0.5 s. */
  async sync() { this.flush(); await this.device.queue.onSubmittedWorkDone(); }
  /** Storage buffer from a byte size or typed array. */
  buffer(src, { usage = 0, label } = {}) {
    const U = GPUBufferUsage, data = typeof src === 'number' ? null : src, size = Math.max(16, Math.ceil((data ? data.byteLength : src) / 4) * 4);
    const b = this.device.createBuffer({ label, size, usage: U.STORAGE | U.COPY_SRC | U.COPY_DST | U.VERTEX | U.INDEX | U.INDIRECT | usage });
    if (data) this.device.queue.writeBuffer(b, 0, data.buffer, data.byteOffset, data.byteLength); return b;
  }
  /** NOTE: queue writes land before ALL commands recorded since the last flush(). */
  write(buffer, data, offset = 0) { this.device.queue.writeBuffer(buffer, offset, data.buffer, data.byteOffset, data.byteLength); }
  clear(buffer, offset, size) { this.enc.clearBuffer(buffer, offset, size); }
  copy(a, b, size = Math.min(a.size, b.size)) { this.enc.copyBufferToBuffer(a, 0, b, 0, size); }
  copyTex(a, b) { this.enc.copyTextureToTexture({ texture: a.handle }, { texture: b.handle }, a.size); }
  texture(d) { return new Tex(this, d); }
  pingpong(d) { return d.size !== undefined && (d.format || Array.isArray(d.size)) ? new PingPong(this.texture(d), this.texture(d)) : new PingPong(this.buffer(d.bytes), this.buffer(d.bytes)); }
  uniforms(name, fields, init) { return new Uniforms(this, name, fields, init); }
  kernel(o) { return new Kernel(this, o); }
  raster(o) { return new Raster(this, o); }
  /** Fullscreen fragment pipeline: `code` defines `@fragment fn fs(in: FsIn) -> @location(0) vec4f` with in.uv (0,0 top-left) and in.pos. */
  screen(o) { return new Raster(this, { ...o, code: FULLSCREEN_VS + o.code }); }
  /** Begin a render pass. targets: Tex | view | array. depth: Tex. */
  pass(targets, { clear, load, depth, depthLoad, depthClear = 1, depthReadOnly } = {}) {
    const arr = Array.isArray(targets) ? targets : targets ? [targets] : [];
    const v = (t) => t instanceof Tex ? t.view({ mip: 0 }) : t;
    return this.enc.beginRenderPass({
      colorAttachments: arr.map((t) => ({ view: v(t), loadOp: load ? 'load' : 'clear', clearValue: clear || [0, 0, 0, 0], storeOp: 'store' })),
      depthStencilAttachment: depth ? (depthReadOnly ? { view: v(depth), depthReadOnly: true } : { view: v(depth), depthLoadOp: depthLoad ? 'load' : 'clear', depthClearValue: depthClear, depthStoreOp: 'store' }) : undefined,
    });
  }
  /** Read a buffer back to the CPU. */
  async read(buffer, Type = Float32Array, bytes = buffer.size, offset = 0) {
    const r = this.device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }); this.enc.copyBufferToBuffer(buffer, offset, r, 0, bytes); this.flush();
    await r.mapAsync(GPUMapMode.READ); const out = new Type(r.getMappedRange().slice(0)); r.destroy(); return out;
  }
  /** Generate mips for a 2D (or cube/array) or 3D float texture. */
  mips(tex) {
    if (tex.dim === '3d') {
      const k = (this._mip3 ||= {})[tex.format] ||= this.kernel({ label: 'mip3d', code: `@group(0) @binding(0) var src: texture_3d<f32>; @group(0) @binding(1) var dst: texture_storage_3d<${tex.format}, write>; @group(0) @binding(2) var smp: sampler;
        @compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) i: vec3u) { let s = textureDimensions(dst); if (any(i >= s)) { return; } textureStore(dst, i, textureSampleLevel(src, smp, (vec3f(i) + 0.5) / vec3f(s), 0.0)); }` });
      for (let m = 1; m < tex.mips; m++) k.over({ src: tex.view({ mip: m - 1 }), dst: tex.view({ mip: m }), smp: this.samplers.linear }, tex.size.map((s) => Math.max(1, s >> m)));
      return;
    }
    const p = (this._mip2 ||= {})[tex.format] ||= this.screen({ label: 'mip2d', targets: [tex.format], code: `@group(0) @binding(0) var src: texture_2d<f32>; @group(0) @binding(1) var smp: sampler; @fragment fn fs(in: FsIn) -> @location(0) vec4f { return textureSampleLevel(src, smp, in.uv, 0.0); }` });
    for (let l = 0; l < (tex.cube || tex.array ? tex.depth : 1); l++) for (let m = 1; m < tex.mips; m++) p.full({ src: tex.view({ mip: m - 1, layer: l, dimension: '2d' }), smp: this.samplers.linear }, tex.view({ mip: m, layer: l, dimension: '2d' }));
  }
}
