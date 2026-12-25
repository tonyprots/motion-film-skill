/**
 * solar-field.js: a line-tied coronal magnetic field and thousands of GPU-traced, inertial field lines.
 * Units: solar radii. The photosphere is the unit sphere. B = sum of sub-surface charges (potential field) + Biot-Savart of current segments.
 * Depends on core/gpu.js only.
 */
export const MAX_SEG = 64;
/** WGSL: struct-free field evaluation. Needs `charges: array<vec4f>` (xyz, q) and a uniform `cur` made by currentUniforms(). */
export const fieldWGSL = /* wgsl */`
fn chargeField(p: vec3f) -> vec3f { var b = vec3f(0.0); for (var i = 0u; i < arrayLength(&charges); i++) { let c = charges[i]; let r = p - c.xyz; let l2 = dot(r, r) + 1e-6; b += c.w * r * inverseSqrt(l2) / l2; } return b; }
fn currentField(p: vec3f) -> vec3f { var b = vec3f(0.0); for (var i = 0u; i < cur.count; i++) { let m = cur.mid[i]; let r = p - m.xyz; let l2 = dot(r, r) + m.w * m.w; b += cross(cur.dl[i].xyz, r) * inverseSqrt(l2) / l2; } return b * cur.current; }
fn coronalField(p: vec3f) -> vec3f { return chargeField(p) + currentField(p); }
`;
export const currentUniforms = (gpu) => gpu.uniforms('Currents', { mid: `vec4f[${MAX_SEG}]`, dl: `vec4f[${MAX_SEG}]`, current: 'f32', count: 'u32' }, { count: 0 });
/** CPU twin of chargeField, for the rope's equation of motion. */
export function chargeField(charges, p) { const b = [0, 0, 0]; for (let i = 0; i < charges.length; i += 4) { const x = p[0] - charges[i], y = p[1] - charges[i + 1], z = p[2] - charges[i + 2], k = charges[i + 3] / (x * x + y * y + z * z + 1e-6) ** 1.5; b[0] += k * x; b[1] += k * y; b[2] += k * z; } return b; }

/** Tangent-plane offset (x along, z across) around a unit normal, returned on the sphere of the given radius. */
export function onSphere(n, x, z, radius = 1) {
  const a = Math.abs(n[1]) > 0.999 ? [1, 0, 0] : (() => { const l = Math.hypot(n[2], n[0]); return [n[2] / l, 0, -n[0] / l]; })();
  const b = [a[1] * n[2] - a[2] * n[1], a[2] * n[0] - a[0] * n[2], a[0] * n[1] - a[1] * n[0]]; const v = n.map((c, i) => c + a[i] * x + b[i] * z), l = Math.hypot(...v); return v.map((c) => c / l * radius);
}
/**
 * Magnetogram: a main bipolar region at the north pole (0,1,0), with its polarity inversion line along x, plus satellite regions.
 * Returns { charges: Float32Array(xyzq) } with zero net flux.
 */
const SATELLITES = [[0.72, 0.55, 0.42], [0.12, 0.42, 0.9], [-0.72, 0.5, 0.48], [0.88, 0.28, -0.38], [0.62, -0.12, 0.78], [-0.12, -0.45, 0.88], [-0.3, 0.2, -0.93], [-0.68, -0.25, 0.69]];
export function makeMagnetogram(rng, { satellites = SATELLITES } = {}) {
  const c = [], add = (n, x, z, depth, q) => c.push([...onSphere(n, x, z, 1 - depth), q]), Y = [0, 1, 0];
  add(Y, 0.125, 0.062, 0.03, 1.0); add(Y, -0.125, -0.066, 0.034, -1.05); add(Y, 0.05, -0.085, 0.024, -0.42); add(Y, -0.06, 0.088, 0.024, 0.46);
  for (let i = 0; i < 17; i++) for (const s of [1, -1]) add(Y, rng.range(-0.2, 0.2) + s * 0.03, s * (0.042 + 0.085 * rng()), rng.range(0.012, 0.024), s * rng.range(0.06, 0.24));
  for (const dir of satellites) {
    const n = dir.map((v) => v / Math.hypot(...dir));
    const tilt = rng.range(-0.5, 0.5), sep = rng.range(0.035, 0.08), str = rng.range(0.3, 0.8);
    for (let i = 0; i < 4; i++) for (const s of [1, -1]) { const x = s * sep + rng.gauss() * 0.022, z = rng.gauss() * 0.03; add(n, x * Math.cos(tilt) - z * Math.sin(tilt), x * Math.sin(tilt) + z * Math.cos(tilt), rng.range(0.016, 0.034), s * str * rng.range(0.2, 0.9)); }
  }
  const net = c.reduce((s, q) => s + q[3], 0); for (const q of c) q[3] -= net / c.length; return { charges: new Float32Array(c.flat()), mainCount: 38 };
}

