/**
 * lib/raster/renderer.js — SceneRenderer: forward PBR with a depth/normal prepass, PCSS shadows, GTAO, planar + screen-space reflections and volumetric fog.
 * Knows nothing about scenes; everything stochastic is seeded per sub-frame so the host's accumulation converges.
 */
import { M, V } from '../../core/math.js';
import { Environment } from './env.js';
import { lightingWGSL, LIGHT_FIELDS, MAX_LIGHTS, MAX_SHADOW_VIEWS } from './wgsl-lighting.js';
import { surfaceModule, CAM_FIELDS, OBJ_FIELDS, MATERIAL_BASE } from './wgsl-surface.js';
import * as S from './wgsl-screen.js';
import { boundingRadius, packInstances, INSTANCE_FLOATS } from './shapes.js';

let ids = 1;
const HDR = 'rgba16float', IDENT = M.ident();
export const RENDER_DEFAULTS = {
  shadowSize: 2048, blockerTaps: 10, shadowTaps: 14, shadowUpdate: 'always', // 'always' | 'frame' (first sub-frame only) | 'manual' (renderer.shadowsDirty = true)
  ao: true, aoRadius: 0.5, aoPower: 1, aoSlices: 2, aoSteps: 5, aoMaxPixels: 160,
  ssr: true, ssrSteps: 40, ssrDistance: 20, ssrThickness: 0.25, reflectionSamples: 1, reflectionMaxRoughness: 0.6, reflectionClamp: 12,
  planar: null,      // { normal: [0,1,0], height: 0, tolerance: 0.03, scale: 1, steps: 20, fogSteps: 12 }
  lensFill: true, lensMaxPixels: 28, // hides lens-sample ghosting; needs `camera` in render()
  denoise: 1,        // strength of the edge-aware filter; fades out as subCount grows
};
export const FOG_DEFAULTS = { density: 0.02, color: [1, 1, 1], height: 0, falloff: 0.3, g: 0.6, ambient: 1, glow: [0, 0, 0], absorb: 0, maxDistance: 80, maxLight: 200, steps: 24, scale: 0.5, wgsl: null };

const reflectAcross = ([a, b, c], h) => new Float32Array([1 - 2 * a * a, -2 * a * b, -2 * a * c, 0, -2 * a * b, 1 - 2 * b * b, -2 * b * c, 0, -2 * a * c, -2 * b * c, 1 - 2 * c * c, 0, 2 * h * a, 2 * h * b, 2 * h * c, 1]);
const FACES = [[[1, 0, 0], [0, 1, 0]], [[-1, 0, 0], [0, 1, 0]], [[0, 1, 0], [0, 0, 1]], [[0, -1, 0], [0, 0, 1]], [[0, 0, 1], [0, 1, 0]], [[0, 0, -1], [0, 1, 0]]];

export class Material {
  constructor(r, o = {}) {
    this.id = ids++; this.o = o; this.wgsl = o.wgsl || ''; this.decl = o.declarations || ''; this.bindings = o.bindings || {}; this.alphaTest = o.alphaTest || 0; this.blend = !!o.blend; this.cull = o.cull ?? (o.doubleSided ? 'none' : 'back'); this.doubleSided = !!o.doubleSided;
    const f = {}, init = {}; for (const k in MATERIAL_BASE) { f[k] = MATERIAL_BASE[k][0]; init[k] = o[k] ?? MATERIAL_BASE[k][1]; }
    for (const k in o.uniforms || {}) { const u = o.uniforms[k]; f[k] = Array.isArray(u) ? u[0] : u; if (Array.isArray(u)) init[k] = u[1]; }
    this.uniforms = r.gpu.uniforms('Mat', f, init);
  }
  /** Update any base field (albedo, roughness, ...) or your own uniforms. Safe mid-frame. */
  set(v) { this.uniforms.set(v); return this; }
}

