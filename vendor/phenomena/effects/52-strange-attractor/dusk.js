/** dusk.js — the place: a flat mirror of water before sunrise, far ridges in mist, one low band of light. Composites the silk and its reflection. Analytic, no textures. */
export class Dusk {
  constructor(gpu) {
    this.U = gpu.uniforms('DuskU', { sun: 'vec3f', waterY: 'f32', glow: 'f32', ripple: 'f32', water: 'f32', time: 'f32', mist: 'f32', ambient: 'f32' });
    this.draw = gpu.screen({ label: 'dusk', code: /* wgsl */`#include <view>
#include <hash>
#include <noise>
${this.U.wgsl}
@group(0) @binding(0) var<uniform> view: View; @group(0) @binding(1) var<uniform> u: DuskU; @group(0) @binding(2) var silk: texture_2d<f32>; @group(0) @binding(3) var mirror: texture_2d<f32>; @group(0) @binding(4) var smp: sampler;
${Dusk.sky}
fn ridge(q: vec2f, k: f32) -> f32 { var h = 0.0; var a = 0.5; var f = 3.0 + k * 2.0; for (var i = 0; i < 6; i++) { h += a * (1.0 - abs(gnoise(vec3f(q.x * f, k * 17.3 + f32(i) * 3.1, q.y * f))) * 1.7); a *= 0.44; f *= 2.13; } return h; }
fn land(d: vec3f, base: vec3f) -> vec3f { var c = base; let az = normalize(d.xz); let e = d.y / length(d.xz); let w = fwidthAng();
  for (var i = 0; i < 3; i++) { let k = f32(2 - i); let h = 0.012 + (0.055 + 0.022 * k) * pow(max(ridge(az, k), 0.0), 2.0) - 0.012 * (2.0 - k); let m = smoothstep(h + w, h - w, e); let air = exp(-max(e, 0.0) * (70.0 - 12.0 * k)); let body = mix(base * (0.10 + 0.16 * k), base * 0.95, clamp(air * (0.55 + 0.2 * k), 0.0, 1.0)); c = mix(c, body, m); } return c; }
fn fwidthAng() -> f32 { return 1.4 * view.tanHalfFov / view.resolution.y; }
@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  let ray = cameraRay(view, in.uv, vec2f(0.5)); let d = ray.d; var c: vec3f;
  let t = (u.waterY - ray.o.y) / d.y;
  if (d.y < -1e-4 && t > 0.0 && u.water > 0.5) {
    let p = ray.o.xz + d.xz * t; let fp = t * t / max(ray.o.y - u.waterY, 0.1) * view.tanHalfFov * 2.0 / view.resolution.y; var g = vec2f(0.0); var a = 0.5; var f = 0.35;
    for (var i = 0; i < 6; i++) { let q = vec3f(p * f + f32(i) * 11.7, u.time * (0.10 + 0.05 * f32(i))); let e = 0.08; let n0 = gnoise(q); let k = a / (1.0 + pow(fp * f * 2.5, 2.0)); g += k * vec2f(gnoise(q + vec3f(e, 0.0, 0.0)) - n0, gnoise(q + vec3f(0.0, e, 0.0)) - n0) / e; a *= 0.62; f *= 2.05; }
    // open water: patches of breeze between glassy patches
    let breeze = smoothstep(-0.25, 0.45, gnoise(vec3f(p * vec2f(0.03, 0.05), 3.0 + u.time * 0.02))); g *= u.ripple * (0.25 + breeze);
    let n = normalize(vec3f(-g.x, 1.0, -g.y)); var r = reflect(d, n); r.y = abs(r.y) + 1e-4; r = normalize(r);
    let cosv = clamp(-dot(d, n), 0.0, 1.0); let fr = 0.02 + 0.98 * pow(1.0 - cosv, 5.0);
    let dr = r - reflect(d, vec3f(0.0, 1.0, 0.0)); let off = vec2f(dot(dr, view.right) / view.aspect, dot(dr, view.up)) / (2.0 * view.tanHalfFov) * 0.55; // mirror image shifts by the change of the reflected direction
    let m = textureSampleLevel(mirror, smp, clamp(in.uv + vec2f(off.x, -off.y), vec2f(0.002), vec2f(0.998)), 0.0);
    c = (land(r, duskSky(r)) * m.a + m.rgb) * fr + vec3f(0.0012, 0.0024, 0.0032);
    c = mix(c, duskSky(normalize(vec3f(d.x, 0.004, d.z))), (1.0 - exp(-t * 0.0016 * u.mist)));
  } else { c = land(d, duskSky(d)); }
  let s = textureLoad(silk, vec2i(in.pos.xy), 0); return vec4f(c * s.a + s.rgb, 1.0); }` });
  }
  /** WGSL duskSky(dir): radiance; expects `u.sun`, `u.glow`, `u.ambient` in scope. */
  static sky = /* wgsl */`
fn duskSky(d: vec3f) -> vec3f { let e = max(d.y, 0.0); let az = dot(normalize(d.xz + 1e-5), normalize(u.sun.xz)); let near = pow(0.5 + 0.5 * az, 5.0);
  var c = mix(vec3f(0.016, 0.034, 0.050), vec3f(0.0022, 0.0045, 0.0085), smoothstep(0.0, 0.6, e)) * (0.35 + 0.65 * near) * u.ambient;
  c += vec3f(0.17, 0.082, 0.082) * exp(-e * 13.0) * (0.06 + near) * u.glow; c += vec3f(0.95, 0.60, 0.46) * exp(-e * 42.0) * pow(near, 5.0) * u.glow; return c; }`;
  render(target, { view, silk, mirror, smp, ...o }) { this.U.set(o); this.draw.full({ view, u: this.U, silk, mirror, smp }, target); }
  destroy() { this.U.destroy(); }
}
