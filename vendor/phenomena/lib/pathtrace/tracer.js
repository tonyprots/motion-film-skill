/** lib/pathtrace/tracer.js — PathTracer: compiles the kernel for the features in use, schedules bounded submissions, resolves or denoises. */
import { trace } from './wgsl/trace.js'; import { sampler } from './wgsl/sampler.js'; import { bsdf, lutKernel } from './wgsl/bsdf.js'; import { integrator, lights, PT_UNIFORMS } from './wgsl/integrator.js';
import { EnvTables, Environment } from './environment.js'; import { Denoiser } from './denoise.js';

export const TRACER_DEFAULTS = {
  spp: 4,                // samples per pixel per render() call
  bounces: 5,            // non-specular scattering events
  specBounces: 16,       // extra delta events (glass interfaces)
  sssSteps: 128,         // random-walk length limit
  clamp: 12,             // max radiance of one indirect contribution (firefly clamp); Infinity = unbiased
  regularize: 0,         // minimum roughness after the first diffuse bounce (path-space regularisation; 0 = off)
  background: 'env',     // 'env' or [r,g,b] seen directly by the camera
  envIntensity: 1, envRotation: 0, // rotation about +Y, radians
  denoise: false,        // true or { iterations, strength, normalPower, despike }
  accumulate: false,     // keep adding samples across render() calls until reset() or a scene change
  maxMs: 90,             // target GPU time of one submission
  filterWidth: 0.42,     // pixel filter sigma in pixels
  blades: 0,             // 0 = round aperture, 5..9 = polygonal bokeh
  batch: 8,              // samples per pixel per dispatch; higher = better SIMD occupancy, longer submissions
  rrStart: 1, epsilon: 1 / 65536, cameraMedium: null, time: 0,
};
export class PathTracer {
  /** opts: TRACER_DEFAULTS plus { scene, width, height, env: Tex|Environment|null, hook: wgsl, hookBindings: { name: resource } } */
  constructor(gpu, opts) {
    this.gpu = gpu; this.o = { ...TRACER_DEFAULTS, ...opts }; this.scene = opts.scene; this.width = opts.width; this.height = opts.height; this.env = opts.env || null;
    this.U = gpu.uniforms('PtU', PT_UNIFORMS); this.accum = gpu.buffer(this.width * this.height * 64); this.tables = new EnvTables(gpu); this.black = gpu.texture({ size: [1, 1], format: 'rgba16float' });
    this.lut = gpu.texture({ label: 'pt-lut', size: [32, 16, 32], format: 'rgba16float', dim: '3d', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING }); gpu.kernel({ label: 'pt-lut', code: lutKernel(bsdf({})) }).over({ ptOut: this.lut }, 32, 16, 32);
    this.ru = gpu.uniforms('RsU', { w: 'u32', mode: 'u32', gain: 'f32' }); this.resolveP = gpu.screen({ label: 'pt-resolve', code: this.ru.wgsl + /* wgsl */`
@group(0) @binding(0) var<uniform> r: RsU; @group(0) @binding(1) var<storage, read> acc: array<vec4f>;
@fragment fn fs(in: FsIn) -> @location(0) vec4f { let i = (u32(in.pos.y) * r.w + u32(in.pos.x)) * 4u; let k = 1.0 / max(acc[i].w, 1.0); if (r.mode == 0u) { return vec4f(max(acc[i].rgb * k, vec3f(0.0)) * r.gain, acc[i + 1u].w * k); } if (r.mode == 1u) { return vec4f(acc[i + 1u] * k); } if (r.mode == 2u) { return vec4f(acc[i + 2u].xyz * k, 1.0); } if (r.mode == 3u) { return vec4f(vec3f(acc[i + 2u].w * k), 1.0); } let h = u32(acc[i + 3u].y) * 2654435769u; return vec4f(vec3f(f32(h >> 24u), f32((h >> 16u) & 255u), f32((h >> 8u) & 255u)) / 255.0, 1.0); }` });
    this.features = {}; this.samples = 0; this.rate = 0; /* measured ms per pixel-sample */ this.stats = { samples: 0, ms: 0, submissions: 0 }; this.envIntegral = 0;
  }
  set(o) { Object.assign(this.o, o); if ('env' in o) { this.env = o.env; this.envVersion = -1; } return this; }
  /** Forget accumulated samples. */
  reset() { this.samples = 0; return this; }
  _compile(f) {
    const F = { sss: false, film: false, media: false, disperse: false, tshadow: false, ...f, hook: !!this.o.hook, wg: 8, stack: 40, ...this.o.variant };
    this.kernel = this.gpu.kernel({ label: 'pathtrace', code: `#include <view>\n#include <sampling>\n#include <color>\n${this.U.wgsl}\n${this.scene.lightU.wgsl}\n${sampler}\n${trace(F)}\n${bsdf(F)}\n${lights(F)}\n${integrator(F)}\n${this.o.hook || ''}` }); this.features = f; this.fresh = true; this.rate = 0;
  }
  /**
   * Add `spp` samples and write linear HDR to `target` (rgba16float; alpha = coverage).
   * Inside an effect pass { view, target, sub, subCount } straight through: with denoising on, the whole frame's sub-frames are gathered first,
   * the first subCount-1 outputs are black and the last one is the filtered frame times subCount, so the host's average is the denoised, motion-blurred frame.
   */
  async render({ view, target, sub = 0, subCount = 1, frame, camera, ...over }) {
    const { gpu, scene } = this, o = { ...this.o, ...over }, W = this.width, H = this.height, t0 = performance.now(); if (scene.commit() && o.accumulate) this.samples = 0;
    const f = scene.features; for (const k in f) f[k] ||= !!this.features[k]; if (!this.kernel || Object.keys(f).some((k) => f[k] !== this.features[k])) this._compile(f);
    const env = this.env instanceof Environment ? this.env.tex : this.env, ev = this.env instanceof Environment ? this.env.version : 0; if (env && (this.envTex !== env || this.envVersion !== ev)) { this.envIntegral = await this.tables.build(env); this.envTex = env; this.envVersion = ev; if (o.accumulate) this.samples = 0; }
    if (o.accumulate ? this.samples === 0 : sub === 0) { gpu.clear(this.accum); this.samples = 0; }
    const vf = view.values, bg = o.background === 'env' ? [0, 0, 0, 0] : [...o.background, 1], fog = scene.fog, fr = frame ?? vf.frame ?? 0;
    const base = { width: W, height: H, base: this.samples, seed: o.accumulate ? 1 : fr + 1, bounces: o.bounces, specBounces: o.specBounces, sssSteps: o.sssSteps, planes: scene.planes, root: scene.root, nLights: scene.nLights, cameraList: o.cameraMedium ? o.cameraMedium.id + 1 : 0, clampI: Math.min(o.clamp, 1e30), regularize: o.regularize, envGain: env ? o.envIntensity : 0, envYaw: o.envRotation, envWeight: env ? this.envIntegral * o.envIntensity * 0.5 : 0, eps: o.epsilon, background: bg, blades: o.blades, filterWidth: o.filterWidth, rrStart: o.rrStart, time: o.time ?? vf.time, fogOn: fog ? 1 : 0 };
    if (fog) { const v = (x) => (typeof x === 'number' ? [x, x, x] : x || [0, 0, 0]); Object.assign(base, { fogA: v(fog.sigmaA), fogS: v(fog.sigmaS), fogG: fog.g || 0, fogLo: fog.bounds?.[0] || [-1e3, -1e3, -1e3], fogHi: fog.bounds?.[1] || [1e3, 1e3, 1e3] }); }
    const perPath = 2 * (o.bounces + o.specBounces + 12 + (f.sss || f.media ? o.sssSteps * 2 : 0)); let subs = 0; await gpu.sync();
    for (let s = 0; s < o.spp; s += o.batch) {
      const n = Math.min(o.batch, o.spp - s);
      for (let y = 0; y < H;) {
        const rows = this.rate ? Math.max(8, Math.min(H - y, Math.floor(o.maxMs / (this.rate * n * W) / 8) * 8)) : 32;
        this.U.set({ ...base, spp: n, base: base.base + s, tileY: y, tileX: 0, maxIter: n * perPath });
        this.kernel.over({ ptu: this.U, ptNodes: scene.pool.nodes, ptTris: scene.pool.tri, ptTriX: scene.pool.triX, ptObjs: scene.objBuf, ptMats: scene.matBuf, ptLut: this.lut, ptLinear: gpu.samplers.linear, ptFilmTex: scene.film.tex, ptL: scene.lightU, ptTables: this.tables.buf, ptEnvTex: env || this.black, ptEnvSmp: gpu.samplers.env, view, ptAccum: this.accum, ...this.o.hookBindings }, W, rows);
        const a = performance.now(); await gpu.sync(); const r = (performance.now() - a) / (n * W * Math.min(rows, H - y)); subs++;
        if (this.fresh) this.fresh = false; else this.rate = this.rate ? (r > this.rate ? r : this.rate * 0.7 + r * 0.3) : r * 1.5; y += rows; // the first submission includes pipeline compilation
      }
    }
    this.samples += o.spp; this.stats = { samples: this.samples, ms: performance.now() - t0, submissions: subs };
    if (target) this._output(target, vf, o, sub, subCount); return this.stats;
  }
  _output(target, vf, o, sub, subCount) {
    const { gpu } = this;
    if (o.denoise) {
      let gain = 1; if (subCount > 1 && !o.accumulate) { if (sub < subCount - 1) { gpu.pass(target, { clear: [0, 0, 0, 0] }).end(); return; } gain = subCount; }
      this.dn ||= new Denoiser(gpu, this.width, this.height); this.dn.run(this.accum, target, { eye: vf.eye, right: vf.right, up: vf.up, fwd: vf.fwd, tanH: vf.tanHalfFov, aspect: vf.aspect }, { ...(o.denoise === true ? {} : o.denoise), gain }); return;
    }
    // progressive mean of the sub-frames so far would double count in the host: hand over this call's share only
    if (subCount > 1 && !o.accumulate) { if (sub < subCount - 1) { gpu.pass(target, { clear: [0, 0, 0, 0] }).end(); return; } this.ru.set({ w: this.width, mode: 0, gain: subCount }); } else this.ru.set({ w: this.width, mode: 0, gain: 1 });
    this.resolveP.full({ r: this.ru, acc: this.accum }, target, { clear: [0, 0, 0, 0] });
  }
  /** Write a feature buffer: 'color' | 'albedo' | 'normal' (world) | 'depth' (metres along the ray) | 'id'. */
  aov(name, target) { this.ru.set({ w: this.width, mode: ['color', 'albedo', 'normal', 'depth', 'id'].indexOf(name), gain: 1 }); this.resolveP.full({ r: this.ru, acc: this.accum }, target, { clear: [0, 0, 0, 0] }); }
  destroy() { for (const x of [this.U, this.ru, this.accum, this.tables, this.lut, this.black, this.dn]) x?.destroy(); }
}
