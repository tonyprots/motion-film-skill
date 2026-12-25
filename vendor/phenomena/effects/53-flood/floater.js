import { liquidCommon } from '../../lib/liquid/index.js';

/**
 * A rigid prop made of boxes that a lib/liquid flow can lift, tumble and carry (one-way coupling: buoyancy, drag and contact at sample points).
 * `boxes`: [[cx,cy,cz, hx,hy,hz], ...] in the prop's frame, origin near its centre of mass. The state lives in one small GPU buffer.
 */
export class Floater {
  constructor(gpu, liquid, { boxes, position, yaw = 0, density = 0.55, drag = 9, gyration = 0.34 }) {
    Object.assign(this, { gpu, liquid }); this.state = gpu.buffer(new Float32Array([...position, 0, 0, 0, 0, 0, 0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2), 0, 0, 0, 0]));
    const f = (x) => Number(x).toFixed(4), pts = boxes.flatMap((b) => [-1, 1].map((s) => { const k = [0, 1, 2].sort((i, j) => b[3 + j] - b[3 + i])[0], p = b.slice(0, 3); p[k] += s * b[3 + k]; return p; })); this.radius = Math.max(...pts.map((p) => Math.hypot(...p))) + 0.05;
    this.kernel = gpu.kernel({ label: 'floater', code: /* wgsl */`${liquidCommon(liquid.U, liquid.solidWGSL)}
struct Body { p: vec4f, v: vec4f, q: vec4f, w: vec4f }
@group(0) @binding(1) var<storage, read_write> B: Body;
@group(0) @binding(2) var<storage, read> C: array<vec2f>;
@group(0) @binding(3) var<storage, read> Vg: array<vec4f>;
const PT = array<vec3f, ${pts.length}>(${pts.map((p) => `vec3f(${p.map(f).join(', ')})`).join(', ')});
fn rot(q: vec4f, v: vec3f) -> vec3f { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
@compute @workgroup_size(1) fn main() { var a = vec3f(0.0); var tq = vec3f(0.0); let n = ${f(pts.length)}; let dt = L.dt; let hi = L.origin + vec3f(L.dims) * L.h;
  for (var i = 0; i < ${pts.length}; i++) { let r = rot(B.q, PT[i]); let x = B.p.xyz + r; let vp = B.v.xyz + cross(B.w.xyz, r); var g = L.gravity; if (all(x > L.lo) && all(x < hi - L.h)) { let c = cidx(vec3u(gridPos(x))); let s = clamp(C[c].x, 0.0, 1.0); g += s * (-L.gravity * ${f(1 / density)} + ${f(drag)} * (Vg[c].xyz - vp)); }
    let d = allSDF(x, L.time) - 0.022; if (d < 0.0) { let nn = allNormal(x, L.time, 0.02); let vn = dot(vp, nn); g += nn * (-d * 900.0 - min(vn, 0.0) * 40.0); g -= (vp - nn * vn) * 6.0; } a += g; tq += cross(r, g); }
  B.v = vec4f((B.v.xyz + a / n * dt), 0.0); B.w = vec4f((B.w.xyz + tq / (n * ${f(gyration ** 2)}) * dt) * exp(-1.2 * dt), 0.0); let sp = length(B.w.xyz); B.w *= min(1.0, 9.0 / max(sp, 1e-5)); B.p += B.v * dt; let w = B.w.xyz; let q = B.q; B.q = normalize(q + 0.5 * dt * vec4f(w * q.w + cross(w, q.xyz), -dot(w, q.xyz))); }` });
    this.wgsl = /* wgsl */`
struct FloatBody { p: vec4f, v: vec4f, q: vec4f, w: vec4f }
@group(0) @binding(40) var<storage, read> fBody: FloatBody;
const FBOX = array<array<vec3f, 2>, ${boxes.length}>(${boxes.map((b) => `array<vec3f, 2>(vec3f(${b.slice(0, 3).map(f).join(', ')}), vec3f(${b.slice(3).map(f).join(', ')}))`).join(', ')});
fn fRot(q: vec4f, v: vec3f) -> vec3f { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
// Ray against the prop: x = distance (or -1), yzw = world normal. lag = seconds before the latest solver step.
fn floaterHit(o: vec3f, d: vec3f, lag: f32) -> vec4f { let c = fBody.p.xyz - fBody.v.xyz * lag; let oc = o - c; let b = dot(oc, d); let m = oc - b * d; if (dot(m, m) > ${f(this.radius ** 2)}) { return vec4f(-1.0); } let w = fBody.w.xyz * -lag; let q0 = fBody.q; let q = normalize(q0 + 0.5 * vec4f(w * q0.w + cross(w, q0.xyz), -dot(w, q0.xyz))); let qi = vec4f(-q.xyz, q.w); let lo = fRot(qi, oc); let ld = fRot(qi, d);
  var t = 1e9; var n = vec3f(0.0); for (var i = 0; i < ${boxes.length}; i++) { let h = hitBox(lo - FBOX[i][0], ld, -FBOX[i][1], FBOX[i][1]); if (h.x < h.y && h.x > 1e-3 && h.x < t) { t = h.x; let e = (lo + ld * t - FBOX[i][0]) / FBOX[i][1]; let k = abs(e); n = select(select(vec3f(0.0, 0.0, sign(e.z)), vec3f(sign(e.x), 0.0, 0.0), k.x > k.z), vec3f(0.0, sign(e.y), 0.0), k.y > max(k.x, k.z)); } } if (t > 1e8) { return vec4f(-1.0); } return vec4f(t, fRot(q, n)); }
`;
  }
  /** Extra bindings for shaders that include `.wgsl`. */
  get bindings() { return { fBody: this.state }; }
  /** Call once after every liquid.step(). */
  step() { const s = this.liquid; this.kernel.run({ L: s.U, B: this.state, C: s.C, Vg: s.Vb[0] }); }
  destroy() { this.state.destroy(); }
}

/** A plain wooden chair, origin at its centre of mass (0.42 m above its feet). */
export const CHAIR = [[0, 0.03, 0, 0.22, 0.018, 0.22], ...[-1, 1].flatMap((s) => [[-0.195, 0.05 - 0.0, 0.195 * s, 0.019, 0.47, 0.019], [0.195, -0.2, 0.195 * s, 0.019, 0.22, 0.019], [0, -0.22, 0.195 * s, 0.18, 0.011, 0.011]]), [-0.195, 0.46, 0, 0.013, 0.05, 0.19], [-0.195, 0.29, 0, 0.012, 0.03, 0.19], [0, -0.17, 0, 0.011, 0.011, 0.19]];
