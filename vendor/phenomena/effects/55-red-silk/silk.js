/**
 * silk.js: a satin sheet carried by a gusting air stream (lib/xpbd) and its woven look (a lib/raster material).
 * Scene independent: give it colliders, a start frame and a wind, draw `silk.mesh` with `satin(...)`.
 */
import { Model, Solver } from '../../lib/xpbd/index.js';
import { V } from '../../core/math.js';

/** Wind: a steady stream plus eddies that travel with it. All values can change while it runs. */
const WIND = /* wgsl */`
@group(1) @binding(0) var<uniform> air: Air;
fn silkWind(p: vec3f, t: f32) -> vec3f {
  let q = p - air.stream * t; let big = vec3f(gnoise(q * air.scale), gnoise(q.yzx * air.scale + 17.0), gnoise(q.zxy * air.scale + 41.0));
  let small = vec3f(gnoise(q * air.scale * 2.7 + 5.0), gnoise(q.yzx * air.scale * 2.7 + 29.0), gnoise(q.zxy * air.scale * 2.7 + 63.0));
  return air.stream * air.gust + (big + 0.45 * small) * air.eddies;
}`;

/** Adhesion: pulls along the distance gradient, fading out `reach` metres from the surface. */
const CLING = (reach) => /* wgsl */`if (air.cling <= 0.0) { return vec3f(0.0); } let d = clingD(p); if (d > ${reach.toFixed(4)} || d < -0.01) { return vec3f(0.0); } let e = 0.002; let k = vec2f(1.0, -1.0);
  let g = k.xyy * clingD(p + k.xyy * e) + k.yyx * clingD(p + k.yyx * e) + k.yxy * clingD(p + k.yxy * e) + k.xxx * clingD(p + k.xxx * e); return -normalize(g + 1e-9) * air.cling * (1.0 - max(d, 0.0) / ${reach.toFixed(4)});`;

/**
 * o: { width, height, nu, nv, density, bend, friction, substep, colliders,
 *      center, right, up,                 start frame: the sheet hangs across `right` (material u) and `up` (material v)
 *      folds: { angle, count, skew },     isometric pleats of the start pose: steepest slope (rad), number across the width
 *      wind: { stream, gust, eddies, scale }, velocity,
 *      stretch: N/m or omitted for an inextensible weave,
 *      cling: { sdf: 'WGSL distance to the body in world space, p', wgsl, reach } }   wet-silk adhesion, strength set by setWind({ cling }) in m/s^2 }
 */
export class Silk {
  constructor(gpu, o) {
    const { width: W, height: H, nu, nv } = o, right = V.norm(o.right), up = V.norm(o.up), out = V.cross(right, up), f = { angle: 0.7, count: 5, skew: 0.5, ...o.folds };
    this.gpu = gpu; const dx = W / (nu - 1), dy = H / (nv - 1);
    // Pleats keep every length: walk along the thread with a varying slope, so the sheet starts without stored strain.
    const P = [[0, 0]], N = (nu - 1) * 4; for (let i = 0; i < N; i++) { const s = (i + 0.5) / N, a = f.angle * Math.sin(6.2831853 * f.count * s + 1.7 * Math.sin(5.1 * s + 0.6)) * (0.65 + 0.35 * Math.sin(9.7 * s + 2)); P.push([P[i][0] + (Math.cos(a) * W) / N, P[i][1] + (Math.sin(a) * W) / N]); }
    const mid = P[N][0] / 2, drift = P[N][1] / N;
    const m = new Model(); this.body = m.cloth({ nu, nv, width: W, height: H, density: o.density, bendStiffness: o.bend, shearStiffness: 10, tethers: nu > 300 ? [4, 16] : [4, 12], thickness: o.thickness ?? 0.004, selfThickness: 0.88 * Math.min(dx, dy), selfFriction: 0.12, friction: o.friction, damping: 0.12, settle: 0, drag: o.drag ?? 1.15, ...(o.stretch ? { stretchStiffness: o.stretch, tethers: [] } : {}), tangentDrag: 0.03, smooth: 0.6,
      place: (u, v) => { const i = Math.round(u * N), x = P[i][0] - mid, z = P[i][1] - drift * i, y = (v - 0.5) * H; return V.add(o.center, V.add(V.add(V.mul(right, x + f.skew * y), V.mul(up, y * Math.sqrt(1 - Math.min(0.9, f.skew * f.skew)))), V.mul(out, z))); } });
    this.air = gpu.uniforms('Air', { stream: 'vec3f', gust: 'f32', eddies: 'f32', scale: 'f32', cling: 'f32' }); const cl = o.cling; this.setWind({ gust: 1, eddies: 1, scale: 1.4, cling: 0, ...o.wind });
    this.solver = new Solver(gpu, m, { colliders: o.colliders, substep: o.substep, maxSpeed: 25, smoothing: 2, hooks: { wind: 'return silkWind(p, time);', wgsl: `${this.air.wgsl}${WIND}${cl ? `\n${cl.wgsl}\nfn clingD(p: vec3f) -> f32 { ${cl.sdf} }` : ''}`, ...(cl ? { force: CLING(cl.reach ?? 0.03) } : {}), binds: { air: () => this.air.binding ?? this.air } } });
    if (o.velocity) { const v = new Float32Array(this.body.count * 4); for (let i = 0; i < v.length; i += 4) v.set(o.velocity, i); gpu.write(this.solver.velocity, v); }
    const s = this.solver; this.mesh = { positions: s.position, normals: s.normal, uvs: s.uv, indices: s.index, layout: 'vec4', count: this.body.indexCount };
  }
  setWind(w) { this.air.set(w); }
  advance(dt) { return this.solver.advance(dt); }
  dispose() { this.solver.dispose(); this.air.destroy(); }
}

