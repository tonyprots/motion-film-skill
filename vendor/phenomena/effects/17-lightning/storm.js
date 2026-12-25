/**
 * storm.js — thunderstorm around a set of point lights: tiling cloud noise, a cloud deck with rain shafts, and a light volume.
 * Air and cloud stand still during a flash, so the transmittance from every light to every voxel is traced once; afterwards a frame
 * only needs a weighted sum of those volumes. Standalone: core/gpu.js and core/wgsl.
 */
const VOL = [128, 48, 128];
export const VOLUME = { size: VOL, min: [-4600, 0, -4600], max: [4600, 3000, 4600] };

const noiseCode = /* wgsl */`
#include <hash>
@group(0) @binding(0) var dst: texture_storage_3d<rgba8unorm, write>;
fn h(p: vec3i, n: i32) -> vec3f { return hash33(((p % n) + n) % n + n * 37); }
fn grad(p: vec3f, n: i32) -> f32 { let i = vec3i(floor(p)); let f = fract(p); let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0); var s = 0.0;
  for (var k = 0; k < 8; k++) { let o = vec3i(k & 1, (k >> 1) & 1, k >> 2); let w = mix(1.0 - u, u, vec3f(o)); s += w.x * w.y * w.z * dot(normalize(h(i + o, n) * 2.0 - 1.0 + 1e-4), f - vec3f(o)); } return s; }
fn cells(p: vec3f, n: i32) -> f32 { let i = vec3i(floor(p)); let f = fract(p); var d = 9.0; for (var z = -1; z <= 1; z++) { for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) { let o = vec3i(x, y, z); let v = vec3f(o) + h(i + o, n) - f; d = min(d, dot(v, v)); } } } return 1.0 - min(sqrt(d), 1.0); }
@compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) i: vec3u) { let N = textureDimensions(dst); if (any(i >= N)) { return; } let p = (vec3f(i) + 0.5) / vec3f(N);
  var g = 0.0; var a = 0.55; var f = 4; for (var k = 0; k < 5; k++) { g += a * grad(p * f32(f), f); a *= 0.52; f *= 2; }
  let w1 = cells(p * 4.0, 4) * 0.62 + cells(p * 8.0, 8) * 0.26 + cells(p * 16.0, 16) * 0.12; let w2 = cells(p * 12.0, 12) * 0.6 + cells(p * 24.0, 24) * 0.28 + cells(p * 40.0, 40) * 0.12;
  textureStore(dst, i, vec4f(clamp(0.5 + g * 1.15, 0.0, 1.0), w1, w2, clamp(0.5 + 1.4 * grad(p * 6.0 + 3.3, 6), 0.0, 1.0))); }`;

/** Density functions. Needs \`noiseTex\` (3D) and \`rep\` (repeat sampler) declared by the including shader. */
export const stormWGSL = /* wgsl */`
fn n3(p: vec3f) -> vec4f { return textureSampleLevel(noiseTex, rep, p, 0.0); }
// Extinction of the cloud (1/m). lod 0: base shape, 1: billows, 2: erosion.
fn cloudExt(p: vec3f, lod: i32) -> f32 {
  let big = n3(vec3f(p.x / 9800.0, 0.31, p.z / 9800.0)); let base = 1190.0 + 460.0 * (big.x - 0.5) + 240.0 * (big.w - 0.5);
  var d = (p.y - base); if (d < -330.0 || p.y > 2900.0) { return 0.0; }
  let q = p + vec3f(p.y * 0.25, 0.0, 0.0); let m = n3(q / 2300.0); d += (m.y - 0.52) * 290.0 + (m.x - 0.5) * 240.0;
  if (lod > 0) { let b = n3(q.zxy / 830.0 + 0.37); d += (b.y - 0.5) * 210.0; }
  if (lod > 1 && d < 260.0) { let e = n3(q / 260.0); d -= (1.0 - e.z) * 95.0 * (1.0 - smoothstep(60.0, 260.0, d)); }
  return smoothstep(0.0, 170.0, d) * 0.028 * smoothstep(2900.0, 2300.0, p.y); }
// Extinction of falling rain and haze under the deck (1/m)
fn rainExt(p: vec3f, amount: f32) -> f32 {
  let fall = 1200.0 - p.y; let q = vec3f(p.x + 0.0002 * fall * fall, 0.0, p.z + 0.05 * fall); let c = n3(vec3f(q.x / 6200.0, 0.13 + p.y / 60000.0, q.z / 6200.0)); let s = n3(vec3f(q.x / 1150.0, 0.6 + p.y / 21000.0, q.z / 1150.0));
  let shaft = smoothstep(0.5, 0.78, c.x + 0.28 * (s.x - 0.5)); return (0.000035 + amount * 0.00075 * shaft * (0.45 + 1.1 * s.y)) * smoothstep(1500.0, 900.0, p.y); }
`;

