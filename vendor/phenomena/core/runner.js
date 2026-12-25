/**
 * core/runner.js — hosts one effect: interactive demo (`mount`) and deterministic offline capture (`window.phx.capture`).
 * Offline frames average `quality.subframes` renders spread over the shutter interval, giving true motion blur, AA and depth of field.
 */
import { Gpu } from './gpu.js';
import { Post, POST_DEFAULTS } from './post.js';
import { M, V, rng, halton, clamp } from './math.js';
import { VIEW_FIELDS } from './wgsl/view.js';

export const QUALITY_DEFAULTS = { preview: { width: 1280, height: 720, subframes: 1 }, high: { width: 1920, height: 1080, subframes: 4 }, cinematic: { width: 1920, height: 1080, subframes: 16 } };

/** Accumulates variable dt into fixed steps: `for (let n = s.steps(dt); n--;) step(h)`. `alpha` = leftover fraction for interpolation. */
export class FixedStep { constructor(h, max = 64) { this.h = h; this.acc = 0; this.max = max; } steps(dt) { this.acc += dt; let n = Math.floor(this.acc / this.h + 1e-6); this.acc = Math.max(0, this.acc - n * this.h); return Math.min(n, this.max); } get alpha() { return this.acc / this.h; } }

export class Host {
  static async create(effect, { quality = 'preview', shot, params = {}, width, height, overrides = {}, onError } = {}) {
    const gpu = await Gpu.create({ onError }); const h = new Host(); h.gpu = gpu; h.effect = effect;
    h.q = { ...QUALITY_DEFAULTS[quality], ...(effect.quality?.[quality] || {}), ...overrides }; h.qualityName = quality;
    h.width = width || h.q.width; h.height = height || h.q.height; const sc = h.q.scale || 1; h.rw = Math.round(h.width * sc); h.rh = Math.round(h.height * sc);
    h.userParams = params; h.view = gpu.uniforms('View', VIEW_FIELDS);
    h.target = gpu.texture({ label: 'hdr', size: [h.rw, h.rh], format: 'rgba16float' });
    const accFmt = gpu.device.features.has('float32-blendable') ? 'rgba32float' : 'rgba16float';
    h.acc = gpu.texture({ label: 'accum', size: [h.rw, h.rh], format: accFmt }); h.out = gpu.texture({ label: 'out', size: [h.width, h.height], format: 'rgba8unorm' });
    h.accP = gpu.screen({ label: 'accumulate', targets: [{ format: accFmt, blend: { color: { srcFactor: 'constant', dstFactor: 'one' }, alpha: { srcFactor: 'constant', dstFactor: 'one' } } }], code: `@group(0) @binding(0) var src: texture_2d<f32>; @fragment fn fs(in: FsIn) -> @location(0) vec4f { let c = textureLoad(src, vec2i(in.pos.xy), 0).rgb; let bad = !(c.r + c.g + c.b < 1e9) || !(c.r + c.g + c.b > -1e9); return vec4f(select(clamp(c, vec3f(0.0), vec3f(3e4)), vec3f(0.0), bad), 1.0); }` });
    h.post = new Post(gpu, h.width, h.height); h.pointer = { x: 0.5, y: 0.5, down: false }; await h.setShot(shot || effect.film?.[0] || Object.keys(effect.shots)[0]); return h;
  }
  /** (Re)create the effect for a shot; runs the pre-roll up to shot.start. */
  async setShot(name, { skipPreroll } = {}) {
    const E = this.effect; this.shotName = name; this.shot = E.shots[name]; if (!this.shot) throw new Error(`Unknown shot "${name}" (have ${Object.keys(E.shots).join(', ')})`);
    this.fx?.dispose?.(); const base = {}; for (const k in E.params || {}) base[k] = E.params[k].value;
    this.params = { ...base, ...(this.shot.params || {}), ...this.userParams };
    this.ctx = { gpu: this.gpu, params: this.params, q: this.q, quality: this.qualityName, width: this.rw, height: this.rh, view: this.view, shot: this.shot, shotName: name, pointer: this.pointer, seed: E.seed || 1, rng: (s = 0) => rng((E.seed || 1) * 7919 + s) };
    this.time = 0; this.frame = 0; this.local = 0; this.prevVP = null; this.fx = await E.create(this.ctx); this.gpu.flush();
    const start = this.shot.start || 0; if (start && !skipPreroll) { const h = this.shot.prerollDt || 1 / 60; let n = Math.round(start / h); for (let i = 0; i < n; i++) { await this.advance(h); if (i % 4 === 3) await this.gpu.sync(); } await this.gpu.sync(); }
  }
  async advance(dt) { if (dt > 0) await this.fx.update?.({ dt, time: this.time, frame: this.frame }); this.time += dt; }
  scaleAt(t) { const s = this.shot.timeScale; return s == null ? 1 : typeof s === 'function' ? s(t) : s; }
  setView(t, sub, N, dt) {
    const dur = this.shot.duration || 8, c = { fov: 35, roll: 0, aperture: 0, near: 0.05, far: 500, up: [0, 1, 0], ...this.shot.camera(t, { u: clamp(t / dur), time: this.time, params: this.params }) };
    if (this.userCam) Object.assign(c, this.userCam(c)); this.cam = c;
    const f = V.norm(V.sub(c.target, c.eye)); let r = V.norm(V.cross(f, c.up)), u = V.cross(r, f); if (c.roll) { const a = c.roll * Math.PI / 180, r2 = V.add(V.mul(r, Math.cos(a)), V.mul(u, Math.sin(a))); u = V.cross(r2, f); r = r2; }
    const asp = this.rw / this.rh, th = Math.tan(c.fov * Math.PI / 360), focus = c.focus || V.dist(c.eye, c.target), i = this.frame * N + sub + 1;
    // Gaussian-ish pixel filter jitter
    const g = (a, b) => { const R = Math.sqrt(-2 * Math.log(1 - a * 0.98)) * 0.42; return [R * Math.cos(6.2831853 * b), R * Math.sin(6.2831853 * b)]; };
    const j = N > 1 || this.jitterAlways ? g(halton(i, 2), halton(i, 3)) : [0, 0], jn = [2 * j[0] / this.rw, 2 * j[1] / this.rh];
    let eye = c.eye; const P = M.perspective(c.fov * Math.PI / 180, asp, c.near, c.far); let ox = 0, oy = 0;
    if (this.fx.lens === 'global' && c.aperture > 0 && N > 1) { const R = c.aperture * Math.sqrt((sub + 0.5) / N), A = sub * 2.39996323 + this.frame * 1.7; ox = R * Math.cos(A); oy = R * Math.sin(A); eye = V.add(V.add(eye, V.mul(r, ox)), V.mul(u, oy)); }
    P[8] = -jn[0] - ox / (focus * th * asp); P[9] = -jn[1] - oy / (focus * th); // off-axis shear keeps the focus plane fixed
    const Vw = M.basis(eye, r, u, f), VP = M.mul(P, Vw); this.prevVP ||= VP;
    this.view.set({ viewProj: VP, invViewProj: M.invert(VP), view: Vw, proj: P, prevViewProj: this.prevVP, eye, time: this.time, right: r, aspect: asp, up: u, tanHalfFov: th, fwd: f, focus, resolution: [this.rw, this.rh], jitter: jn, aperture: this.fx.lens === 'global' ? 0 : c.aperture, dt, frame: this.frame, sub, seed: i, subCount: N, near: c.near, far: c.far });
    this.prevVP = VP;
  }
  /** Produce the next frame into this.out. */
  async renderFrame(fps = 30, { render = true, sync = true } = {}) {
    const N = this.q.subframes || 1, sh = this.shot.shutter ?? 0.5, t = this.local, dF = this.scaleAt(t) / fps, dS = dF * sh / N;
    if (!render) { await this.advance(dF); }
    else {
      for (let s = 0; s < N; s++) {
        if (N > 1) await this.advance(dS); this.setView(t + (s / N) * sh / fps, s, N, dF);
        await this.fx.render({ target: this.target, view: this.view, sub: s, subCount: N, time: this.time, t, camera: this.cam, frame: this.frame, width: this.rw, height: this.rh });
        const p = this.gpu.pass(this.acc, { load: s > 0 }); p.setBlendConstant([1 / N, 1 / N, 1 / N, 1 / N]); this.accP.draw(p, { src: this.target }, 3); p.end(); if (sync) await this.gpu.sync();
      }
      const post = { ...POST_DEFAULTS, ...(this.effect.post || {}), ...(typeof this.shot.post === 'function' ? this.shot.post(t, this) : this.shot.post || {}), ...(this.fx.post?.() || {}), ...(this.postOverride || {}) };
      this.post.run(this.acc, this.out, post, this.frame); this.gpu.flush(); await this.advance(N > 1 ? dF * (1 - sh) : dF); this.gpu.flush();
    }
    this.local += 1 / fps; this.frame++;
  }
  async pixels() {
    const w = this.width, h = this.height, bpr = Math.ceil(w * 4 / 256) * 256, d = this.gpu.device; const b = (this._rb ||= d.createBuffer({ size: bpr * h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }));
    this.gpu.enc.copyTextureToBuffer({ texture: this.out.handle }, { buffer: b, bytesPerRow: bpr }, [w, h]); this.gpu.flush(); await b.mapAsync(GPUMapMode.READ); const src = new Uint8Array(b.getMappedRange()); let o;
    if (bpr === w * 4) o = src.slice(); else { o = new Uint8Array(w * h * 4); for (let y = 0; y < h; y++) o.set(src.subarray(y * bpr, y * bpr + w * 4), y * w * 4); } b.unmap(); return o;
  }
}

