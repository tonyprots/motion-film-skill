/** lib/fluid3d/renderer.js — lit, emissive participating media from 3D textures. API and algorithm: README.md. */
import * as W from './renderer.wgsl.js';
import { V, rng } from '../../core/math.js';

export const VOLUME_DEFAULTS = {
  extinction: 20, albedo: [0.9, 0.9, 0.9], g1: 0.65, g2: -0.2, lobe: 0.35, octaves: 3, msA: 0.45, msB: 0.4, msC: 0.5, indirect: 1, shadowScale: 1, shadowTint: [1, 1, 1], shadowDetail: 0,
  skyTop: [0.1, 0.12, 0.16], skyHorizon: [0.08, 0.09, 0.1], skyBottom: [0.03, 0.03, 0.03],
  fire: 0, fireRef: 1800, fireOpacity: 1, fireSoot: 0.5, fireChroma: 1.2, fireStart: 500, fireFull: 1100, ambientK: 293,
  cubic: true, sharpen: 1, stepScale: 0.75, maxSteps: 900, edgeFade: 6,
  detailErode: 0, detailWarp: 0, detailScale: 0.3, detailContrast: 0.3, bounces: 2,
};

export class VolumeRenderer {
  constructor(gpu, { size, params = {}, hooks = {}, lightScale = 0.5, cones = 32, label = 'vol' }) {
    this.gpu = gpu; this.size = size; this.params = { ...VOLUME_DEFAULTS, ...params }; this.hooks = hooks; this.label = label; this.lights = [];
    this.vol = gpu.uniforms('Vol', W.VOL_FIELDS); this.user = gpu.uniforms('VolUser', { ...(hooks.uniforms || {}), _pad: 'f32' });
    const T = (n, s, mips = 1, format = 'rgba16float') => gpu.texture({ label: `${label}.${n}`, size: s, format, dim: '3d', mips }), lo = size.map((s) => Math.max(4, Math.round(s * lightScale))), qu = lo.map((s) => Math.max(4, Math.ceil(s / 2))), mips = Math.max(1, Math.floor(Math.log2(Math.min(...lo))));
    this.tex = T('field', size); this.med = T('medium', lo, mips); this.emi = T('emission', lo); this.src = T('source', lo, mips); this.shadow = T('shadow', lo); this.flu = [T('fluence0', qu), T('fluence1', qu)]; this.occ = T('occupancy', size.map((s) => Math.ceil(s / 8))); this.none = T('none', [1, 1, 1]);
    this.o = { ...hooks, volStruct: this.vol.wgsl, userStruct: this.user.wgsl }; const K = (name, code, constants) => gpu.kernel({ label: `${label}.${name}`, code, constants });
    this.k = { pack: K('pack', W.PACK(this.o)), occ: K('occupancy', W.OCCUPANCY), med: K('medium', W.MEDIUM(this.o)), shadow: K('shadow', W.SHADOW(this.o)), inject: K('inject', W.INJECT(this.o)), gather: K('gather', W.GATHER(this.o), { CONES: cones }) };
    this.noise = T('noise', [96, 96, 96]); K('noise', W.DETAIL_NOISE).over({ dst: this.noise }, 96, 96, 96); this.prog = {}; this.detail = null; this.hasOwn = false;
  }
  /** lights: up to 4 of { dir:[toward light] , color:[r,g,b] irradiance } or { pos, color: intensity, radius }. */
  setLights(lights) { this.lights = lights.slice(0, 4); return this; }
  setUniforms(volume, advance = 0) {
    const p = this.params, L = this.lights, h = (volume.max[0] - volume.min[0]) / this.size[0], f = p.edgeFade, open = volume.open || {}, fade = (k) => (open[k] === false ? 0 : f), d = volume.detail;
    const off = (k) => { if (!d) return [0, 0, 0]; const r = rng(977 * (d.cycle[k] + 1) + k * 31); return [r(), r(), r()]; };
    this.vol.set({ ...p, boxMin: volume.min, boxMax: volume.max, voxel: h, size: this.size, cubic: p.cubic ? 1 : 0, sharpen: p.cubic ? p.sharpen : 0, nLights: L.length, advance: volume.velocity ? advance : 0, fadeLo: [fade('-x'), fade('-y'), fade('-z')], fadeHi: [fade('+x'), fade('+y'), fade('+z')],
      detailW: d ? d.weights : [1, 0], detailOff0: off(0), detailOff1: off(1),
      lightPos: Array.from({ length: 4 }, (_, i) => (L[i] ? (L[i].pos ? [...L[i].pos, 1] : [...V.norm(L[i].dir), 0]) : [0, 1, 0, 0])), lightColor: Array.from({ length: 4 }, (_, i) => (L[i] ? [...L[i].color, L[i].radius ?? 0.1] : [0, 0, 0, 1])) });
  }
  /** Prepare a frame: resample the field and, unless relight is false, rebuild shadow and multiple-scattering volumes. */
  update(volume, { advance = 0, relight = true } = {}) {
    const { k, gpu, vol, user } = this, smp = gpu.samplers.linear, extra = this.hooks.binds || {}; this.volume = volume; this.setUniforms(volume, advance); this.detail = volume.detail;
    k.pack.over({ vol, smp, field: volume.field, vel: volume.velocity || this.none, dst: this.tex }, this.size); k.occ.over({ src: this.tex, dst: this.occ }, this.occ.size);
    if (this.detail && advance > 0 && volume.velocity) { const d = volume.detail; this.disp ||= [0, 1].map((i) => gpu.texture({ label: `${this.label}.disp${i}`, size: d.a.size, format: 'rgba16float', dim: '3d' })); k.disp ||= gpu.kernel({ label: `${this.label}.displace`, code: W.DISPLACE(this.o) }); k.disp.over({ vol, smp, vel: volume.velocity, a: d.a, b: d.b, oa: this.disp[0], ob: this.disp[1] }, d.a.size); this.detail = { ...d, a: this.disp[0], b: this.disp[1] }; }
    if (!relight && this.hasOwn) return this;
    k.med.over({ vol, volUser: user, smp, volTex: this.tex, outS: this.med.view({ mip: 0 }), outE: this.emi, ...extra }, this.med.size); gpu.mips(this.med); k.shadow.over({ vol, smp, med: this.med, dst: this.shadow }, this.shadow.size);
    let prev = this.none; const n = Math.max(1, this.params.bounces); // pass b adds scattering order b+1 for direct light, b for emission and sky
    for (let b = 0; b < n; b++) { k.inject.over({ vol, smp, med: this.med.view({ mip: 0 }), emi: this.emi, shadow: this.shadow, prev, dst: this.src.view({ mip: 0 }) }, this.src.size); gpu.mips(this.src); const out = this.flu[b & 1]; k.gather.over({ vol, volUser: user, smp, src: this.src, dst: out, ...extra }, out.size); prev = out; }
    this.fluence = prev; this.hasOwn = true; return this;
  }
  /** WGSL library for your own shaders: volumeMarch, volumeShadow, volumeAmbient, volSampleField. Bind with { ...renderer.binds }. */
  wgsl({ group = 1, binding = 0 } = {}) { return W.STRUCTS(this.o) + W.MARCH(this.o, group, binding) + (this.hooks.resources || ''); }
  get binds() { const s = this.gpu.samplers, d = this.detail; return { vol: this.vol, volUser: this.user, volSmp: s.linear, volRep: s.repeat, volTex: this.tex, volShadow: this.shadow, volFluence: this.fluence || this.flu[0], volOcc: this.occ, volNoise: this.noise, volDA: d ? d.a : this.none, volDB: d ? d.b : this.none, ...(this.hooks.binds || {}) }; }
  program(mode, blend) {
    return (this.prog[mode + blend] ||= this.gpu.screen({ label: `${this.label}.draw.${mode}`, targets: [blend ? { format: 'rgba16float', blend: 'premultiplied' } : 'rgba16float'], code: /* wgsl */`
      #include <view>
      @group(0) @binding(0) var<uniform> view: View; ${mode === 'depth' ? '@group(0) @binding(1) var depthTex: texture_depth_2d;' : mode === 'distance' ? '@group(0) @binding(1) var distTex: texture_2d<f32>;' : ''}
      ${this.wgsl()}
      @fragment fn fs(in: FsIn) -> @location(0) vec4f { var s = seedPixel(vec2u(in.pos.xy), view.seed); let ray = cameraRay(view, in.uv, rand2(&s)); var tMax = 1e9;
        ${mode === 'depth' ? 'let q = vec2i(in.uv * vec2f(textureDimensions(depthTex))); let z = textureLoad(depthTex, q, 0); if (z < 1.0) { tMax = linearDepth(view, z) / max(dot(ray.d, view.fwd), 1e-3); }' : mode === 'distance' ? 'let q = vec2i(in.uv * vec2f(textureDimensions(distTex))); tMax = textureLoad(distTex, q, 0).a; if (tMax <= 0.0) { tMax = 1e9; }' : ''}
        let h = volumeMarch(ray.o, ray.d, 0.0, tMax, rand(&s)); return vec4f(h.radiance, 1.0 - h.transmittance); }` }));
  }
  /** Composite over `target` (or replace it with { clear:true }): rgb = premultiplied radiance, a = 1 - transmittance. Occlusion: depth (depth32float) or distance (a = ray distance in metres). */
  draw({ view, target, depth, distance, clear = false }) {
    const mode = depth ? 'depth' : distance ? 'distance' : 'none'; this.program(mode, !clear).full({ view, ...(depth ? { depthTex: depth } : distance ? { distTex: distance } : {}), ...this.binds }, target, clear ? { clear: [0, 0, 0, 0] } : { load: true }); return this;
  }
  destroy() { for (const t of [this.tex, this.med, this.emi, this.src, this.shadow, ...this.flu, this.occ, this.none, this.noise, ...(this.disp || [])]) t.destroy(); this.vol.destroy(); this.user.destroy(); }
  dispose() { this.destroy(); }
}
