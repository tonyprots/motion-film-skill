/**
 * sheath-gas.js: isothermal, stratified 3D Euler solver (MUSCL + HLL) for the coronal plasma swept up by an expanding rope.
 * The rope is an immersed piston, so the compressed sheath, the shock and the evacuated cavity come out of the simulation.
 */
export class SheathGas {
  constructor(gpu, { n = 144, center = [0, 1.6, 0], size = 2.6, sound = 0.22, segments = 24 }) {
    Object.assign(this, { gpu, n, center, size, sound, S: segments, dx: size / n }); const bytes = n ** 3 * 16; this.pp = gpu.pingpong({ bytes });
    this.tex = gpu.texture({ size: [n, n, n], format: 'rgba16float', label: 'sheath' });
    this.U = gpu.uniforms('Gas', { center: 'vec3f', size: 'f32', dt: 'f32', dx: 'f32', cs: 'f32', n: 'i32', axis: `vec4f[${segments + 1}]`, prev: `vec4f[${segments + 1}]`, rate: 'f32' }, { center, size, dx: size / n, cs: sound, n });
    const code = (rw) => /* wgsl */`
      ${this.U.wgsl}
      @group(0) @binding(0) var<uniform> g: Gas; @group(0) @binding(1) var<storage, read> a: array<vec4f>; ${rw}
      fn rho0(x: vec3f) -> f32 { return pow(max(length(x), 0.9), -3.0); }
      fn at(i: vec3i) -> vec3f { return g.center + (vec3f(i) + 0.5) * g.dx - 0.5 * g.size; }
      fn id(i: vec3i) -> i32 { let c = clamp(i, vec3i(0), vec3i(g.n - 1)); return c.x + g.n * (c.y + g.n * c.z); }`;
    // state: (density / background, velocity). Conserving relative density keeps the stratified atmosphere exactly at rest.
    this.init = gpu.kernel({ label: 'gas-init', code: code('@group(0) @binding(2) var<storage, read_write> b: array<vec4f>;') + `@compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) i: vec3u) { b[id(vec3i(i))] = vec4f(1.0, 0.0, 0.0, 0.0) + 0.0 * a[0] * g.dt; }` });
    this.stepK = gpu.kernel({ label: 'gas-step', code: code('@group(0) @binding(2) var<storage, read_write> b: array<vec4f>;') + /* wgsl */`
      fn mm(x: vec4f, y: vec4f) -> vec4f { return select(vec4f(0.0), sign(x) * min(abs(x), abs(y)), x * y > vec4f(0.0)); }
      fn flux(l: vec4f, r: vec4f, ax: u32) -> vec4f { let ul = l[ax + 1u]; let ur = r[ax + 1u]; let sl = min(min(ul, ur) - g.cs, 0.0); let sr = max(max(ul, ur) + g.cs, 0.0);
        let ql = vec4f(l.x, l.yzw * l.x); let qr = vec4f(r.x, r.yzw * r.x); var fl = ql * ul; var fr = qr * ur; fl[ax + 1u] += g.cs * g.cs * l.x; fr[ax + 1u] += g.cs * g.cs * r.x; return (sr * fl - sl * fr + sl * sr * (qr - ql)) / (sr - sl); }
      @compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) gi: vec3u) {
        let i = vec3i(gi); if (any(i >= vec3i(g.n))) { return; } let c = a[id(i)]; let x = at(i); var q = vec4f(c.x, c.yzw * c.x);
        for (var ax = 0u; ax < 3u; ax++) { var e = vec3i(0); e[ax] = 1; let m2 = a[id(i - 2 * e)]; let m1 = a[id(i - e)]; let p1 = a[id(i + e)]; let p2 = a[id(i + 2 * e)];
          let s0 = 0.5 * mm(c - m1, p1 - c); let sm = 0.5 * mm(m1 - m2, c - m1); let sp = 0.5 * mm(p1 - c, p2 - p1); let r0 = rho0(x); let wp = 0.5 * (1.0 + rho0(x + vec3f(e) * g.dx) / r0); let wm = 0.5 * (1.0 + rho0(x - vec3f(e) * g.dx) / r0);
          let fp = flux(c + s0, p1 - sp, ax); let fm = flux(m1 + sm, c - s0, ax); var d = fp * wp - fm * wm; d[ax + 1u] -= g.cs * g.cs * c.x * (wp - wm); q -= g.dt / g.dx * d; }
        var w = vec4f(clamp(q.x, 0.02, 40.0), q.yzw / max(q.x, 0.02));
        // immersed rope: matter inside moves with the expanding tube and is evacuated
        var best = 1e9; var vr = vec3f(0.0); for (var k = 0; k < ${segments}; k++) { let p = g.axis[k]; let s = g.axis[k + 1]; let ab = s.xyz - p.xyz; let t = clamp(dot(x - p.xyz, ab) / max(dot(ab, ab), 1e-8), 0.0, 1.0); let cl = mix(p, s, t); let o = x - cl.xyz; let d = length(o) / cl.w; if (d < best) { best = d; let old = mix(g.prev[k], g.prev[k + 1], t); vr = (cl.xyz - old.xyz + o / cl.w * (cl.w - old.w)) * g.rate; } }
        let inside = smoothstep(1.12, 0.92, best); w = vec4f(mix(w.x, mix(w.x, 0.12, min(g.dt * 9.0, 1.0)), inside), mix(w.yzw, vr, inside));
        let r = length(x); if (r < 1.0) { w = vec4f(mix(w.x, 1.0, 0.2), w.yzw * 0.0); }
        let ed = min(min(i.x, min(i.y, i.z)), g.n - 1 - max(i.x, max(i.y, i.z))); if (ed < 4) { w = mix(w, vec4f(1.0, 0.0, 0.0, 0.0), 0.12); }
        let sp = length(w.yzw); w = vec4f(w.x, w.yzw * min(1.0, 2.5 / max(sp, 1e-5))); b[id(i)] = w; }` });
    this.out = gpu.kernel({ label: 'gas-out', code: code('@group(0) @binding(2) var dst: texture_storage_3d<rgba16float, write>;') + `@compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) i: vec3u) { if (any(vec3i(i) >= vec3i(g.n))) { return; } textureStore(dst, i, a[id(vec3i(i))]); }` });
    this.reset();
  }
  reset() { this.init.over({ g: this.U, a: this.pp.write, b: this.pp.read }, this.n, this.n, this.n); this.prev = null; }
  /** axis(x) -> [x,y,z,radius] for x in 0..1, at the end of the step. */
  step(dt, axis) {
    const A = Array.from({ length: this.S + 1 }, (_, i) => axis(i / this.S)), prev = this.prev || A; let v = 0; for (let i = 0; i < A.length; i++) v = Math.max(v, (Math.hypot(A[i][0] - prev[i][0], A[i][1] - prev[i][1], A[i][2] - prev[i][2]) + Math.abs(A[i][3] - prev[i][3])) / dt);
    const n = Math.max(1, Math.min(40, Math.ceil(dt * (this.sound * 2 + v * 1.4) / (0.3 * this.dx)))), mix = (k) => A.map((p, i) => p.map((c, j) => prev[i][j] + (c - prev[i][j]) * k));
    for (let k = 1; k <= n; k++) { this.U.set({ dt: dt / n, axis: mix(k / n), prev: mix((k - 1) / n), rate: n / dt }); this.stepK.over({ g: this.U, a: this.pp.read, b: this.pp.write }, this.n, this.n, this.n); this.pp.swap(); }
    this.prev = A; this.out.over({ g: this.U, a: this.pp.read, dst: this.tex }, this.n, this.n, this.n);
  }
  destroy() { this.pp.destroy(); this.tex.destroy(); this.U.destroy(); }
}
