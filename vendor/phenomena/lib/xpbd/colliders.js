/** lib/xpbd/colliders.js: rigidly moving signed distance colliders, with sub-step interpolated motion and friction. */
const BODY = {
  sphere: 'return length(p) - s.x;',
  plane: 'return p.y;', // half space below local y = 0
  box: 'let q = abs(p) - s.xyz + s.w; return length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0) - s.w;', // half extents, w = edge radius
  capsule: 'var q = p; q.y -= clamp(q.y, -s.y, s.y); return length(q) - s.x;', // x radius, y half length of the axis
  cylinder: 'let d = vec2f(length(p.xz) - s.x, abs(p.y) - s.y) + s.w; return min(max(d.x, d.y), 0.0) + length(max(d, vec2f(0.0))) - s.w;', // x radius, y half height, w edge radius
  torus: 'return length(vec2f(length(p.xz) - s.x, p.y)) - s.y;', // x major, y minor radius
};
export class Colliders {
  constructor() { this.list = []; this.wgsl = ''; this.binds = {}; }
  /**
   * add({ type, size, position, rotation, friction, offset, enabled }) or add({ sdf: 'return ...;' , size, ... }).
   * `sdf` is a WGSL function body: fn(p: vec3f local, s: vec4f size, time: f32) -> f32.
   */
  add({ type, sdf, size = [0, 0, 0, 0], position = [0, 0, 0], rotation = [0, 0, 0, 1], friction = 1, offset = 0, enabled = true }) {
    const body = sdf || BODY[type]; if (!body) throw new Error(`xpbd: unknown collider "${type}"`); size = [].concat(size);
    const c = { body, size: [...size, 0, 0, 0, 0].slice(0, 4), position: [...position], rotation: [...rotation], friction, offset, enabled, p0: [...position], q0: [...rotation], index: this.list.length,
      /** Move: motion is interpolated over the next advance(). {teleport:true} jumps without imparting velocity. */
      set(o) { for (const k of ['position', 'rotation', 'friction', 'offset', 'enabled']) if (o[k] !== undefined) this[k] = k === 'position' || k === 'rotation' ? Array.from(o[k]) : o[k]; if (o.size) this.size = [...[].concat(o.size), 0, 0, 0, 0].slice(0, 4); if (o.teleport) { this.p0 = this.position; this.q0 = this.rotation; } return this; } };
    this.list.push(c); return c;
  }
  sphere(position, radius, o) { return this.add({ type: 'sphere', position, size: [radius], ...o }); }
  plane(y = 0, o) { return this.add({ type: 'plane', position: [0, y, 0], ...o }); }
  box(position, half, o = {}) { return this.add({ type: 'box', position, size: [...half, o.radius ?? 0.002], ...o }); }
  capsule(position, radius, half, o) { return this.add({ type: 'capsule', position, size: [radius, half], ...o }); }
  cylinder(position, radius, half, o = {}) { return this.add({ type: 'cylinder', position, size: [radius, half, 0, o.radius ?? 0.002], ...o }); }
  torus(position, major, minor, o) { return this.add({ type: 'torus', position, size: [major, minor], ...o }); }
  /** Extra module scope WGSL (functions, @group(1) bindings) available to custom `sdf` bodies. */
  extra(wgsl, binds = {}) { this.wgsl += wgsl + '\n'; Object.assign(this.binds, binds); return this; }

  get stride() { return 6; }
  pack() { const o = new Float32Array(Math.max(1, this.list.length) * 24); this.list.forEach((c, i) => { let q0 = c.q0; if (c.rotation.reduce((s, x, k) => s + x * q0[k], 0) < 0) q0 = q0.map((x) => -x); o.set([...c.p0, 0, ...q0, ...c.position, 0, ...c.rotation, ...c.size, c.friction, c.offset, c.enabled ? 1 : 0, 0], i * 24); }); return o; }
  /** The simulation has covered the fraction f of the way to the targets (f < 1 when dt is not a whole number of sub-steps). */
  commit(f = 1) {
    for (const c of this.list) { if (f >= 1) { c.p0 = c.position; c.q0 = c.rotation; continue; }
      const s = c.rotation.reduce((a, x, k) => a + x * c.q0[k], 0) < 0 ? -1 : 1, q = c.q0.map((x, k) => s * x * (1 - f) + c.rotation[k] * f), l = Math.hypot(...q); c.p0 = c.p0.map((x, k) => x + (c.position[k] - x) * f); c.q0 = q.map((x) => x / l); }
  }
  source() {
    return /* wgsl */`${this.wgsl}
${this.list.map((c, i) => `fn sdC${i}(p: vec3f, s: vec4f, time: f32) -> f32 { ${c.body} }`).join('\n')}
fn qr(q: vec4f, v: vec3f) -> vec3f { let t = 2.0 * cross(q.xyz, v); return v + q.w * t + cross(q.xyz, t); }
fn collide(x: vec3f, d0: vec3f, prev: vec3f, thick: f32, mu: f32, f0: f32, f1: f32, time: f32) -> vec3f {
  var d = d0; let k = vec2f(1.0, -1.0);
${this.list.map((c, i) => /* wgsl */`  { let o = ${i * 6}u; let m = col[o + 5u]; if (m.z > 0.5) {
    let pos = mix(col[o].xyz, col[o + 2u].xyz, f1); let q = normalize(mix(col[o + 1u], col[o + 3u], f1)); let s = col[o + 4u]; let iq = vec4f(-q.xyz, q.w);
    let l = qr(iq, (x - pos) + d); let r = sdC${i}(l, s, time) - thick - m.y;
    if (r < 0.0) { let e = max(1e-4, thick * 0.1);
      let g = k.xyy * sdC${i}(l + k.xyy * e, s, time) + k.yyx * sdC${i}(l + k.yyx * e, s, time) + k.yxy * sdC${i}(l + k.yxy * e, s, time) + k.xxx * sdC${i}(l + k.xxx * e, s, time);
      let n = qr(q, g / max(length(g), 1e-20)); d -= r * n;
      let pos0 = mix(col[o].xyz, col[o + 2u].xyz, f0); let q0 = normalize(mix(col[o + 1u], col[o + 3u], f0));
      let mv = (pos - pos0) + (qr(q, l) - qr(q0, l)); let rel = (d - prev) - mv; let t = rel - n * dot(rel, n); let lt = length(t); let lim = -r * mu * m.x;
      d -= t * select(lim / max(lt, 1e-20), 1.0, lt <= lim); } } }`).join('\n')}
  return d;
}`;
  }
}
