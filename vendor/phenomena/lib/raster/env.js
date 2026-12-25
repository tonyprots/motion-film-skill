/**
 * lib/raster/env.js — image-based lighting: procedural or supplied equirect HDR -> GGX-prefiltered mips + cosine irradiance + DFG table.
 * Depends only on core/. Equirect convention: u = atan2(d.z, d.x)/2pi + 0.5, v = acos(d.y)/pi.
 */
export const equirectWGSL = /* wgsl */`
fn dirToUv(d: vec3f) -> vec2f { return vec2f(atan2(d.z, d.x) * 0.15915494 + 0.5, acos(clamp(d.y, -1.0, 1.0)) * 0.31830989); }
fn uvToDir(uv: vec2f) -> vec3f { let p = (uv.x - 0.5) * 6.28318531; let t = uv.y * 3.14159265; return vec3f(cos(p) * sin(t), cos(t), sin(p) * sin(t)); }
`;
const dfgCache = new WeakMap();
/** 64x64 table over (n.v, roughness): r,g = split-sum scale/bias (height-correlated Smith), b = Charlie sheen albedo. One per device. */
export function dfgTable(gpu) {
  let t = dfgCache.get(gpu); if (t) return t; t = gpu.texture({ label: 'dfg', size: [64, 64], format: 'rgba16float' });
  gpu.kernel({ label: 'raster-dfg', code: /* wgsl */`
#include <pbr>
@group(0) @binding(0) var dst: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let nv = max((f32(id.x) + 0.5) / 64.0, 1e-3); let rough = (f32(id.y) + 0.5) / 64.0; let a = max(rough * rough, 0.002); let v = vec3f(sqrt(1.0 - nv * nv), 0.0, nv);
  var r = vec3f(0.0); const N = 1024u;
  for (var i = 0u; i < N; i++) {
    let u = vec2f((f32(i) + 0.5) / f32(N), f32(reverseBits(i)) * 2.3283064e-10);
    let h = sampleVNDF(v, a, u); let l = reflect(-v, h); if (l.z > 0.0) { let fc = pow(1.0 - clamp(dot(v, h), 0.0, 1.0), 5.0); let g = 4.0 * vSmith(nv, l.z, a) * l.z * nv / smithG1(nv, a); r += vec3f((1.0 - fc) * g, fc * g, 0.0); }
    let c = vec3f(sqrt(1.0 - u.x * u.x) * vec2f(cos(TAU * u.y), sin(TAU * u.y)), u.x); let hs = normalize(c + v); let ac = max(rough * rough, 0.01); let sinH = sqrt(max(1.0 - hs.z * hs.z, 1e-6));
    let ds = (2.0 + 1.0 / ac) * pow(sinH, 1.0 / ac) / TAU; r.z += ds * c.z / (4.0 * (c.z + nv - c.z * nv)) * TAU;
  }
  textureStore(dst, id.xy, vec4f(r / f32(N), 1.0));
}` }).over({ dst: t }, 64, 64);
  dfgCache.set(gpu, t); return t;
}

