/**
 * rupture.js — a hole opening in a spherical soap film. The rim runs at the Taylor-Culick speed v = sqrt(2 sigma / (rho h)), so thin patches open first.
 * bake() integrates the arrival time of the rim along meridians from the hole; the shader compares it with a clock. Droplets torn off the rim are stateless:
 * birth time comes from the same table, flight is ballistic with Stokes drag. Needs core/gpu.js, core/wgsl and a film field from filmflow.js.
 */
import { chartWGSL, fieldWGSL } from './filmflow.js';
const NP = 512, NT = 256;
export const RUPTURE_FIELDS = { rAxis: 'vec4f', rCentre: 'vec4f', rFilm: 'vec4f', clock: 'f32', rim: 'f32', drops: 'f32', dropSize: 'f32', dropBlur: 'f32' };
/** Reads `arrival` (storage array<f32>) and RUPTURE_FIELDS from `p`. ruptureAt(dir) = (arrival time s, unit direction to the hole along the film). */
export const ruptureWGSL = /* wgsl */`
fn rupFrame() -> mat3x3f { let n = p.rAxis.xyz; let a = normalize(cross(select(vec3f(0.0, 0.0, 1.0), vec3f(1.0, 0.0, 0.0), abs(n.z) > 0.7), n)); return mat3x3f(a, cross(n, a), n); }
fn rupTable(phi: f32, th: f32) -> f32 { let x = fract(phi / 6.2831853) * ${NP}.0 - 0.5; let y = clamp(th / 3.14159265, 0.0, 1.0) * ${NT - 1}.0; let i = i32(floor(x)); let j = min(i32(y), ${NT - 2}); let u = fract(x); let v = y - f32(j); let a = u32((i + ${NP}) % ${NP}); let b = (a + 1u) % ${NP}u; let q = u32(j) * ${NP}u;
  return mix(mix(arrival[q + a], arrival[q + b], u), mix(arrival[q + ${NP}u + a], arrival[q + ${NP}u + b], u), v); }
fn ruptureAt(e: vec3f) -> vec4f { let l = transpose(rupFrame()) * e; let t = rupTable(atan2(l.y, l.x) + 6.2831853, acos(clamp(l.z, -1.0, 1.0))); return vec4f(normalize(p.rAxis.xyz - e * dot(e, p.rAxis.xyz) + 1e-6), t); }
`;
export class Rupture {
  constructor(gpu, U) {
    this.gpu = gpu; this.arrival = gpu.buffer(NP * NT * 4);
    this.k = gpu.kernel({ label: 'rupture', code: /* wgsl */`
      #include <noise>
      ${U.wgsl}
      @group(0) @binding(0) var<uniform> p: ${U.name}; @group(0) @binding(1) var<storage, read> hc: array<f32>; @group(0) @binding(2) var<storage, read_write> arrival: array<f32>;
      ${chartWGSL} ${fieldWGSL('hcs', 'hc', 'p.filmN')} ${ruptureWGSL}
      @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) { let F = rupFrame(); let ph = (f32(id.x) + 0.5) / ${NP}.0 * 6.2831853; let dth = 3.14159265 / ${NT - 1}.0; var T = 0.0; let cy = cos(p.rFilm.x); let sy = sin(p.rFilm.x);
        for (var j = 0u; j < ${NT}u; j++) { let th = f32(j) * dth; let fing = 0.05 * gnoise(vec3f(cos(ph), sin(ph), 0.0) * 9.0) + 0.028 * gnoise(vec3f(cos(ph), sin(ph), 0.3) * 24.0 + th * 0.8); arrival[j * ${NP}u + id.x] = T * (1.0 + fing);
          var h = 0.0; for (var k = -2; k <= 2; k++) { let a = ph + f32(k) * 0.04; let e = F * vec3f(sin(th) * cos(a), sin(th) * sin(a), cos(th)); let c = chartOf(vec3f(cy * e.x + sy * e.z, e.y, cy * e.z - sy * e.x)); h += hcsLin(c.c, c.p) * 0.2; }
          T += dth * p.rCentre.w * sqrt(max(h * p.rFilm.y + p.rFilm.z, 60.0) / 500.0) / 10.95; } }` });
    this.draw = gpu.raster({ label: 'droplets', targets: [{ format: 'rgba16float', blend: 'add' }], code: /* wgsl */`
      #include <view>
      #include <noise>
      ${U.wgsl}
      @group(0) @binding(0) var<uniform> p: ${U.name}; @group(0) @binding(1) var<storage, read> arrival: array<f32>; @group(0) @binding(2) var<uniform> view: View;
      ${ruptureWGSL}
      struct V { @builtin(position) pos: vec4f, @location(0) q: vec2f, @location(1) a: f32, @location(2) R: f32 }
      fn owned(x: vec3f) -> bool { for (var i = 0u; i < p.count; i++) { let v = x - p.bub[i].xyz; if (i != u32(p.rAxis.w) && dot(v, v) < p.bub[i].w * p.bub[i].w) { return false; } } return true; }
      @vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> V { var o: V; o.pos = vec4f(2.0, 2.0, 2.0, 1.0); o.q = vec2f(0.0); o.a = 0.0; o.R = 1.0;
        let r = hash33(vec3i(i32(ii), 5, 1)); let r2 = hash33(vec3i(i32(ii), 9, 2)); let r3 = hash33(vec3i(i32(ii), 3, 4));
        // droplets leave the rim in ligaments: clustered azimuths, bursts in polar angle
        let lig = hash33(vec3i(i32(ii / 14u), 2, 8)); let ph = lig.x * 6.2831853 + (r.x - 0.5) * 0.012; let th = acos(1.0 - 1.9 * lig.y) + (r.y - 0.5) * 0.03; if (th < 0.16) { return o; }
        let born = rupTable(ph, th); let age = p.clock - born; if (age < 0.0) { return o; }
        let F = rupFrame(); let e = F * vec3f(sin(th) * cos(ph), sin(th) * sin(ph), cos(th)); let tang = F * vec3f(cos(th) * cos(ph), cos(th) * sin(ph), -sin(th)); let x0 = p.rCentre.xyz + e * p.rCentre.w; if (!owned(x0)) { return o; }
        let size = p.dropSize * exp(1.3 * (r2.x + r2.y + r3.z - 1.5) - 0.25) ; let tau = 0.006 * (size / p.dropSize) * (size / p.dropSize) + 0.0008; let j = r2 * 2.0 - 1.0;
        let vel = tang * (2.0 + 5.5 * r.z) + e * (0.4 + 2.6 * lig.z * r3.x) + (hash33(vec3i(i32(ii / 14u), 6, 1)) * 2.0 - 1.0) * 0.7 + j * 0.16; let x = x0 + vel * tau * (1.0 - exp(-age / tau));
        let c = view.viewProj * vec4f(x, 1.0); if (c.w < 0.02) { return o; } let px = view.resolution.y / (2.0 * view.tanHalfFov); let rad = size * px / c.w; let coc = view.aperture * abs(1.0 / view.focus - 1.0 / c.w) * px; let R = max(sqrt(rad * rad + coc * coc), 0.5) + 0.3;
        o.q = vec2f(f32(vi % 2u), f32((vi / 2u + vi / 3u) % 2u)) * 2.0 - 1.0; if (vi == 3u) { o.q = vec2f(1.0, -1.0); } if (vi == 4u) { o.q = vec2f(-1.0, 1.0); } if (vi == 5u) { o.q = vec2f(1.0, 1.0); }
        // young drops are still ligaments: stretched along their flight, plus the travel within one sub-frame so fast drops streak instead of stepping
        let c1 = view.viewProj * vec4f(x + vel * exp(-age / tau) * p.dropBlur, 1.0); var ax = (c1.xy / c1.w - c.xy / c.w) * view.resolution; let trail = length(ax) * 0.25; ax = ax / max(length(ax), 1e-6); let len = 1.0 + 2.5 * exp(-age / 0.0006) * r2.z * r2.z + trail / R; let off = ax * o.q.x * len + vec2f(-ax.y, ax.x) * o.q.y;
        o.pos = vec4f(c.xy + off * R * 2.0 / view.resolution * c.w, c.zw); o.R = R; o.a = rad * rad / (R * R) / (1.0 + trail / R) * (0.35 + 1.3 * r3.y * r3.y) * exp(-age * 28.0); return o; }
      @fragment fn fs(in: V) -> @location(0) vec4f { let r = length(in.q); // a water bead lit by the window: thin bright rim, dark body, a hard glint towards the light; below about two pixels it is just a point of light
        let bead = 0.18 + 0.9 * pow(min(r, 1.0), 6.0) + 7.0 * smoothstep(0.38, 0.12, length(in.q - vec2f(-0.3, 0.35))); let k = smoothstep(1.2, 3.0, in.R); return vec4f(vec3f(0.95, 0.98, 1.05) * in.a * mix(1.1, bead, k) * smoothstep(1.0, 1.0 - 0.7 / in.R, r) * p.drops, 0.0); }` });
  }
  bake(binds) { this.k.over({ arrival: this.arrival, ...binds }, NP); }
  drawDroplets(target, binds, count) { const q = this.gpu.pass(target, { load: true }); this.draw.draw(q, { arrival: this.arrival, ...binds }, 6, count); q.end(); }
  destroy() { this.arrival.destroy(); }
}
