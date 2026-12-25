/** stage.js — a black workshop at night: one cold shaft from behind, a whisper of fill, and whatever light the molten gold makes. Lights and set only. */
import { Environment, shapes } from '../../lib/raster/index.js';
import { V } from '../../core/math.js';

const envWGSL = /* wgsl */`
#include <studio>
#include <noise>
const UP = vec3f(0.0, 1.0, 0.0);
fn env(d: vec3f) -> vec3f {
  var c = mix(vec3f(0.0016, 0.0020, 0.0026), vec3f(0.007, 0.010, 0.014), smoothstep(-0.2, 0.9, d.y)) * (1.0 + 0.4 * gnoise(d * 2.0));
  c += vec3f(0.62, 0.80, 1.0) * 9.0 * softbox(d, normalize(vec3f(-0.90, 0.30, -0.42)), UP, vec2f(0.10, 0.75), 0.05);  // tall strip behind left: the long edge light
  c += vec3f(0.70, 0.86, 1.0) * 4.0 * softbox(d, normalize(vec3f(0.94, 0.25, -0.30)), UP, vec2f(0.05, 0.70), 0.04);   // thin counter edge on the right
  c += vec3f(0.80, 0.90, 1.0) * 0.55 * softbox(d, normalize(vec3f(-0.62, 0.72, 0.55)), UP, vec2f(0.34, 0.22), 0.12);  // overhead card that draws the glaze
  c += vec3f(1.0, 0.80, 0.52) * 1.1 * softbox(d, normalize(vec3f(0.80, 0.10, 0.60)), UP, vec2f(0.16, 0.50), 0.2);    // warm card, for the cold metal to look at
  c += vec3f(1.0, 0.80, 0.52) * 1.0 * softbox(d, normalize(vec3f(0.14, 0.16, 0.97)), UP, vec2f(0.45, 0.26), 0.3);   // large dim card beside the camera: gives the gold a face
  return c;
}`;
const wallWGSL = /* wgsl */`
fn material(in: Frag, s: ptr<function, Surface>) {
  let p = in.world; let big = fbm(p * 1.1 + 4.0, 5); let mid = gnoised(p * 5.0); let run = gnoised(vec3f(p.x * 9.0 + 0.6 * mid.w, p.y * 1.3, p.z)); let fine = gnoised(p * 60.0); let ff = detailFade(in.footprint, 0.016);
  let worn = smoothstep(-0.1, 0.5, big + 0.3 * mid.w + 0.3 * run.w); (*s).albedo = mix(vec3f(0.030, 0.036, 0.042), vec3f(0.115, 0.125, 0.130), worn);
  (*s).roughness = 0.75; (*s).normal = bumpNormal(in.normal, mid.xyz * 0.03 + run.xyz * 0.012 + fine.xyz * 0.04 * ff);
}`;
const floorWGSL = /* wgsl */`
fn material(in: Frag, s: ptr<function, Surface>) {
  let p = vec3f(in.world.x, 0.0, in.world.z); let w = gnoised(p * 1.7 + 3.0); let cloud = fbm(p * 2.6, 5); let fine = gnoised(p * 90.0); let ff = detailFade(in.footprint, 0.011);
  let scuff = smoothstep(-0.1, 0.6, gnoise(p * 5.0) + 0.5 * gnoise(p * 21.0)); let dust = smoothstep(0.1, 0.6, gnoise(p * 340.0) + 0.6 * cloud) * detailFade(in.footprint, 0.003);
  (*s).albedo = mix(vec3f(0.010, 0.011, 0.012), vec3f(0.030, 0.031, 0.032), smoothstep(-0.35, 0.45, cloud)) + 0.03 * dust;
  (*s).roughness = 0.12 + 0.13 * scuff + 0.03 * fine.w * ff + 0.15 * dust; (*s).normal = bumpNormal(in.normal, vec3f(1.0, 0.0, 1.0) * (w.xyz * 0.0012 + fine.xyz * 0.002 * ff));
}`;