/** Points per line. */
export const P = 80;
const shader = (L) => /* wgsl */`
#include <noise>
${L.U.wgsl} ${L.currents.wgsl}
@group(0) @binding(0) var<uniform> u: Lines;
@group(0) @binding(1) var<uniform> cur: Currents;
@group(0) @binding(2) var<storage, read> charges: array<vec4f>;
@group(0) @binding(3) var<storage, read> seeds: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> goal: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> pos: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> vel: array<vec4f>;
@group(0) @binding(7) var<storage, read_write> state: array<vec4f>; // heat, length, cooling clock, closed
${fieldWGSL}
const P = ${P}u; const T = 224u;
var<private> path: array<vec4f, T>;
@compute @workgroup_size(32) fn trace(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x; if (k >= u.traced) { return; } let line = u.first + k; var p = seeds[k].xyz; let sgn = select(-1.0, 1.0, dot(coronalField(p), p) > 0.0);
  path[0] = vec4f(p, 0.0); var n = 1u; var s = 0.0; var closed = 0.0;
  for (; n < T; n++) {
    let h = max(length(p) - 1.0, 0.0); let ds = min(0.003 + 0.085 * h, 0.12); let a = sgn * normalize(coronalField(p)); let q = p + ds * sgn * normalize(coronalField(p + a * ds * 0.5));
    let r1 = length(q); if (r1 < 1.0 && n > 1u) { let f = clamp(h / max(h + 1.0 - r1, 1e-6), 0.0, 1.0); path[n] = vec4f(mix(p, q, f), s + ds * f); s += ds * f; n++; closed = 1.0; break; }
    s += ds; p = q; path[n] = vec4f(p, s); if (r1 > u.rmax) { n++; break; }
  }
  n = min(n, T); let L = max(s, 1e-4); var j = 0u; let st = state[line];
  for (var i = 0u; i < P; i++) {
    let x = f32(i) / f32(P - 1u); let w = L * select(x * x, mix(x, x * x * (3.0 - 2.0 * x), 0.7), closed > 0.5);
    while (j + 2u < n && path[j + 1u].w < w) { j++; } let a = path[j]; let b = path[min(j + 1u, n - 1u)]; var q = mix(a.xyz, b.xyz, clamp((w - a.w) / max(b.w - a.w, 1e-7), 0.0, 1.0));
    // photospheric shuffling launches Alfven waves: a gentle, height-weighted sway
    let hh = length(q) - 1.0; q += u.sway * hh * curl(q * 3.0 + vec3f(0.0, u.time * 0.22, seeds[k].w * 0.35)); goal[line * P + i] = vec4f(q, w);
  }
  // A line that suddenly shortens has reconnected below the rope: it is heated, then cools
  let jump = L < 0.72 * st.y && u.reset < 0.5; var heat = st.x * exp(-u.dt / u.cooling); if (jump) { heat = max(heat, 0.35 + 0.65 * smoothstep(0.1, 0.5, st.y - L)); }
  state[line] = vec4f(heat, select(mix(st.y, L, 1.0 - exp(-u.dt * 6.0)), L, jump || u.reset > 0.5), select(select(st.z + u.dt, 0.0, jump), 100.0, u.reset > 0.5), closed);
}
// Inertial relaxation towards the traced field: reconnected loops snap back and ring, like real kink oscillations
@compute @workgroup_size(64) fn relax(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x + id.y * 64u * 1024u; if (i >= u.traced * P) { return; } let k = u.first * P + i; let g = goal[k];
  if (u.reset > 0.5) { pos[k] = g; vel[k] = vec4f(0.0); return; }
  let L = state[k / P].y; let w = clamp(u.tension / (0.12 + L), 0.8, 12.0); var v = vel[k].xyz; let x = pos[k].xyz; let e = f32(i % P);
  v = (v + (g.xyz - x) * w * w * u.dt) / (1.0 + 2.0 * 0.34 * w * u.dt + w * w * u.dt * u.dt); var q = x + v * u.dt; if (e < 0.5) { q = g.xyz; v = vec3f(0.0); }
  pos[k] = vec4f(q, g.w); vel[k] = vec4f(v, 0.0);
}`;
/** Field-line bundle. `first` line slots are reserved for lines written by someone else (e.g. a flux rope). */
export class FieldLines {
  constructor(gpu, { charges, seeds, first = 0 }) {
    this.gpu = gpu; this.traced = seeds.length / 4; this.first = first; this.count = first + this.traced; this.currents = currentUniforms(gpu);
    this.U = gpu.uniforms('Lines', { time: 'f32', dt: 'f32', rmax: 'f32', sway: 'f32', cooling: 'f32', tension: 'f32', reset: 'f32', first: 'u32', traced: 'u32' }, { rmax: 4.5, sway: 0.035, cooling: 2.2, tension: 1.5, first, traced: this.traced });
    this.charges = gpu.buffer(charges); this.seeds = gpu.buffer(seeds); const n = this.count * P * 16; this.goal = gpu.buffer(n); this.pos = gpu.buffer(n); this.vel = gpu.buffer(n); this.state = gpu.buffer(this.count * 16);
    const code = shader(this); this.kt = gpu.kernel({ code, entry: 'trace', label: 'line-trace' }); this.kr = gpu.kernel({ code, entry: 'relax', label: 'line-relax' }); this.reset = true;
  }
  /** Advance by dt. `segments`: { mid, dl, count, current } from FluxRope.segments(). */
  step(dt, time, segments, opts = {}) {
    if (segments) this.currents.set(segments); this.U.set({ ...opts, dt, time, reset: this.reset }); this.reset = false;
    const b = { u: this.U, cur: this.currents, charges: this.charges, seeds: this.seeds, goal: this.goal, pos: this.pos, vel: this.vel, state: this.state };
    this.kt.over(b, this.traced); const g = Math.ceil(this.traced * P / 64); this.kr.run(b, Math.min(1024, g), Math.ceil(g / 1024));
  }
  destroy() { for (const b of [this.charges, this.seeds, this.goal, this.pos, this.vel, this.state, this.U, this.currents]) b.destroy(); }
}