export class StormLight {
  constructor(gpu, lights) {
    this.gpu = gpu; this.n = lights; this.groups = Math.ceil(lights / 4);
    this.noise = gpu.texture({ label: 'cloud-noise', size: [128, 128, 128], format: 'rgba8unorm' }); gpu.kernel({ code: noiseCode, label: 'cloud-noise' }).over({ dst: this.noise }, 128, 128, 128);
    this.trans = gpu.texture({ label: 'light-transmittance', size: [VOL[0], VOL[1] * this.groups, VOL[2]], format: 'rgba16float' });
    this.volume = gpu.texture({ label: 'light-volume', size: VOL, format: 'rgba16float' });
    this.U = gpu.uniforms('LU', { pos: 'vec4f[64]', group: 'u32', groups: 'u32' });
    const head = /* wgsl */`${this.U.wgsl}
      const VS = vec3f(${VOL.map((v) => v + '.0').join(',')}); const V0 = vec3f(${VOLUME.min.map((v) => v + '.0').join(',')}); const V1 = vec3f(${VOLUME.max.map((v) => v + '.0').join(',')});
      @group(0) @binding(0) var<uniform> u: LU;`;
    this.trace = gpu.kernel({ label: 'light-trace', code: head + /* wgsl */`
      #include <hash>
      @group(0) @binding(1) var noiseTex: texture_3d<f32>; @group(0) @binding(2) var rep: sampler; @group(0) @binding(3) var dst: texture_storage_3d<rgba16float, write>;
      ${stormWGSL}
      // Fluence of a unit point light. Forward-peaked cloud droplets scatter light onwards, so energy leaks far deeper than Beer's law: sum of ever weaker octaves.
      fn reach(p: vec3f, l: vec3f, j: f32) -> f32 { let d = l - p; let L = length(d); var tau = 0.0; let n = 28; for (var k = 0; k < n; k++) { let q = p + d * ((f32(k) + j) / f32(n)); tau += cloudExt(q, 1); } tau *= L / f32(n);
        let t = 0.40 * exp(-tau) + 0.32 * exp(-tau * 0.3) + 0.2 * exp(-tau * 0.09) + 0.08 * exp(-tau * 0.028); return t / (L * L + 150.0 * 150.0); }
      @compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) i: vec3u) { if (any(i >= vec3u(VS))) { return; } let p = V0 + (vec3f(i) + 0.5) / VS * (V1 - V0); var r = vec4f(0.0); let j = hash31(vec3i(i));
        for (var k = 0u; k < 4u; k++) { r[k] = reach(p, u.pos[u.group * 4u + k].xyz, j) * 1e4; } textureStore(dst, i + vec3u(0u, u.group * u32(VS.y), 0u), r); }` });
    this.sum = gpu.kernel({ label: 'light-sum', code: head + /* wgsl */`
      @group(0) @binding(1) var src: texture_3d<f32>; @group(0) @binding(2) var dst: texture_storage_3d<rgba16float, write>;
      @compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) i: vec3u) { if (any(i >= vec3u(VS))) { return; } var s = 0.0; for (var g = 0u; g < u.groups; g++) { s += dot(textureLoad(src, i + vec3u(0u, g * u32(VS.y), 0u), 0), vec4f(u.pos[g * 4u].w, u.pos[g * 4u + 1u].w, u.pos[g * 4u + 2u].w, u.pos[g * 4u + 3u].w)); } textureStore(dst, i, vec4f(s, 0.0, 0.0, 1.0)); }` });
  }
  pack(centres, power) { const a = new Float32Array(256); for (let k = 0; k < this.n; k++) a.set([...centres[k], power ? power[k] : 0], k * 4); return a; }
  /** Trace every light once. */
  async build(centres) { for (let g = 0; g < this.groups; g++) { this.U.set({ pos: this.pack(centres), group: g, groups: this.groups }); this.trace.over({ u: this.U, noiseTex: this.noise, rep: this.gpu.samplers.repeat, dst: this.trans }, VOL); if (g % 2) await this.gpu.sync(); } }
  /** Weighted sum for the current light powers. */
  update(centres, power) { this.U.set({ pos: this.pack(centres, power), groups: this.groups }); this.sum.over({ u: this.U, src: this.trans, dst: this.volume }, VOL); }
  destroy() { this.noise.destroy(); this.trans.destroy(); this.volume.destroy(); this.U.destroy(); }
}