/** Haze: thick behind the subject where the shaft falls, thin in front of it, drifting in slow folds. */
export const hazeWGSL = /* wgsl */`fn fogDensity(p: vec3f, time: f32) -> f32 { let f = fbm(p * vec3f(2.2, 1.5, 2.2) + vec3f(0.05 * time, -0.03 * time, 0.0), 3); return clamp(1.0 + 1.7 * f, 0.15, 2.5) * mix(1.0, 0.12, smoothstep(-0.35, 0.25, p.z)); }`;

/** Quaternion of the rotation whose columns are x, y, z (orthonormal, right-handed). */
function basisQuat(x, y, z) { const w = Math.sqrt(Math.max(0, 1 + x[0] + y[1] + z[2])) / 2; if (w > 1e-3) return [(y[2] - z[1]) / (4 * w), (z[0] - x[2]) / (4 * w), (x[1] - y[0]) / (4 * w), w]; const q = [1 + x[0] - y[1] - z[2], 1 - x[0] + y[1] - z[2], 1 - x[0] - y[1] + z[2]].map((k) => Math.sqrt(Math.max(0, k)) / 2); return [q[0], Math.sign(x[1] + y[0]) * q[1], Math.sign(x[2] + z[0]) * q[2], 0]; }

export function buildStage(gpu, r) {
  const env = new Environment(gpu, { width: 1024, code: envWGSL }); r.setEnvironment(env); r.background = { color: [0.0015, 0.0018, 0.0024] };
  r.add({ mesh: shapes.plane({ size: [40, 40] }), material: r.material({ wgsl: floorWGSL }), reflect: false, castShadow: false });
  const Z = -2.6, wall = new Float32Array([-20, 0, Z, 20, 0, Z, 20, 6, Z, -20, 6, Z]);
  r.add({ mesh: { positions: wall, normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2, 0, 2, 3]) }, material: r.material({ wgsl: wallWGSL, cull: 'none' }), castShadow: false });
  const at = [0, 0.36, 0], key = { type: 'spot', position: [-1.7, 2.5, -2.0], target: at, color: [0.66, 0.83, 1], angle: 14, penumbra: 0.2, radius: 0.01, near: 0.35, far: 7, volumetric: 1 };
  // broken shutter in front of the lamp: its blades lie along the camera's usual line of sight, so the haze shows them as clean parallel shafts
  const beam = V.norm(V.sub(at, key.position)), n = V.norm(V.cross(beam, [0, 0, 1])), along = V.cross(n, beam), blades = [[-0.30, -0.098], [-0.082, -0.060], [-0.046, -0.030], [0.040, 0.054], [0.062, 0.082], [0.100, 0.30]];
  const rotation = basisQuat(n, along, V.cross(n, along)); r.add({ mesh: shapes.roundedBox({ size: [1, 1, 1], radius: 0.01, steps: 1 }), material: { albedo: [0.02, 0.02, 0.02] }, instances: blades.map(([a, b]) => ({ position: V.mad(V.mad(key.position, beam, 0.55), n, (a + b) / 2), rotation, scale: [b - a, 0.7, 0.004] })) });
  const fill = { type: 'spot', position: [-2.4, 1.3, 1.9], target: at, color: [0.86, 0.93, 1], angle: 15, penumbra: 0.9, radius: 0.22, near: 1.2, far: 6, volumetric: 0 };
  const scrape = { type: 'spot', position: [2.6, 3.1, -1.9], target: [0.7, 0.4, -2.6], color: [0.42, 0.60, 0.80], angle: 34, penumbra: 1, radius: 0.1, near: 0.3, far: 7, volumetric: 0, shadow: false };
  const core = { type: 'point', position: [0, 0.2, 0], color: [1, 0.46, 0.11], intensity: 0, radius: 0.02, near: 0.02, far: 4, volumetric: 1 }; // the heat of the metal
  r.lights = [key, fill, scrape, core]; return { env, key, fill, scrape, core, destroy() { env.destroy(); } };
}
