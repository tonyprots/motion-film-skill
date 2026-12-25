/**
 * flow.js — chaotic flows carrying silk. Every thread is a material line: points that share one trajectory of an ODE, a fixed time apart, all advected by it.
 * Threads come in ribbons (neighbours start a hair apart), so the stretching and folding of the attractor itself opens, creases and layers the sheets.
 * With a second system the same threads also live on another attractor; a morph sends a wave along each thread that carries it over, so it unspools from one form while it weaves the other.
 */
/** Each system: ODE in its own coordinates, centre `c`, `scale` to a world radius of about 10, `rate` = ODE time per unit of flow time (1 unit is about one orbit). */
export const SYSTEMS = {
  lorenz: { c: [0, 0, 25], scale: 0.42, rate: 0.62, seed: [1, 1, 20], code: 'return vec3f(10.0 * (p.y - p.x), p.x * (28.0 - p.z) - p.y, p.x * p.y - 2.6667 * p.z);' },
  halvorsen: { c: [-3, -3, -3], scale: 0.95, rate: 1.05, seed: [-1, -2, 0], code: 'let a = 1.52; return -a * p - 4.0 * p.yzx - 4.0 * p.zxy - p.yzx * p.yzx;' },
  aizawa: { c: [0, 0, 0.65], scale: 6.2, rate: 1.8, seed: [0.1, 0, 0], code: 'return vec3f((p.z - 0.7) * p.x - 3.5 * p.y, 3.5 * p.x + (p.z - 0.7) * p.y, 0.6 + 0.95 * p.z - p.z * p.z * p.z / 3.0 - dot(p.xy, p.xy) * (1.0 + 0.25 * p.z) + 0.1 * p.z * p.x * p.x * p.x);' },
  thomas: { c: [0, 0, 0], scale: 2.3, rate: 9, seed: [1, 0.3, 0], code: 'return sin(p.yzx) - 0.19 * p;' },
  dadras: { c: [0, 0, 0], scale: 0.95, rate: 1.3, seed: [1, 1, 0], code: 'return vec3f(p.y - 3.0 * p.x + 2.7 * p.y * p.z, 1.7 * p.y - p.x * p.z + p.z, 2.0 * p.x * p.y - 9.0 * p.z);' },
};
const v3 = (a) => `vec3f(${a.map((x) => x.toFixed(5)).join(', ')})`;
export class SilkFlow {
  /** @param {object} o { from, to: system names, ribbons, threads (per ribbon), points (per thread), spacing (flow time between points), width (initial ribbon width, world units), twist (radians swirled while crossing), bulge (outward detour of the crossing threads), seed } */
  constructor(gpu, { from = 'lorenz', to = null, ribbons = 64, threads = 64, points = 1024, spacing = 1 / 110, width = 0.02, twist = 1.4, bulge = 5, seed = 1 }) {
    Object.assign(this, { gpu, ribbons, threads, points, spacing }); this.lines = ribbons * threads; this.count = this.lines * points; this.pos = gpu.buffer(this.count * 16, { label: 'silk-pos' });
    this.U = gpu.uniforms('FlowU', { lines: 'u32', points: 'u32', threads: 'u32', steps: 'u32', dt: 'f32', morph: 'f32', spacing: 'f32', width: 'f32', twist: 'f32', bulge: 'f32', seed: 'u32' }, { lines: this.lines, points, threads, spacing, width, twist, bulge, seed });
    this.forms = [from, ...(to && to !== from ? [to] : [])].map((n, k) => this._form(SYSTEMS[n], k));
    const two = this.forms.length > 1;
    this.kPose = gpu.kernel({ label: 'silk-pose', code: /* wgsl */`#include <hash>\n${this.U.wgsl}
@group(0) @binding(0) var<uniform> u: FlowU; @group(0) @binding(1) var<storage, read_write> pos: array<vec4f>; @group(0) @binding(2) var<storage, read> a: array<vec4f>; ${two ? '@group(0) @binding(3) var<storage, read> b: array<vec4f>;' : ''}
${this.forms.map((f, k) => f.wgsl(k)).join('')}
fn turn(p: vec3f, a: f32) -> vec3f { let c = cos(a); let s = sin(a); return vec3f(c * p.x + s * p.z, p.y, c * p.z - s * p.x); }
// share of the way from the first form to the second: a wave along the thread, ribbons set off one after another
fn cross01(line: u32, k: u32) -> f32 { let r = line / u.threads; let phase = 0.7 * f32(k) / f32(u.points) + 0.3 * hash11(r * 17u + 3u); let x = clamp((u.morph * 1.45 - phase) / 0.45, 0.0, 1.0); return x * x * x * (x * (x * 6.0 - 15.0) + 10.0); }
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) g: vec3u) { if (g.x >= u.points || g.y >= u.lines) { return; } let i = g.y * u.points + g.x; ${two ? `let w = cross01(g.y, g.x); var p: vec3f; let air = sin(3.14159265 * w);
  if (w <= 0.0) { p = advect0(a[i].xyz, u.dt); } else if (w >= 1.0) { p = advect1(b[i].xyz, u.dt); } else { p = mix(turn(advect0(a[i].xyz, u.dt), u.twist * w), turn(advect1(b[i].xyz, u.dt), u.twist * (w - 1.0)), w); let o = vec3f(p.x, 0.0, p.z); p += (o / (length(o) + 3.0) + vec3f(0.0, 0.5, 0.0)) * u.bulge * air; }` : 'let p = advect0(a[i].xyz, u.dt); let air = 0.0;'} pos[i] = vec4f(p, air); }` });
  }
  _form(S, index) {
    const { gpu, U } = this, state = gpu.buffer(this.count * 16, { label: 'silk-state' + index });
    // flowN: world velocity per unit of flow time; advectN: one RK4 step
    const wgsl = (k) => `fn ode${k}(p: vec3f) -> vec3f { ${S.code} }
fn flow${k}(x: vec3f) -> vec3f { return ode${k}(x.xzy * ${(1 / S.scale).toFixed(6)} + ${v3(S.c)}).xzy * ${(S.scale * S.rate).toFixed(6)}; }
fn advect${k}(p: vec3f, h: f32) -> vec3f { let a = flow${k}(p); let b = flow${k}(p + a * h * 0.5); let c = flow${k}(p + b * h * 0.5); let d = flow${k}(p + c * h); return p + (a + 2.0 * b + 2.0 * c + d) * h / 6.0; }\n`;
    const head = `#include <hash>\n${U.wgsl}${wgsl(0)}@group(0) @binding(0) var<uniform> u: FlowU; @group(0) @binding(1) var<storage, read_write> state: array<vec4f>;`;
    const seed = gpu.kernel({ label: 'silk-seed', code: head + /* wgsl */`
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) { let l = g.x; if (l >= u.lines) { return; } let r = l / u.threads + u.seed * 977u; let s = f32(l % u.threads) / f32(max(u.threads - 1u, 1u)) - 0.5;
  var p = ((${v3(S.seed)} - ${v3(S.c)}) * ${S.scale.toFixed(5)}).xzy + (vec3f(hash11(r * 5u), hash11(r * 5u + 1u), hash11(r * 5u + 2u)) - 0.5) * 1.5;
  let h = 1.0 / 160.0; let warm = 2400u + u32(hash11(r * 5u + 3u) * 900.0); for (var i = 0u; i < warm; i++) { p = advect0(p, h); }
  let v = flow0(p); let a = normalize(cross(v, vec3f(0.31, 0.77, 0.55))); let b = normalize(cross(v, a)); let ang = 6.2831853 * hash11(r * 5u + 4u); p += (a * cos(ang) + b * sin(ang)) * s * u.width * (0.35 + 1.6 * hash11(r * 7u + 9u)); for (var i = 0u; i < 110u; i++) { p = advect0(p, h); }
  for (var i = 0u; i < u.points; i++) { state[l * u.points + i] = vec4f(p, 1.0); p = advect0(p, u.spacing); } }` });
    const step = gpu.kernel({ label: 'silk-step', code: head + /* wgsl */`
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) g: vec3u) { if (g.x >= u.points || g.y >= u.lines) { return; } let i = g.y * u.points + g.x; var p = state[i].xyz; for (var k = 0u; k < u.steps; k++) { p = advect0(p, u.dt); } state[i] = vec4f(p, 1.0); }` });
    return { state, wgsl, seed, step, binds: { u: U, state } };
  }
  async init() { for (const f of this.forms) { f.seed.over(f.binds, this.lines); await this.gpu.sync(); } }
  /** Advance by h units of flow time. */
  step(h) { const steps = Math.max(1, Math.ceil(h / 0.011)); this.U.set({ dt: h / steps, steps }); for (const f of this.forms) f.step.over(f.binds, this.points, this.lines); }
  /** Write `pos` (xyz, w = 0..1 how far a point is in mid-flight between the forms): the state carried on by a leftover time h (smooth at any slow-motion rate), at `morph` 0..1 between the two forms. */
  pose(h, morph = 0) { this.U.set({ dt: h, morph }); this.kPose.over({ u: this.U, pos: this.pos, a: this.forms[0].state, b: this.forms[1]?.state }, this.points, this.lines); }
  destroy() { this.pos.destroy(); this.forms.forEach((f) => f.state.destroy()); this.U.destroy(); }
}
