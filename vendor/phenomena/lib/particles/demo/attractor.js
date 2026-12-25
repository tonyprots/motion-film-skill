/** Millions of dust grains advected by a chaotic flow. 45% of them sit on long filaments (points sharing one trajectory), the rest fill the attractor. */
import { over1D, LINEAR } from '../util.js';
const FILAMENT = 4096;
const SYSTEMS = {
  halvorsen: { scale: 0.16, speed: 0.33, code: 'let a = 1.52; return vec3f(-a * p.x - 4.0 * p.y - 4.0 * p.z - p.y * p.y, -a * p.y - 4.0 * p.z - 4.0 * p.x - p.z * p.z, -a * p.z - 4.0 * p.x - 4.0 * p.y - p.x * p.x);', c: [-2.4, -2.4, -2.4], v: 60 },
  aizawa: { scale: 0.95, speed: 0.55, code: 'return vec3f((p.z - 0.7) * p.x - 3.5 * p.y, 3.5 * p.x + (p.z - 0.7) * p.y, 0.6 + 0.95 * p.z - p.z * p.z * p.z / 3.0 - (p.x * p.x + p.y * p.y) * (1.0 + 0.25 * p.z) + 0.1 * p.z * p.x * p.x * p.x);', c: [0, 0, 0.6], v: 4 },
  thomas: { scale: 0.42, speed: 2.4, code: 'return sin(p.yzx) - 0.19 * p;', c: [0, 0, 0], v: 1.1 },
};
export function createAttractor(gpu, { count, system = 'halvorsen', seed = 1 }) {
  const S = SYSTEMS[system], pos = gpu.buffer(count * 16), nFil = Math.floor(count * 0.45 / FILAMENT), U = gpu.uniforms('AttU', { n: 'u32', nFil: 'u32', dt: 'f32', steps: 'u32', seed: 'u32' }, { n: count, nFil, seed });
  const flow = /* wgsl */`fn flow(p: vec3f) -> vec3f { ${S.code} }
fn toWorld(p: vec3f) -> vec3f { return (p - vec3f(${S.c.join(', ')})).xzy * ${S.scale}; }`;
  const head = /* wgsl */`
#include <hash>
${U.wgsl}${LINEAR}${flow}
@group(0) @binding(0) var<storage, read_write> pos: array<vec4f>; @group(0) @binding(1) var<uniform> u: AttU;
fn rk4(p: vec3f, h: f32) -> vec3f { let a = flow(p); let b = flow(p + a * h * 0.5); let c = flow(p + b * h * 0.5); let d = flow(p + c * h); return p + (a + 2.0 * b + 2.0 * c + d) * h / 6.0; }
fn seedPoint(k: u32) -> vec3f { return (vec3f(hash11(k * 3u + u.seed), hash11(k * 3u + 1u + u.seed), hash11(k * 3u + 2u + u.seed)) - 0.5) * 1.6 + vec3f(${S.c.join(', ')}) * 0.8 + 0.1; }`;
  // Filaments: one invocation walks one trajectory. Bundles of 6 start a hair apart and are separated only by the chaos itself.
  const kFil = gpu.kernel({ label: 'att-filament', code: head + /* wgsl */`
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) { let f = g.x; if (f >= u.nFil) { return; } var p = seedPoint(f / 6u + 5000u); let h = 0.0035 * ${(1 / S.v * 60).toFixed(3)};
  for (var i = 0u; i < 2500u; i++) { p = rk4(p, h); } p += (vec3f(hash11(f + 91u), hash11(f + 191u), hash11(f + 291u)) - 0.5) * 0.02 / ${S.scale}; for (var i = 0u; i < 100u; i++) { p = rk4(p, h); }
  let fl = pow(hash11(f / 6u + 77u), 2.0); for (var i = 0u; i < ${FILAMENT}u; i++) { p = rk4(p, h * 0.1); pos[f * ${FILAMENT}u + i] = vec4f(p, 1.0 + fl * 0.99 ); } }` });
  const kDust = gpu.kernel({ label: 'att-dust', code: head + /* wgsl */`
@compute @workgroup_size(64) fn main(@builtin(local_invocation_index) l: u32, @builtin(workgroup_id) w: vec3u, @builtin(num_workgroups) nw: vec3u) { let i = linGroup(w, nw) * 64u + l + u.nFil * ${FILAMENT}u; if (i >= u.n) { return; }
  var p = seedPoint(i * 7u + 31u); let h = 0.0035 * ${(1 / S.v * 60).toFixed(3)}; for (var k = 0u; k < 700u + (i % 512u); k++) { p = rk4(p, h); } pos[i] = vec4f(p, hash11(i)); }` });
  const kStep = gpu.kernel({ label: 'att-step', code: head + /* wgsl */`
@compute @workgroup_size(256) fn main(@builtin(local_invocation_index) l: u32, @builtin(workgroup_id) w: vec3u, @builtin(num_workgroups) nw: vec3u) { let i = linGroup(w, nw) * 256u + l; if (i >= u.n) { return; } var p = pos[i]; for (var k = 0u; k < u.steps; k++) { p = vec4f(rk4(p.xyz, u.dt), p.w); }
  if (!(dot(p.xyz, p.xyz) < 1e4)) { p = vec4f(seedPoint(i), p.w); } pos[i] = p; }` });
  const B = { pos, u: U };
  return {
    pos, count, flow, speed: S.speed, vRef: S.v, scale: S.scale,
    async init() { kFil.over(B, nFil); await gpu.sync(); over1D(kDust, B, count - nFil * FILAMENT); await gpu.sync(); },
    step(dt) { const n = Math.max(1, Math.ceil(dt * S.speed * S.v / 0.35)); U.set({ dt: dt * S.speed / n, steps: n }); over1D(kStep, B, count); },
    destroy() { pos.destroy(); U.destroy(); },
  };
}
