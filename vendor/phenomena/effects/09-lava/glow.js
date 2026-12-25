/**
 * glow.js — light transport over a height field that is itself a lamp. The scene is rasterised from above into height + emitted radiance; a 3D grid of
 * probes then traces fixed rays through that map and stores sky visibility and lava light as first-order spherical harmonics.
 */
export const glowWgsl = /* wgsl */`
struct Probe { sky: vec4f, lava: vec4f }
fn probeAt(tSky: texture_3d<f32>, tLava: texture_3d<f32>, s: sampler, lo: vec3f, hi: vec3f, p: vec3f) -> Probe {
  let uv = (p - lo) / (hi - lo); let a = textureSampleLevel(tSky, s, uv, 0.0); let b = textureSampleLevel(tLava, s, uv, 0.0); return Probe(a, b); }
fn shIrr(c: vec4f, n: vec3f) -> f32 { return max(c.w + 2.0 * dot(c.xyz, n), 0.12 * c.w); }   // irradiance / pi
fn shDir(c: vec4f, d: vec3f) -> f32 { return max(c.w + 3.0 * dot(c.xyz, d), 0.05 * c.w); }   // band-limited radiance
`;
export class GlowField {
  constructor(gpu, { min, max, map = 1024, grid = [112, 20, 112], rays = 48 }) {
    this.gpu = gpu; this.min = min; this.max = max; this.grid = grid; this.map = gpu.texture({ label: 'top-map', size: [map, map], format: 'rgba16float', mips: 5 }); this.depth = gpu.texture({ size: [map, map], format: 'depth32float' });
    const t = () => gpu.texture({ size: grid, format: 'rgba16float' }); this.sky = t(); this.lava = t(); this.U = gpu.uniforms('Glow', { lo: 'vec3f', hi: 'vec3f' }, { lo: min, hi: max });
    this.k = gpu.kernel({ label: 'glow-probes', code: this.U.wgsl + /* wgsl */`
      #include <sampling>
      @group(0) @binding(0) var<uniform> g: Glow; @group(0) @binding(1) var top: texture_2d<f32>; @group(0) @binding(2) var smp: sampler; @group(0) @binding(3) var oSky: texture_storage_3d<rgba16float, write>; @group(0) @binding(4) var oLava: texture_storage_3d<rgba16float, write>;
      @compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) {
        let size = g.hi - g.lo; let p0 = g.lo + (vec3f(id) + 0.5) / vec3f(textureDimensions(oSky)) * size; let cell = size.y / f32(textureDimensions(oSky).y);
        var p = p0; let h0 = textureSampleLevel(top, smp, (p.xz - g.lo.xz) / size.xz, 0.0).a; p.y = max(p.y, min(h0 + 0.3 * cell, p.y + 2.0 * cell)); // probes just inside the surface borrow the light above it
        var sky = vec4f(0.0); var lava = vec4f(0.0); const N = ${rays};
        for (var i = 0; i < N; i++) { let d = fib(f32(i), f32(N)); var t = cell * 0.35; var hit = false; var e = 0.0;
          for (var s = 0; s < 26; s++) { let q = p + d * t; let uv = (q.xz - g.lo.xz) / size.xz; if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0)) || q.y > g.hi.y) { break; } let c = textureSampleLevel(top, smp, uv, clamp(log2(t * 0.22 * f32(textureDimensions(top).x) / size.x), 0.0, 4.0)); if (q.y < c.a) { hit = true; e = c.r; break; } t *= 1.17; t += cell * 0.12; }
          if (!hit && d.y < 0.0) { hit = true; } if (hit) { lava += vec4f(d, 1.0) * e; } else { sky += vec4f(d, 1.0); } }
        textureStore(oSky, id, sky / f32(N)); textureStore(oLava, id, lava / f32(N)); }` });
  }
  update() { this.gpu.mips(this.map); this.k.over({ g: this.U, top: this.map, smp: this.gpu.samplers.linear, oSky: this.sky, oLava: this.lava }, this.grid); }
  dispose() { for (const t of [this.map, this.depth, this.sky, this.lava]) t.destroy?.(); }
}