/* ---- deterministic capture, driven by tools/render.mjs ---- */
async function capture(effect, o) {
  const log = (m) => console.log('[phx] ' + m); const host = await Host.create(effect, { quality: o.quality, shot: o.shot, params: o.params, width: o.width, height: o.height, overrides: o.q || {}, onError: (m) => console.error('[gpu] ' + m) });
  if (o.post) host.postOverride = o.post; const fps = o.fps || 30, dur = o.duration || host.shot.duration || 8; const send = async (i) => { const r = await fetch(`/__frame?i=${i}`, { method: 'POST', body: await host.pixels() }); if (!r.ok) throw new Error('frame sink ' + r.status); };
  const total = Math.round(dur * fps), t0 = performance.now(); let n = 0, spent = 0;
  const first = Math.round((o.from || 0) * fps); const want = o.times ? o.times.map((t) => Math.min(total - 1, Math.round(t * fps))) : null, last = want ? Math.max(...want) : first + total - 1;
  for (let i = 0; i <= last; i++) { if (host.gpu.lost) throw new Error('GPU device lost'); const r = want ? want.includes(i) : i >= first, a = performance.now(); await host.renderFrame(fps, { render: r }); if (r) { await host.gpu.sync(); spent += performance.now() - a; await send(n++); if (!want && n % 30 === 0) log(`${n}/${total} ${(spent / n).toFixed(0)} ms/frame`); } else if (i % 4 === 0) await host.gpu.sync(); }
  await host.gpu.sync(); await new Promise((r) => setTimeout(r, 50)); return { frames: n, msPerFrame: spent / n, wall: performance.now() - t0, errors: host.gpu.errors, width: host.width, height: host.height };
}

/** Entry point for every effect's index.html. */
export async function mount(effect) {
  window.phx = { effect, capture: (o) => capture(effect, o), ready: true }; if (new URLSearchParams(location.search).has('capture')) return;
  const { startDemo } = await import('./demo.js'); return startDemo(effect, Host);
}