export class Mesh {
  /** CPU mesh ({positions, normals?, uvs?, indices?}: typed arrays) or GPU geometry (GPUBuffers + `count`). See README. */
  constructor(r, g) {
    this.id = ids++; const b = (x) => (x == null ? null : x instanceof GPUBuffer ? x : r.gpu.buffer(x instanceof Float32Array || x instanceof Uint32Array ? x : new (Array.isArray(x) ? Float32Array : Uint32Array)(x)));
    this.positions = b(g.positions); this.normals = b(g.normals); this.uvs = b(g.uvs); this.indices = g.indices ? (g.indices instanceof GPUBuffer ? g.indices : r.gpu.buffer(g.indices instanceof Uint32Array ? g.indices : new Uint32Array(g.indices))) : null;
    this.owned = [this.positions, this.normals, this.uvs, this.indices].filter((x, i) => x && ![g.positions, g.normals, g.uvs, g.indices][i]?.usage);
    this.count = g.count ?? (g.indices?.length ?? g.positions?.length / (g.layout === 'vec4' ? 4 : 3)); this.indirect = g.indirect || null; this.indirectOffset = g.indirectOffset || 0;
    this.layout = g.layout || 'vec3'; this.flat = !!g.flat; this.fetch = g.fetch || ''; this.radius = g.radius ?? (g.positions instanceof Float32Array ? boundingRadius(this.layout === 'vec3' ? g : { positions: g.positions.filter((_, i) => i % 4 < 3) }) : null);
    if (!Number.isFinite(this.count) && !this.indirect) throw new Error('raster.mesh: GPU geometry needs `count` or `indirect`');
  }
  destroy() { for (const b of this.owned) b.destroy(); }
}

