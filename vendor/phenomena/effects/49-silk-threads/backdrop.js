/**
 * backdrop.js — a dark dye house, far out of focus: skeins of silk hung to dry behind the subject, lit from one side.
 * Analytic (soft-edged hanging columns at several depths), so the blur is free of noise. Usage: b.draw(target, view, { level, blur, yaw }).
 */
export class Backdrop {
  constructor(gpu) {
    this.U = gpu.uniforms('BackU', { level: 'f32', blur: 'f32', yaw: 'f32', glow: 'f32' }, { level: 1, blur: 0.2, yaw: 0, glow: 1 });
    this.p = gpu.screen({ label: 'dye-house', targets: ['rgba16float'], code: /* wgsl */`
#include <view>
#include <hash>
${this.U.wgsl}
@group(0) @binding(0) var<uniform> view: View; @group(0) @binding(1) var<uniform> b: BackU;
fn edge(x: f32, w: f32) -> f32 { return 1.0 / (1.0 + exp(-x / (0.3 * w))); }
@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  let r = cameraRay(view, in.uv, vec2f(0.5)); let cy = cos(b.yaw); let sy = sin(b.yaw); let d = normalize(vec3f(r.d.x * cy - r.d.z * sy, r.d.y, r.d.x * sy + r.d.z * cy)); let o = vec3f(view.eye.x * cy - view.eye.z * sy, view.eye.y, view.eye.x * sy + view.eye.z * cy);
  let f = max(-d.z, 0.05); var c = vec3f(0.0);
  { let t = (o.z + 15.0) / f; let p = o + d * t; let g = p.xy - vec2f(5.5, 2.4); c = vec3f(0.050, 0.030, 0.019) * exp(-dot(g, g) * 0.030) * b.glow + vec3f(0.0022, 0.0026, 0.0036); } // far wall with the last of a warm window
  for (var k = 0; k < 3; k++) { let z = 11.0 - 2.6 * f32(k); let t = (o.z + z) / f; let p = o + d * t; let gap = 2.5 - 0.25 * f32(k); let cell = floor(p.x / gap);
    for (var i = -1; i <= 1; i++) { let id = cell + f32(i); let h = hash33(vec3i(i32(id), k, 7)); let h2 = hash33(vec3i(i32(id), k, 19)); if (h.x < 0.22) { continue; }
      let x = p.x - (id + 0.5 + 0.35 * (h.y - 0.5)) * gap; let w = mix(0.42, 0.72, h.z) * (1.0 + 0.10 * sin(p.y * 0.7 + h.x * 9.0)); let bl = b.blur * (1.0 + 0.12 * f32(k)); let cov = edge(x + w, bl) * edge(w - x, bl) * edge(p.y + 1.2 + 2.6 * h2.x, bl * 1.6);
      let n = clamp(x / w, -1.0, 1.0); let lit = pow(saturate(0.5 + 0.62 * n), 2.2); let base = select(select(vec3f(0.36, 0.015, 0.014), vec3f(0.50, 0.29, 0.10), h2.y > 0.72), vec3f(0.14, 0.008, 0.02), h2.y < 0.25);
      let sheen = exp(-pow((p.y - 1.1 - 1.4 * h2.z) * 0.62, 2.0)); let col = base * lit * (0.012 + 0.085 * sheen) * vec3f(1.0, 0.86, 0.72); c = mix(c, col, cov * 0.97); } }
  return vec4f(c * b.level, 1.0); }` });
  }
  draw(target, view, o = {}) { this.U.set(o); this.p.full({ view, b: this.U }, target); }
  destroy() { this.U.destroy(); }
}