export class Environment {
  /**
   * Build from a WGSL function `fn env(d: vec3f) -> vec3f` (linear HDR radiance; #include allowed).
   * @param {{code?:string, texture?:import('../../core/gpu.js').Tex, width?:number, samples?:number, bindings?:object}} o `texture`: an equirect rgba16float Tex to filter instead of `code`.
   */
  constructor(gpu, { code, texture, width = 1024, samples = 256, bindings = {} } = {}) {
    this.gpu = gpu; const w = width, h = w >> 1, mips = Math.max(1, Math.log2(w) - 2 | 0); this.mips = mips; this.width = w;
    this.specular = gpu.texture({ label: 'envSpecular', size: [w, h], format: 'rgba16float', mips }); this.irradiance = gpu.texture({ label: 'envIrradiance', size: [64, 32], format: 'rgba16float' });
    this.source = gpu.texture({ label: 'envSource', size: [w, h], format: 'rgba16float', mips: true }); this.bindings = bindings; this.samples = samples;
    this.draw = gpu.screen({ label: 'raster-env', code: texture ? `@group(0) @binding(0) var src: texture_2d<f32>; @group(0) @binding(1) var smp: sampler; @fragment fn fs(in: FsIn) -> @location(0) vec4f { return vec4f(textureSampleLevel(src, smp, in.uv, 0.0).rgb, 1.0); }`
      : equirectWGSL + (code || 'fn env(d: vec3f) -> vec3f { return vec3f(0.0); }') + /* wgsl */`
      @fragment fn fs(in: FsIn) -> @location(0) vec4f { var c = vec3f(0.0); let px = vec2f(${(1 / w).toFixed(8)}, ${(1 / h).toFixed(8)}); for (var i = 0; i < 9; i++) { c += env(uvToDir(in.uv + px * (vec2f(f32(i % 3), f32(i / 3)) - 1.0) / 3.0)); } return vec4f(min(c / 9.0, vec3f(3e4)), 1.0); }` });
    this.fu = gpu.uniforms('EnvF', { size: 'vec2f', rough: 'f32', samples: 'u32', diffuse: 'u32', srcTexels: 'f32' });
    this.pre = gpu.kernel({ label: 'raster-prefilter', code: /* wgsl */`
#include <pbr>
${equirectWGSL}
${this.fu.wgsl}
@group(0) @binding(0) var<uniform> f: EnvF; @group(0) @binding(1) var src: texture_2d<f32>; @group(0) @binding(2) var smp: sampler; @group(0) @binding(3) var dst: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (any(vec2f(id.xy) >= f.size)) { return; } let n = uvToDir((vec2f(id.xy) + 0.5) / f.size); let b = onb(n); let a = max(f.rough * f.rough, 0.002);
  var c = vec3f(0.0); var w = 0.0; let texelSA = 2.0 * PI * PI / f.srcTexels; // average-latitude solid angle of a source texel
  for (var i = 0u; i < f.samples; i++) {
    let u = vec2f((f32(i) + 0.5) / f32(f.samples), fract(f32(reverseBits(i)) * 2.3283064e-10 + 0.5)); var l: vec3f; var pdf: f32; var k = 1.0;
    if (f.diffuse == 1u) { let t = vec3f(diskSample(u), sqrt(1.0 - u.x)); l = b * t; pdf = t.z / PI; }
    else { let h = sampleVNDF(vec3f(0.0, 0.0, 1.0), a, u); let t = vec3f(2.0 * h.z * h.xy, 2.0 * h.z * h.z - 1.0); if (t.z <= 0.0) { continue; } l = b * t; pdf = dGGX(h.z, a) * 0.25; k = t.z; }
    // filtered importance sampling (Krivanek & Colbert 2008)
    let lod = max(0.5 * log2(1.0 / (f32(f.samples) * pdf * texelSA + 1e-9)) + 1.0, 0.0); c += textureSampleLevel(src, smp, dirToUv(l), lod).rgb * k; w += k;
  }
  textureStore(dst, id.xy, vec4f(c / w, 1.0));
}` });
    this.dfg = dfgTable(gpu); this.update(texture);
  }
  /** Re-render and re-filter (animated environments: bind your own uniforms through `bindings`). ~1 ms at width 512. */
  update(texture = this._tex) {
    this._tex = texture; const g = this.gpu, smp = g.samplers.env; this.draw.full(texture ? { src: texture, smp } : this.bindings, this.source.view({ mip: 0 })); g.mips(this.source);
    g.enc.copyTextureToTexture({ texture: this.source.handle }, { texture: this.specular.handle }, [this.width, this.width >> 1]);
    const srcTexels = this.width * this.width / 2;
    for (let m = 1; m < this.mips; m++) { const size = [this.width >> m, this.width >> (m + 1)]; this.fu.set({ size, rough: m / (this.mips - 1), samples: this.samples, diffuse: 0, srcTexels }); this.pre.over({ f: this.fu, src: this.source, smp, dst: this.specular.view({ mip: m }) }, size); }
    this.fu.set({ size: [64, 32], rough: 1, samples: 1024, diffuse: 1, srcTexels }); this.pre.over({ f: this.fu, src: this.source, smp, dst: this.irradiance }, 64, 32); return this;
  }
  destroy() { this.specular.destroy(); this.irradiance.destroy(); this.source.destroy(); this.fu.destroy(); }
}