export class SceneRenderer {
  /** @param {import('../../core/gpu.js').Gpu} gpu @param {{width:number,height:number}&Partial<typeof RENDER_DEFAULTS>} opts */
  constructor(gpu, { width, height, ...opts }) {
    this.gpu = gpu; this.width = width; this.height = height; this.opts = { ...RENDER_DEFAULTS, ...opts }; this.items = []; this.lights = []; this.fog = null; this.background = { color: [0, 0, 0], env: 0, blur: 0 }; this.envIntensity = 1; this.envRotation = 0; this.shadowsDirty = true; this.stats = {};
    this.cam = gpu.uniforms('Cam', CAM_FIELDS); this.objProto = gpu.uniforms('Obj', OBJ_FIELDS); this.lu = gpu.uniforms('Lights', LIGHT_FIELDS); this.lightWGSL = lightingWGSL(this.lu.wgsl);
    this.au = gpu.uniforms('AoU', S.AO_FIELDS); this.ru = gpu.uniforms('ReflU', S.REFL_FIELDS); this.fu = gpu.uniforms('FogU', S.FOG_FIELDS); this.cu = gpu.uniforms('CompU', S.COMP_FIELDS); this.flu = gpu.uniforms('FilU', S.FILTER_FIELDS); this.lnu = gpu.uniforms('LensU', S.LENS_FIELDS);
    this.env = new Environment(gpu, { width: 32, samples: 4 }); this._ownEnv = this.env; this.pipes = new Map(); this.shadowTex = null; this._mirror = null;
    const t = (label, format = HDR, size = [width, height], mips = 1) => gpu.texture({ label: 'raster ' + label, size, format, mips }); this._t = t;
    /** Outputs, valid after render(): depth32float; world normal xyz + roughness; bent normal + AO. */
    this.depth = t('depth', 'depth32float'); this.normal = t('normal'); this.ao = t('ao');
    this.tBase = t('base'); this.tEnv = t('env'); this.tWeight = t('weight'); this.tRefl = t('refl'); this.tTmp = t('tmp'); this.tScene = t('scene', HDR, [width, height], 6);
    this.white = gpu.texture({ size: [1, 1], format: HDR }); const C = this.cam.wgsl, sc = (code, label, blend) => gpu.screen({ label, code, targets: [blend ? { format: HDR, blend } : HDR] });
    this.pAo = sc(S.gtaoWGSL(C, this.au.wgsl), 'gtao'); this.pRefl = sc(S.reflectWGSL(C, this.ru.wgsl), 'reflect'); this.pFilter = sc(S.filterWGSL(C, this.flu.wgsl), 'filter'); this.pLens = sc(S.lensWGSL(C, this.lnu.wgsl), 'lens'); this.pFogApply = sc(S.fogApplyWGSL(C), 'fog-apply', 'premultiplied');
    this.pCopy = sc('@group(0) @binding(0) var src: texture_2d<f32>; @fragment fn fs(in: FsIn) -> @location(0) vec4f { return textureLoad(src, vec2i(in.pos.xy), 0); }', 'copy'); this._defaultInst = gpu.buffer(packInstances([{}]));
    this._cullK = gpu.kernel({ label: 'raster-cull', code: /* wgsl */`struct Instance { position: vec3f, seed: f32, rotation: vec4f, scale: vec3f, id: f32, tint: vec4f, data: vec4f }
struct CullU { vp: mat4x4f, model: mat4x4f, clip: vec4f, radius: f32, count: u32, indexCount: u32 }
@group(0) @binding(0) var<uniform> c: CullU; @group(0) @binding(1) var<storage, read> inst: array<Instance>; @group(0) @binding(2) var<storage, read_write> outIds: array<u32>; @group(0) @binding(3) var<storage, read_write> args: array<atomic<u32>>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) { let i = id.x + id.y * 4194240u; if (i >= c.count) { return; } let I = inst[i]; let sc = max(abs(I.scale.x), max(abs(I.scale.y), abs(I.scale.z))); if (sc <= 0.0) { return; }
  let p = (c.model * vec4f(I.position, 1.0)).xyz; let ms = max(length(c.model[0].xyz), max(length(c.model[1].xyz), length(c.model[2].xyz))); let r = c.radius * sc * ms; let m = transpose(c.vp);
  for (var k = 0; k < 6; k++) { var pl: vec4f; switch (k) { case 0: { pl = m[3] + m[0]; } case 1: { pl = m[3] - m[0]; } case 2: { pl = m[3] + m[1]; } case 3: { pl = m[3] - m[1]; } case 4: { pl = m[2]; } default: { pl = m[3] - m[2]; } } if (dot(pl.xyz, p) + pl.w < -r * length(pl.xyz)) { return; } }
  if (dot(c.clip.xyz, p) - c.clip.w < -r) { return; }
  outIds[atomicAdd(&args[1], 1u)] = i; }` });
    this.cullU = gpu.uniforms('CullU', { vp: 'mat4x4f', model: 'mat4x4f', clip: 'vec4f', radius: 'f32', count: 'u32', indexCount: 'u32' }); this._argsU = gpu.uniforms('ArgU', { v: 'vec4u' });
    this._argsK = gpu.kernel({ label: 'raster-args', code: 'struct ArgU { v: vec4u } @group(0) @binding(0) var<uniform> a: ArgU; @group(0) @binding(1) var<storage, read_write> args: array<u32>; @compute @workgroup_size(1) fn main() { args[0] = a.v.x; args[1] = 0u; args[2] = 0u; args[3] = 0u; args[4] = 0u; }' });
  }
  /* ------------------------------------------------------------------ scene */
  mesh(g) { return new Mesh(this, g); }
  material(o) { return new Material(this, o); }
  /** Swap the environment (an Environment). Pass null for black. */
  setEnvironment(e) { this.env = e || this._ownEnv; return this; }
  /**
   * Add a drawable. `instances`: array of {position, rotation, scale, color, data, seed}, a packed Float32Array, or a GPUBuffer (then give `count`).
   * Returns the live item: change .visible, .model (mat4), .tint, .data, .count, or call .setInstances() at any time.
   */
  add({ mesh, material, instances, count, model, tint = [1, 1, 1, 1], data = [0, 0, 0, 0], castShadow = true, visible = true, reflect = true, cull, bounds }) {
    const g = mesh instanceof Mesh ? mesh : this.mesh(mesh), m = material instanceof Material ? material : this.material(material || {}), it = { id: ids++, mesh: g, material: m, model: model || IDENT, tint, data, castShadow, visible, reflect, views: new Map(), u: this.gpu.uniforms('Obj', OBJ_FIELDS), bounds: bounds ?? g.radius };
    it.setInstances = (x, n) => { let f = x; if (Array.isArray(x)) f = packInstances(x); if (f == null) { it.inst = this._defaultInst; it.count = n ?? 1; } else if (f instanceof GPUBuffer) { it.inst = f; it.count = n ?? Math.floor(f.size / (INSTANCE_FLOATS * 4)); } else { const same = it.ownInst && it.ownInst.size === f.byteLength; if (same) this.gpu.write(it.ownInst, f); else { it.ownInst?.destroy(); it.ownInst = this.gpu.buffer(f); } it.inst = it.ownInst; it.count = n ?? f.length / INSTANCE_FLOATS; } };
    it.setInstances(instances, count); const hooked = /fn\s+transform\s*\(/.test(m.wgsl); it.cull = (cull ?? (it.count >= 64 && !hooked)) && !g.indirect && g.radius != null && !m.blend; this.items.push(it); return it;
  }
  remove(it) { this.items = this.items.filter((x) => x !== it); it.ownInst?.destroy(); it.u.destroy(); for (const v of it.views.values()) { v.ids.destroy(); v.args.destroy(); } }
  /* --------------------------------------------------------------- pipelines */
  _pipe(it, kind) {
    const m = it.material, g = it.mesh, cull = it.cull, key = `${m.id}|${g.layout}${+!!g.normals}${+!!g.uvs}${+g.flat}|${g.fetch}|${+cull}|${kind}`; let p = this.pipes.get(key); if (p) return p;
    const code = surfaceModule({ lighting: this.lightWGSL, cam: this.cam.wgsl, obj: this.objProto.wgsl, mat: m.uniforms.wgsl, geo: { layout: g.layout, normals: g.normals, uvs: g.uvs, flat: g.flat, fetch: g.fetch, cull }, wgsl: m.wgsl, decl: m.decl, alphaTest: m.alphaTest, doubleSided: m.doubleSided, variantClip: kind === 'mirror' });
    const o = { shadow: { fs: m.alphaTest ? 'fsAlpha' : null, targets: [], depth: {}, cull: 'none' }, pre: { fs: 'fsPre', targets: [HDR], depth: {} }, main: { fs: 'fsMain', targets: [HDR, HDR, HDR], depth: { write: false, compare: 'less-equal' } }, mirror: { fs: 'fsOne', targets: [HDR], depth: {} }, blend: { fs: 'fsOne', targets: [{ format: HDR, blend: 'premultiplied' }], depth: { write: false, compare: 'less-equal' } } }[kind];
    p = this.gpu.raster({ code, vs: 'vs', cull: m.cull, label: `raster-${kind}`, ...o }); this.pipes.set(key, p); return p;
  }
  _cull(items, view, vp, clip = [0, 0, 0, 0]) {
    for (const it of items) { if (!it.cull || !it.count) continue; let v = it.views.get(view); if (!v || v.cap < it.count) { v?.ids.destroy(); v?.args.destroy(); v = { cap: it.count, ids: this.gpu.buffer(it.count * 4), args: this.gpu.buffer(20) }; it.views.set(view, v); }
      this._argsU.set({ v: [it.mesh.count, 0, 0, 0] }); this._argsK.run({ a: this._argsU, args: v.args }); this.cullU.set({ vp, model: it.model, clip, radius: it.bounds, count: it.count, indexCount: it.mesh.count });
      const n = Math.ceil(it.count / 64); this._cullK.run({ c: this.cullU, inst: it.inst, outIds: v.ids, args: v.args }, Math.min(n, 65535), Math.ceil(n / 65535)); }
  }
  _draw(pass, it, kind, view) {
    if (!it.count) return; const p = this._pipe(it, kind), g = it.mesh, e = this.env, G = this.gpu, v = it.cull ? it.views.get(view) : null;
    pass.setPipeline(p.pipeline);
    p.bind(pass, { cam: this.cam, obj: it.u, mat: it.material.uniforms, vPos: g.positions, vNrm: g.normals, vUv: g.uvs, instances: it.inst, visibleIds: v?.ids, aoTex: this.ao, lights: this.lu, shadowMap: this.shadowTex, shadowSmp: G.samplers.shadow, envSpecular: e.specular, envIrradiance: e.irradiance, dfgTex: e.dfg, envSmp: G.samplers.env, linSmp: G.samplers.linear, ...it.material.bindings });
    if (g.indices) { pass.setIndexBuffer(g.indices, 'uint32'); if (g.indirect) pass.drawIndexedIndirect(g.indirect, g.indirectOffset); else if (v) pass.drawIndexedIndirect(v.args, 0); else pass.drawIndexed(g.count, it.count); }
    else if (g.indirect) pass.drawIndirect(g.indirect, g.indirectOffset); else if (v) pass.drawIndirect(v.args, 0); else pass.draw(g.count, it.count);
  }
  /* ----------------------------------------------------------------- lights */
  _lights() {
    const L = this.lights.filter((l) => l.visible !== false).slice(0, MAX_LIGHTS), n = MAX_LIGHTS * 4, a = { pos: new Float32Array(n), dir: new Float32Array(n), color: new Float32Array(n), cone: new Float32Array(n), sh: new Float32Array(n) }, vp = new Float32Array(MAX_SHADOW_VIEWS * 16), views = [], res = this.opts.shadowSize;
    L.forEach((l, i) => {
      const kind = { directional: 0, spot: 1, point: 2 }[l.type]; if (kind == null) throw new Error(`light type "${l.type}"?`); const k = i * 4, c = l.color || [1, 1, 1], I = l.intensity ?? 1, pos = l.position || [0, 10, 0], dir = V.norm(l.direction || V.sub(l.target || [0, 0, 0], pos)), up = Math.abs(dir[1]) > 0.98 ? [0, 0, 1] : [0, 1, 0];
      const half = (l.angle ?? 30) * Math.PI / 180, rad = kind ? l.radius ?? 0.1 : Math.tan((l.angularRadius ?? 0.27) * Math.PI / 180), shadow = l.shadow !== false, faces = kind === 2 ? 6 : 1; let base = -1, near = l.near ?? 0.1, far = l.far ?? (l.range || 100), texel = 0;
      if (shadow && views.length + faces <= MAX_SHADOW_VIEWS) {
        base = views.length;
        if (kind === 0) { // orthographic box around shadowCenter, snapped to whole texels
          const e = l.shadowExtent ?? 10, d = l.shadowDepth ?? e * 4, f = dir, r = V.norm(V.cross(f, up)), u = V.cross(r, f); texel = 2 * e / res; let C = l.shadowCenter || [0, 0, 0]; const sn = (x) => Math.round(x / texel) * texel; const cr = sn(V.dot(C, r)), cu = sn(V.dot(C, u)), cf = V.dot(C, f); C = V.add(V.add(V.mul(r, cr), V.mul(u, cu)), V.mul(f, cf));
          near = 0; far = d; const eye = V.mad(C, f, -d / 2); views.push({ vp: M.mul(M.ortho(-e, e, -e, e, 0, d), M.basis(eye, r, u, f)), eye });
        } else if (kind === 1) { const t = Math.min(half * 1.03, 1.45); texel = 2 * Math.tan(t) / res; views.push({ vp: M.mul(M.perspective(2 * t, 1, near, far), M.lookAt(pos, V.add(pos, dir), up)), eye: pos }); }
        else { texel = 2 / res; const P = M.perspective(Math.PI / 2 + 0.01, 1, near, far); for (const [d, u] of FACES) views.push({ vp: M.mul(P, M.lookAt(pos, V.add(pos, d), u)), eye: pos }); }
      }
      a.pos.set([...pos, kind], k); a.dir.set([...dir, rad], k); a.color.set([c[0] * I, c[1] * I, c[2] * I, l.range || 0], k); a.cone.set([Math.cos(half), Math.cos(half * (1 - (l.penumbra ?? 0.3))), base, l.volumetric ?? 1], k); a.sh.set([near, far, texel, l.maxBlur ?? (kind ? Math.max(rad * 6, 0.05) : (l.shadowExtent ?? 10) * 0.08)], k);
    });
    views.forEach((v, i) => vp.set(v.vp, i * 16)); const want = Math.max(1, views.length); if (!this.shadowTex || this.shadowTex.depth < want || this.shadowTex.width !== res) { this.shadowTex?.destroy(); this.shadowTex = this.gpu.texture({ label: 'raster shadows', size: [res, res, want], array: true, format: 'depth32float' }); this.shadowsDirty = true; }
    this.lu.set({ ...a, vp, count: L.length, shadowRes: res, blockerTaps: this.opts.blockerTaps, shadowTaps: this.opts.shadowTaps }); return views;
  }
  /** For your own shaders (particles, volumes): WGSL chunk using @group(2) and the matching bindings. Call after `lights` are set; bindings are valid from the first render(). */
  get lighting() { return { wgsl: this.lightWGSL, bindings: { lights: this.lu, shadowMap: this.shadowTex, shadowSmp: this.gpu.samplers.shadow } }; }

  /* ----------------------------------------------------------------- render */
  _camera(v, vp, eye, res, extra = {}) { this.cam.set({ viewProj: vp, invViewProj: M.invert(vp), eye, mainEye: v.eye, time: this._time, seed: (v.seed || 0) + (extra.salt || 0), clip: [0, 0, 0, -1], resolution: res, near: v.near, far: v.far, right: v.right, up: v.up, subCount: v.subCount, aoOn: 0, envRot: [Math.cos(this.envRotation), Math.sin(this.envRotation)], envGain: this.envIntensity, envMips: this.env.mips, ...extra }); }
  _fog(depth, out, clipOn, steps) {
    const f = { ...FOG_DEFAULTS, ...this.fog }, key = f.wgsl || ''; if (this._fogKey !== key || !this.pFog) { this._fogKey = key; const mk = (blend) => this.gpu.screen({ label: 'fog', targets: [blend ? { format: HDR, blend } : HDR], code: S.fogWGSL(this.cam.wgsl, this.fu.wgsl, this.lightWGSL, f.wgsl) }); this.pFog = mk(); this.pFogB = mk('premultiplied'); }
    this.fu.set({ color: f.color, density: f.density, glow: f.glow, height: f.height, falloff: f.falloff, g: f.g, maxDist: f.maxDistance, ambient: f.ambient, absorb: f.absorb, maxLight: f.maxLight, clipOn: clipOn ? 1 : 0, steps });
    (clipOn ? this.pFogB : this.pFog).full({ cam: this.cam, fog: this.fu, depthTex: depth, envIrradiance: this.env.irradiance, linSmp: this.gpu.samplers.linear, ...this.lighting.bindings, ...(f.bindings || {}) }, out, clipOn ? { load: true } : {});
  }
  /**
   * Render the scene as linear HDR into `target` (rgba16float, renderer size).
   * @param {{view: import('../../core/gpu.js').Uniforms, target: import('../../core/gpu.js').Tex, time?: number, sub?: number, camera?: {aperture:number}, afterOpaque?: Function}} o
   *   camera: the object the host passes to render(); its aperture drives the lens gap filler.
   *   afterOpaque({target, depth, normal, renderer}) runs after opaque shading and reflections, before fog and blended items.
   */
  render({ view, target, time, sub = 0, camera, afterOpaque }) {
    const g = this.gpu, o = this.opts, v = view.values, W = this.width, H = this.height, vp = v.viewProj, subs = v.subCount || 1, e = this.env, lin = g.samplers.linear; this._time = time ?? v.time ?? 0;
    const items = this.items.filter((i) => i.visible && i.count > 0), opaque = items.filter((i) => !i.material.blend), blended = items.filter((i) => i.material.blend); for (const it of items) it.u.set({ model: it.model, tint: it.tint, data: it.data });
    // shadows
    const views = this._lights(), upd = o.shadowUpdate === 'always' || (o.shadowUpdate === 'frame' && sub === 0) || this.shadowsDirty;
    if (upd && views.length) { const cast = opaque.filter((i) => i.castShadow); views.forEach((s, k) => { this._cull(cast, 's' + k, s.vp); this._camera(v, s.vp, s.eye, [o.shadowSize, o.shadowSize]); const p = g.pass([], { depth: this.shadowTex.view({ layer: k }) }); for (const it of cast) this._draw(p, it, 'shadow', 's' + k); p.end(); }); this.shadowsDirty = false; }
    // mirrored view for the planar reflector
    const pl = o.planar && { normal: [0, 1, 0], height: 0, tolerance: 0.03, scale: 1, steps: 20, fogSteps: 12, ...o.planar }; let mirVP = IDENT;
    if (pl) {
      const n = V.norm(pl.normal), w = Math.max(8, Math.round(W * pl.scale)), h = Math.max(8, Math.round(H * pl.scale)); if (this._mirror?.color.width !== w) { this._mirror?.color.destroy(); this._mirror?.depth.destroy(); this._mirror = { color: this._t('mirror', HDR, [w, h], 6), depth: this._t('mirrorDepth', 'depth32float', [w, h]) }; }
      mirVP = M.mul(vp, reflectAcross(n, pl.height)); for (const k of [0, 4, 8, 12]) mirVP[k] = -mirVP[k]; // x flip keeps winding, so culling is unchanged
      const eye = V.mad(v.eye, n, -2 * (V.dot(v.eye, n) - pl.height)), clip = [...n, pl.height], set = opaque.filter((i) => i.reflect); this._cull(set, 'mirror', mirVP, clip); this._camera(v, mirVP, eye, [w, h], { clip, salt: 7331 });
      const p = g.pass(this._mirror.color, { depth: this._mirror.depth, clear: [0, 0, 0, 0] }); for (const it of set) this._draw(p, it, 'mirror', 'mirror'); p.end(); if (this.fog) this._fog(this._mirror.depth, this._mirror.color.view({ mip: 0 }), true, pl.fogSteps); g.mips(this._mirror.color);
    }
    // prepass, AO
    this._cull(opaque, 'main', vp); const camOn = (x) => this._camera(v, vp, v.eye, [W, H], x); camOn({}); let p = g.pass(this.normal, { depth: this.depth, clear: [0, 0, 0, 1] }); for (const it of opaque) this._draw(p, it, 'pre', 'main'); p.end();
    const den = o.denoise / Math.sqrt(subs), filter = (src, step, byRough) => { if (step < 0.3) return; this.flu.set({ stepPx: step, byRough }); this.pFilter.full({ cam: this.cam, F: this.flu, depthTex: this.depth, normalTex: this.normal, src }, this.tTmp); this.pCopy.full({ src: this.tTmp }, src); };
    if (o.ao) { this.au.set({ radius: o.aoRadius, maxPx: o.aoMaxPixels * H / 1080, pxPerRad: H / 2 / v.tanHalfFov, power: o.aoPower, slices: o.aoSlices, steps: o.aoSteps }); this.pAo.full({ cam: this.cam, A: this.au, depthTex: this.depth, normalTex: this.normal }, this.ao); filter(this.ao, 2 * den, 0); }
    // shading
    camOn({ aoOn: o.ao ? 1 : 0, salt: 11 }); p = g.pass([this.tBase, this.tEnv, this.tWeight], { depth: this.depth, depthLoad: true }); for (const it of opaque) this._draw(p, it, 'main', 'main'); p.end();
    // composition
    const bg = this.background || {}, bk = bg.wgsl || ''; if (this._bgKey !== bk || !this.pComp) { this._bgKey = bk; this.pComp = g.screen({ label: 'compose', targets: [HDR], code: S.composeWGSL(this.cam.wgsl, this.cu.wgsl, bk) }); }
    const compose = (out, useRefl, showBg) => { this.cu.set({ bgColor: bg.color || [0, 0, 0], bgBlur: bg.blur || 0, bgEnv: +(bg.env || 0), showBg, useRefl }); this.pComp.full({ cam: this.cam, C: this.cu, depthTex: this.depth, baseTex: this.tBase, envTex: this.tEnv, weightTex: this.tWeight, reflTex: this.tRefl, envSpecular: e.specular, envSmp: g.samplers.env, ...(bg.bindings || {}) }, out); };
    const refl = o.ssr || pl; if (refl) {
      if (o.ssr) { compose(this.tScene.view({ mip: 0 }), 0, 0); g.mips(this.tScene); }
      this.ru.set({ viewProj: vp, mirVP, plane: pl ? [...V.norm(pl.normal), pl.height] : [0, 1, 0, 0], planar: pl ? 1 : 0, tolerance: pl?.tolerance ?? 0, ssr: o.ssr ? 1 : 0, maxRough: o.reflectionMaxRoughness, maxDist: o.ssrDistance, thickness: o.ssrThickness, clampLum: o.reflectionClamp, lodScale: 0.9 / Math.sqrt(o.reflectionSamples * Math.min(subs, 16)) / v.tanHalfFov, samples: o.reflectionSamples, ssrSteps: o.ssrSteps, planarSteps: pl?.steps ?? 16 });
      this.pRefl.full({ cam: this.cam, R: this.ru, depthTex: this.depth, normalTex: this.normal, weightTex: this.tWeight, colorTex: this.tScene, mirDepth: pl ? this._mirror.depth : this.depth, mirColor: pl ? this._mirror.color : this.white, envSpecular: e.specular, envSmp: g.samplers.env, linSmp: lin }, this.tRefl); filter(this.tRefl, 2.5 * den, 1);
    }
    compose(target, refl ? 1 : 0, 1); afterOpaque?.({ target, depth: this.depth, normal: this.normal, renderer: this });
    if (this.fog) { const f = { ...FOG_DEFAULTS, ...this.fog }, w = Math.ceil(W * f.scale), h = Math.ceil(H * f.scale); if (this._fogTex?.width !== w) { this._fogTex?.destroy(); this._fogTex = this._t('fog', HDR, [w, h]); } this._fog(this.depth, this._fogTex, false, f.steps); this.pFogApply.full({ cam: this.cam, depthTex: this.depth, fogTex: this._fogTex }, target, { load: true }); }
    if (blended.length) { p = g.pass(target, { load: true, depth: this.depth, depthLoad: true }); for (const it of blended) this._draw(p, it, 'blend', 'main'); p.end(); }
    if (o.lensFill && camera?.aperture > 0) { const maxPx = o.lensMaxPixels * H / 1080, scale = camera.aperture * H / 2 / v.tanHalfFov / Math.sqrt(subs) * (subs > 1 ? 1.75 : 1); this.lnu.set({ scale, focus: v.focus, maxPx, nearPx: maxPx }); this.pCopy.full({ src: target }, this.tScene.view({ mip: 0 })); g.mips(this.tScene); this.pLens.full({ cam: this.cam, L: this.lnu, depthTex: this.depth, src: this.tScene, linSmp: lin }, target); }
  }
  destroy() {
    for (const it of [...this.items]) { this.remove(it); it.mesh.destroy(); it.material.uniforms.destroy(); }
    for (const t of [this.depth, this.normal, this.ao, this.tBase, this.tEnv, this.tWeight, this.tRefl, this.tTmp, this.tScene, this.white, this.shadowTex, this._fogTex, this._mirror?.color, this._mirror?.depth, this._ownEnv, this._defaultInst, this.cam, this.objProto, this.lu, this.au, this.ru, this.fu, this.cu, this.flu, this.lnu, this.cullU, this._argsU]) t?.destroy(); this.pipes.clear();
  }
}