/**
 * Satin: long floating warp threads mirror the light in a tight lobe across the thread and a wide one along it; the dye colours what enters the fibre.
 * uniforms: size (metres of the sheet in u and v), weave (depth of the thread relief).
 */
export const satin = ({ width, height, color = [0.44, 0.0045, 0.017], roughness = 0.36, weave = 1 } = {}) => ({
  albedo: color, roughness, metallic: 0.78, sheen: [0.06, 0.006, 0.006], sheenRoughness: 0.35, translucency: [0.12, 0.0015, 0.005], scatterDistance: 0.02, anisotropy: 0.5, doubleSided: true,
  uniforms: { size: ['vec2f', [width, height]], weave: ['f32', weave] },
  wgsl: /* wgsl */`
fn material(in: Frag, s: ptr<function, Surface>) {
  let dx = dpdx(in.world); let dy = dpdy(in.world); let ux = dpdx(in.uv); let uy = dpdy(in.uv); let det = ux.x * uy.y - uy.x * ux.y;
  var T = (dx * uy.y - dy * ux.y) * sign(det); if (dot(T, T) < 1e-18) { T = cross(in.normal, vec3f(0.31, 0.2, 0.93)); }
  T = normalize(T - in.normal * dot(T, in.normal)); let B = cross(in.normal, T); (*s).tangent = T; let w = in.uv * mat.size; let px = in.footprint;
  // yarn relief: ribs of the warp, broken by the satin binding points, plus slubs (threads that are thicker for a few centimetres)
  let pitch = 0.00055; let row = w.y / pitch; let id = floor(row); let rib = cos(6.2831853 * row); let fr = detailFade(px, pitch * 2.2);
  let bind = w.x / (pitch * 5.0) + id * 0.4; let knot = exp(-pow((fract(bind) - 0.5) * 5.5, 2.0));
  let slub = gnoise(vec3f(w.x * 26.0, w.y * 900.0, 1.0)) * detailFade(px, 0.0016); let run = gnoise(vec3f(w.x * 7.0, w.y * 170.0, 4.0)) * detailFade(px, 0.008); let cloud = gnoise(vec3f(w * 5.0, 9.0));
  let slope = sin(6.2831853 * row) * 0.30 * fr * (1.0 - 0.6 * knot) + slub * 0.07 + run * 0.035;
  (*s).normal = normalize(in.normal + (B * slope + T * (knot * (fract(bind) - 0.5) * 0.5 * fr)) * mat.weave);
  (*s).albedo *= (1.0 + 0.10 * run + 0.07 * slub + 0.05 * cloud) * mix(1.0, 0.80 + 0.20 * rib, fr * mat.weave) * mix(1.0, 1.0 - 0.35 * knot, fr * mat.weave);
  (*s).roughness *= 1.0 + 0.10 * cloud + 0.10 * run;
  if (!in.front) { (*s).roughness = min((*s).roughness * 1.5, 0.75); (*s).metallic *= 0.7; (*s).anisotropy *= 0.4; } // the back of satin is matt
}` });
