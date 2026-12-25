/**
 * sky-light.js: soft skylight and sun for rasterised scenes with moving translucent occluders.
 * Every sub-frame draws shadow maps for the sun and K other directions of the sky dome; over the sub-frames of one picture these add up to
 * K x N area-light samples (no noise, no baking). Opaque and cloth occluders go to separate layers, so cloth can tint instead of block.
 */
import { M, V, halton } from '../../core/math.js';

export class SkyLight {
  /** @param o { size, dirs (K), min, max (scene box to cover), radiance: (dir) => [r,g,b], sun: { dir, irradiance, angle (radians) } } */
  constructor(gpu, o) {
    this.gpu = gpu; Object.assign(this, { size: 2048, dirs: 4 }, o); const n = (this.count = this.dirs + 1);
    this.map = gpu.texture({ label: 'skylight', size: [this.size, this.size, n * 2], array: true, format: 'depth32float' });
    this.U = gpu.uniforms('SkyLights', { vp: `mat4x4f[${n}]`, dir: `vec4f[${n}]`, rad: `vec4f[${n}]`, count: 'u32', texel: 'f32', far: 'f32' });
    this.L = gpu.uniforms('LightCam', { vp: 'mat4x4f' });
    /** WGSL: bind `lights` (uniform) and `lightMap`, `lightCmp`. lightVis returns x = opaque, y = cloth visibility for light k. */
    this.wgsl = (g, b) => this.U.wgsl + /* wgsl */`
@group(${g}) @binding(${b}) var<uniform> lights: SkyLights; @group(${g}) @binding(${b + 1}) var lightMap: texture_depth_2d_array; @group(${g}) @binding(${b + 2}) var lightCmp: sampler_comparison;
fn lightVis(k: u32, p: vec3f, jitter: vec2f, bias: vec2f) -> vec2f {
  let q = lights.vp[k] * vec4f(p, 1.0); let uv = q.xy * vec2f(0.5, -0.5) + 0.5 + jitter * lights.texel; if (any(uv != clamp(uv, vec2f(0.0), vec2f(1.0)))) { return vec2f(1.0); } let z = q.z - bias / lights.far;
  return vec2f(textureSampleCompareLevel(lightMap, lightCmp, uv, 2 * i32(k), z.x), textureSampleCompareLevel(lightMap, lightCmp, uv, 2 * i32(k) + 1, z.y));
}`;
  }
  get binds() { return { lights: this.U, lightMap: this.map, lightCmp: this.gpu.samplers.shadow }; }
  /** Choose directions for sub-frame `sub` of `subs`, draw all maps. draw(pass, cloth: bool, camera: Uniforms). */
  render(sub, subs, draw) {
    const { gpu, min, max, sun } = this, total = subs * this.dirs, vp = [], dir = [], rad = []; let far = 1;
    for (let k = 0; k < this.count; k++) {
      let d, r;
      if (k === 0) { const a = 2.39996 * sub, q = sun.angle * Math.sqrt((sub + 0.5) / subs), t = V.norm(V.cross(sun.dir, [0, 1, 0])), b = V.cross(t, sun.dir); d = V.norm(V.mad(V.mad(sun.dir, t, q * Math.cos(a)), b, q * Math.sin(a))); r = sun.irradiance; }
      else { const i = sub * this.dirs + k - 1, z = 0.04 + 0.96 * ((((i * 0.61803399) % 1) * total + 0.5) / total), a = 2 * Math.PI * ((halton(i + 1, 2) + 0.37) % 1), s = Math.sqrt(1 - z * z); d = [s * Math.sin(a), z, -s * Math.cos(a)]; r = V.mul(this.radiance(d), 2 * Math.PI / this.dirs); }
      const Vw = M.lookAt([0, 0, 0], V.mul(d, -1), Math.abs(d[1]) > 0.95 ? [1, 0, 0] : [0, 1, 0]), lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
      for (let c = 0; c < 8; c++) { const p = [c & 1 ? max[0] : min[0], c & 2 ? max[1] : min[1], c & 4 ? max[2] : min[2]]; for (let i = 0; i < 3; i++) { const x = Vw[i] * p[0] + Vw[4 + i] * p[1] + Vw[8 + i] * p[2]; lo[i] = Math.min(lo[i], x); hi[i] = Math.max(hi[i], x); } }
      far = 70; const mid = -(lo[2] + hi[2]) / 2, P = M.ortho(lo[0], hi[0], lo[1], hi[1], mid - far / 2, mid + far / 2), m = M.mul(P, Vw); vp.push(...m); dir.push([...d, 0]); rad.push([...r, 0]);
      for (let layer = 0; layer < 2; layer++) { this.L.set({ vp: m }); const p = gpu.pass([], { depth: this.map.view({ layer: 2 * k + layer }) }); draw(p, layer === 1, this.L); p.end(); }
    }
    this.U.set({ vp, dir: dir.flat(), rad: rad.flat(), count: this.count, texel: 1 / this.size, far });
  }
  dispose() { this.map.destroy(); this.U.destroy(); this.L.destroy(); }
}
