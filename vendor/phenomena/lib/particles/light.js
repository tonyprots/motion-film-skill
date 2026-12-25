/**
 * lib/particles/light.js — LightRig: every light owns a deep opacity map (Yuksel & Keyser 2008) that all renderers of this module
 * cast into and receive from. Threads, grains and smoke therefore shadow each other with fractional, sub-texel-correct opacity.
 *
 * Soft shadows and dome lighting are integrated over the host's sub-frames: each update() jitters area lights and moves dome lights
 * to the next stratified direction, so 16 sub-frames give 16-sample penumbrae and real sky occlusion without any screen-space trick.
 */
import { V } from '../../core/math.js';

const POWER = 1.7, MAX = 6;
export class LightRig {
  /** @param {object} o { size: 2048 shadow map resolution, layers: 8 | 16 opacity layers, lights: number of light slots } */
  constructor(gpu, { size = 2048, layers = 8, lights = 2 } = {}) {
    if (lights > MAX) throw new Error('LightRig: at most ' + MAX + ' lights'); this.gpu = gpu; this.size = size; this.layers = layers; this.nTex = layers / 4; this.count = lights;
    this.depth = gpu.texture({ label: 'rig-depth', size: [size, size, lights], array: true, format: 'depth32float' });
    this.tau = gpu.texture({ label: 'rig-tau', size: [size, size, lights * this.nTex], array: true, format: 'rgba16float' });
    this.U = gpu.uniforms('RigU', { center: 'vec3f', radius: 'f32', span: 'f32', contact: 'f32', size: 'f32', count: 'u32', soft: 'f32', right: `vec4f[${MAX}]`, up: `vec4f[${MAX}]`, dir: `vec4f[${MAX}]`, pos: `vec4f[${MAX}]`, color: `vec4f[${MAX}]` });
    this.LI = Array.from({ length: lights }, (_, l) => gpu.uniforms('RigI', { l: 'u32' }, { l })); this.lights = [];
  }
  /**
   * @param {object} o
   * @param {number[]} o.center @param {number} o.radius  bounding sphere of everything that casts shadows
   * @param {object[]} o.lights  up to `lights` of:
   *   { dir, color, angle }              directional: dir points TOWARD the light, color = irradiance on a facing surface, angle = angular radius (rad)
   *   { position, color, size, refDistance } spot/bulb outside the bounding sphere: color is the irradiance at refDistance (default: at `center`), size = source radius (m)
   *   { dome: (d) => [r,g,b], up? }      environment: radiance seen in direction d; full sphere, one stratified direction per sub-frame
   * @param {number} [o.span]     depth range behind the first hit that the layers resolve (default 2*radius)
   * @param {number} [o.contact]  thickness of the first layer: smaller = harder contact shadows (default span/200)
   * @param {number} [o.soft=1.2] receiver filter radius in texels
   */
  set({ center = [0, 0, 0], radius = 1, lights, span = 2 * radius, contact = span / 200, soft = 1.2 }) { this.center = center; this.radius = radius; this.lights = lights.slice(0, this.count); this.span = span; this.contact = contact; this.U.set({ center, radius, span, contact, soft, size: this.size, count: this.lights.length }); return this; }
  _aim(sub, N) {
    const R = this.radius, domes = this.lights.filter((l) => l.dome).length; let k = 0; const A = { right: [], up: [], dir: [], pos: [], color: [] };
    this.lights.forEach((L, i) => {
      let d, c = L.color, p = null, persp = 0, tan = 1; const a = 2.39996323 * sub + i * 1.3, r = N > 1 ? Math.sqrt((sub + 0.5) / N) : 0;
      if (L.dome) { const n = N * domes, j = ((sub * domes + k++) * 7 + 3) % n, m = n % 7 ? j : (sub * domes + k - 1); let y = 1 - (2 * m + 1) / n; if (n <= 2) y = [0.8, 0.35][m]; const s = Math.sqrt(1 - y * y), ph = m * 2.39996323 + 0.7; d = [s * Math.cos(ph), y, s * Math.sin(ph)]; c = L.dome(d).map((x) => x * 4 * Math.PI); }
      else { d = L.position ? V.norm(V.sub(L.position, this.center)) : V.norm(L.dir); }
      const ref = Math.abs(d[1]) > 0.95 ? [1, 0, 0] : [0, 1, 0]; let x = V.norm(V.cross(ref, d)), y = V.cross(d, x);
      const off = (s) => V.add(V.mul(x, Math.cos(a) * r * s), V.mul(y, Math.sin(a) * r * s));
      if (L.position) { p = V.add(L.position, off(L.size || 0)); const v = V.sub(p, this.center), D = V.len(v); d = V.mul(v, 1 / D); if (D <= R * 1.02) throw new Error('LightRig: positional lights must be outside the caster sphere'); persp = 1; tan = R / Math.sqrt(D * D - R * R); const ref2 = L.refDistance || V.dist(L.position, this.center); c = c.map((q) => q * ref2 * ref2); }
      else if (L.angle) d = V.norm(V.add(d, off(Math.tan(L.angle))));
      x = V.norm(V.cross(ref, d)); y = V.cross(d, x); A.right.push([...x, persp]); A.up.push([...y, tan]); A.dir.push([...d, 0]); A.pos.push([...(p || this.center), p ? V.dist(p, this.center) : 0]); A.color.push([...c, L.dome ? 1 : 0]);
    }); this.aimed = A; this.U.set(A);
  }
  /** Aim the lights for this sub-frame and render all maps. casters: any renderers of this module (objects with castDepth/castTau). */
  update({ view, casters, sub, subCount }) {
    this._aim(sub ?? view?.values.sub ?? 0, subCount ?? view?.values.subCount ?? 1); const g = this.gpu;
    for (const c of casters) c.castPrepare?.(this, view);
    for (let l = 0; l < this.lights.length; l++) {
      const dv = this.depth.view({ layer: l }), tv = Array.from({ length: this.nTex }, (_, k) => this.tau.view({ layer: l * this.nTex + k })), B = { rigU: this.U, rigI: this.LI[l] };
      let p = g.pass([], { depth: dv }); for (const c of casters) c.castDepth(p, this, B); p.end();
      p = g.pass(tv); for (const c of casters) c.castTau(p, this, { ...B, rigZ0: dv }); p.end();
    }
  }
  static base = (U) => /* wgsl */`${U.wgsl}
// uv, normalised depth along the light (0..1 over the caster sphere), world size of a texel there
fn rigProject(l: u32, p: vec3f) -> vec4f { let d = rigU.dir[l].xyz; if (rigU.right[l].w > 0.5) { let v = p - rigU.pos[l].xyz; let z = max(-dot(v, d), 1e-4); let h = z * rigU.up[l].w; return vec4f(0.5 + 0.5 * dot(v, rigU.right[l].xyz) / h, 0.5 - 0.5 * dot(v, rigU.up[l].xyz) / h, (z - rigU.pos[l].w + rigU.radius) / (2.0 * rigU.radius), 2.0 * h / rigU.size); }
  let v = p - rigU.center; return vec4f(0.5 + 0.5 * vec2f(dot(v, rigU.right[l].xyz), -dot(v, rigU.up[l].xyz)) / rigU.radius, 0.5 - 0.5 * dot(v, d) / rigU.radius, 2.0 * rigU.radius / rigU.size); }
fn rigDirTo(l: u32, p: vec3f) -> vec3f { if (rigU.right[l].w > 0.5) { return normalize(rigU.pos[l].xyz - p); } return rigU.dir[l].xyz; }
`;
  /** WGSL for receivers: 3 bindings starting at `binding`. */
  wgsl(group = 0, binding = 0) {
    return /* wgsl */`${LightRig.base(this.U)}
@group(${group}) @binding(${binding}) var<uniform> rigU: RigU; @group(${group}) @binding(${binding + 1}) var rigDepth: texture_depth_2d_array; @group(${group}) @binding(${binding + 2}) var rigTauTex: texture_2d_array<f32>;
fn rigLayer(l: u32, q: vec2i, k: u32) -> f32 { return textureLoad(rigTauTex, q, i32(l * ${this.nTex}u + k / 4u), 0)[k % 4u]; }
fn rigTauAt(l: u32, q: vec2i, t: f32) -> f32 { if (any(q < vec2i(0)) || any(q >= vec2i(i32(rigU.size)))) { return 0.0; } let s = (t - textureLoad(rigDepth, q, i32(l), 0)) * 2.0 * rigU.radius; if (s <= 0.0) { return 0.0; }
  if (s < rigU.contact) { return rigLayer(l, q, 0u) * s / rigU.contact; } let x = pow(min((s - rigU.contact) / (rigU.span - rigU.contact), 1.0), ${(1 / POWER).toFixed(6)}) * ${this.layers - 1}.0; let k = min(u32(x), ${this.layers - 2}u); return mix(rigLayer(l, q, k), rigLayer(l, q, k + 1u), min(x - f32(k), 1.0)); }
// Optical depth between p and light l. bias: metres toward the light. rnd: per-pixel random in [0,1) rotating the 4-tap filter.
fn rigTau(l: u32, p: vec3f, bias: f32, rnd: f32) -> f32 { let r = rigProject(l, p); let t = r.z - (bias + 0.7 * r.w) / (2.0 * rigU.radius); var T = 0.0; for (var i = 0u; i < 4u; i++) { let a = 6.2831853 * rnd + f32(i) * 2.3999632; let o = vec2f(cos(a), sin(a)) * sqrt((f32(i) + 0.5) * 0.25) * rigU.soft; T += exp(-rigTauAt(l, vec2i(floor(r.xy * rigU.size + o)), t)); } return -log(max(T * 0.25, 1e-8)); }
fn rigTransmittance(l: u32, p: vec3f, bias: f32, rnd: f32) -> f32 { return exp(-rigTau(l, p, bias, rnd)); }
// Unshadowed irradiance arriving at p on a surface facing the light.
fn rigColor(l: u32, p: vec3f) -> vec3f { var c = rigU.color[l].rgb; if (rigU.right[l].w > 0.5) { let v = rigU.pos[l].xyz - p; c /= dot(v, v); } return c; }
`;
  }
  /** Bindings for wgsl(). */
  get binds() { return { rigU: this.U, rigDepth: this.depth, rigTauTex: this.tau }; }
  /** WGSL for casters: rigVertex(world) -> clip position (z = linear light depth), rigStack(fragPos, tau) / rigStackSoft(fragPos, tau, halfDepthMetres) -> MRT output. Group 0, bindings 0..2. */
  casterWgsl() {
    const n = this.nTex, bound = (k) => (k === this.layers - 1 ? '1e6' : `rigU.contact + (rigU.span - rigU.contact) * ${((k / (this.layers - 1)) ** POWER).toFixed(6)}`); return /* wgsl */`${LightRig.base(this.U)}${this.LI[0].wgsl}
@group(0) @binding(0) var<uniform> rigU: RigU; @group(0) @binding(1) var<uniform> rigI: RigI; @group(0) @binding(2) var rigZ0: texture_depth_2d;
fn rigVertex(p: vec3f) -> vec4f { let q = rigProject(rigI.l, p); return vec4f(q.x * 2.0 - 1.0, 1.0 - q.y * 2.0, q.z, 1.0); }
struct RigOut { ${Array.from({ length: n }, (_, i) => `@location(${i}) t${i}: vec4f`).join(', ')} }
fn rigStackSoft(frag: vec4f, tau: f32, halfDepth: f32) -> RigOut { let s = (frag.z - textureLoad(rigZ0, vec2i(frag.xy), 0)) * 2.0 * rigU.radius; let h = max(halfDepth, 1e-6); var o: RigOut; ${Array.from({ length: n }, (_, i) => `o.t${i} = tau * clamp((vec4f(${[0, 1, 2, 3].map((j) => bound(i * 4 + j)).join(', ')}) - s + h) / (2.0 * h), vec4f(0.0), vec4f(1.0));`).join(' ')} return o; }
fn rigStack(frag: vec4f, tau: f32) -> RigOut { return rigStackSoft(frag, tau, 0.0); }
`;
  }
  /** Per-renderer cache of the two caster pipelines. src: { code, topology } where code defines vs/fsDepth?/fsTau. */
  casterPipelines(src, label) {
    const code = this.casterWgsl() + src.code, o = { code, topology: src.topology, cull: 'none' };
    return { depth: this.gpu.raster({ ...o, fs: src.depthFs || null, targets: [], depth: true, label: label + '-cast-z' }), tau: this.gpu.raster({ ...o, fs: 'fsTau', targets: Array(this.nTex).fill({ format: 'rgba16float', blend: 'add' }), label: label + '-cast-tau' }) };
  }
  destroy() { this.depth.destroy(); this.tau.destroy(); this.U.destroy(); this.LI.forEach((u) => u.destroy()); }
}
