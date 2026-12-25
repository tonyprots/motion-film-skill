/**
 * lobes.js — a pile of pahoehoe toes. Each toe is a tube of skin that is extruded at its tip: skin emerges at the nose, is stretched over the
 * bulb and is then laid down for good, so every point of the surface has an age. The tip obeys L(t) = Lf (1 - exp(-(t - t0)/tau)).
 * The layout (which toe rests on which) is solved on the CPU by stacking footprints; positions are evaluated on the GPU for any time t.
 */
import { crustWgsl } from './crust.js';
const BS = 24, BL = 8, sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Vertex record shared by every surface: position + skin temperature, material coordinates + crust relief (0 = crease, 1 = crest). */
export const VERT = /* wgsl */`struct Vert { pos: vec3f, temp: f32, mat: vec3f, relief: f32 }`;

export class LobePile {
  /** lobes: [{ x, z, heading, length, width, height, t0, tau, bend, sway, seed, layer, ropes, cooling, end, sink }] sorted oldest first. ground(x, z) -> y. */
  constructor(gpu, { lobes, ground, ropes, rows = 384, cols = 192, extent = [-3, -5, 3, 3.4], map: old }) {
    this.gpu = gpu; this.count = lobes.length; this.rows = rows; this.cols = cols; this.ropes = ropes; const [x0, z0, x1, z1] = extent, c = 0.015, nx = Math.ceil((x1 - x0) / c), nz = Math.ceil((z1 - z0) / c);
    const map = old || new Float32Array(nx * nz); if (!old) for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) map[j * nx + i] = ground(x0 + (i + 0.5) * c, z0 + (j + 0.5) * c); this.map = map;
    const at = (x, z) => { const i = Math.min(nx - 1, Math.max(0, Math.floor((x - x0) / c))), j = Math.min(nz - 1, Math.max(0, Math.floor((z - z0) / c))); return map[j * nx + i]; };
    const P = new Float32Array(this.count * 16), B = new Float32Array(this.count * BS * BL); const pending = [];
    lobes.forEach((l, n) => {
      const o = { bend: 0, sway: 0.03, seed: n * 1.7, layer: n % ropes.layers, ropes: 0.006, cooling: 230, end: 5, tauC: 0.22, sink: 0.1, ...l }; P.set([o.x, o.z, o.heading, o.length, o.width, o.height, o.t0, o.tau, o.bend, o.sway, o.seed, o.layer, o.end, o.cooling, o.ropes, o.tauC], n * 16);
      const ch = Math.cos(o.heading), sh = Math.sin(o.heading), pt = (s, v) => { const q = o.bend * s * s + o.sway * Math.sin(s * 6 + o.seed) - o.sway * Math.sin(o.seed) + v; return [o.x + sh * s + ch * q, o.z + ch * s - sh * q]; };
      const wid = (s) => o.width * (0.62 + 0.38 * sstep(0, 0.35 * o.length, s)) * (1 + 0.12 * Math.sin(s * 1.15 / o.width + o.seed) + 0.06 * Math.sin(s * 2.7 / o.width + 2 * o.seed));
      while (pending.length && pending[0].t0 < o.t0 - 6) pending.shift().stamp();
      const raw = []; for (let i = 0; i < BS; i++) for (let k = 0; k < BL; k++) { const s = i / (BS - 1) * o.length, w = wid(s); let a = 0, m = -9; for (let q = 0; q < 9; q++) { const h = at(...pt(s + (q % 3 - 1) * 0.05, ((k + 0.5) / BL * 2 - 1) * w * 0.9 + (((q / 3) | 0) - 1) * 0.35 * w)); a += h / 9; m = Math.max(m, h); } raw.push(0.6 * a + 0.4 * m - o.sink * o.height); }
      for (let r = 0; r < 2; r++) { const cp = raw.slice(); for (let i = 0; i < BS; i++) for (let k = 0; k < BL; k++) { const g = (a, b) => cp[Math.min(BS - 1, Math.max(0, a)) * BL + Math.min(BL - 1, Math.max(0, b))]; raw[i * BL + k] = 0.4 * g(i, k) + 0.15 * (g(i - 1, k) + g(i + 1, k) + g(i, k - 1) + g(i, k + 1)); } }
      B.set(raw, n * BS * BL);
      const stamp = () => { const st = 0.011; for (let s = 0; s < o.length; s += st) { const w = wid(s), d = o.length - s, r = Math.sqrt(Math.max(0, 1 - (1 - Math.min(1, d / o.width)) ** 2)); for (let v = -w * r; v <= w * r; v += st) { const [x, z] = pt(s, v), i = Math.floor((x - x0) / c), j = Math.floor((z - z0) / c); if (i < 0 || j < 0 || i >= nx || j >= nz) continue; const b = raw[Math.round(s / o.length * (BS - 1)) * BL + Math.min(BL - 1, Math.max(0, Math.floor((v / (w * 0.9) * 0.5 + 0.5) * BL)))], e = w * r > 0 ? v / (w * r) : 0; map[j * nx + i] = Math.max(map[j * nx + i], b + o.height * w / o.width * (0.46 + 0.74 * r * Math.sqrt(1 - e * e))); } } };
      pending.push({ t0: o.t0, stamp });
    });
    for (const p of pending) p.stamp();
    this.params = gpu.buffer(P); this.base = gpu.buffer(B); this.verts = gpu.buffer(this.count * rows * cols * 32); this.U = gpu.uniforms('Pile', { time: 'f32', rows: 'u32', cols: 'u32', first: 'u32', cooling: 'f32', melt: 'f32', ropeScale: 'f32' });
    const ix = new Uint32Array((rows - 1) * (cols - 1) * 6); let k = 0; for (let j = 0; j < rows - 1; j++) for (let i = 0; i < cols - 1; i++) { const a = j * cols + i; ix.set([a, a + 1, a + cols, a + 1, a + cols + 1, a + cols], k); k += 6; } this.index = gpu.buffer(ix); this.indexCount = ix.length;
    this.bakeK = gpu.kernel({ label: 'lobe-bake', code: this.U.wgsl + VERT + crustWgsl + /* wgsl */`
      #include <noise>
      @group(0) @binding(0) var<uniform> u: Pile; @group(0) @binding(1) var<storage, read> lobes: array<mat4x4f>; @group(0) @binding(2) var<storage, read> base: array<f32>; @group(0) @binding(3) var<storage, read_write> verts: array<Vert>; @group(0) @binding(4) var ropes: texture_2d_array<f32>; @group(0) @binding(5) var smp: sampler;
      fn bs(t: f32) -> vec4f { let a = 1.0 - t; return vec4f(a * a * a, 3.0 * t * t * t - 6.0 * t * t + 4.0, 3.0 * a * a * a - 6.0 * a * a + 4.0, t * t * t) / 6.0; }
      fn baseAt(l: u32, x: f32, y: f32) -> f32 { let i = i32(floor(x)); let j = i32(floor(y)); let wx = bs(fract(x)); let wy = bs(fract(y)); var s = 0.0; for (var a = 0; a < 4; a++) { for (var b = 0; b < 4; b++) { s += wx[a] * wy[b] * base[l * ${BS * BL}u + u32(clamp(i + a - 1, 0, ${BS - 1}) * ${BL} + clamp(j + b - 1, 0, ${BL - 1}))]; } } return s; }
      @compute @workgroup_size(8, 8, 1) fn main(@builtin(global_invocation_id) g: vec3u) {
        if (g.x >= u.cols || g.y >= u.rows) { return; } let l = u.first + g.z; let m = lobes[l];
        let Lf = m[0].w; let W0 = m[1].x; let t0 = m[1].z; let tau = m[1].w; let seed = m[2].z;
        let L = Lf * (1.0 - exp(-max(u.time - t0, 0.0) / tau)); let Le = max(L, Lf * (1.0 - exp(-max(m[3].x - t0, 0.0) / tau)));
        let v = f32(g.y) / f32(u.rows - 1u); let d = L * v * v; let s = L - d; let th = mix(-1.5708, 4.7124, f32(g.x) / f32(u.cols - 1u));
        let w = W0 * (0.62 + 0.38 * smoothstep(0.0, 0.35 * Lf, s)) * (1.0 + 0.12 * sin(s * 1.15 / W0 + seed) + 0.06 * sin(s * 2.7 / W0 + 2.0 * seed)); let hh = m[1].y * w / W0;
        let cap = max(min(W0, L * 0.9), 1e-4); let q = 1.0 - min(d / cap, 1.0); let r = sqrt(max(1.0 - q * q, 0.0)); let qe = 1.0 - min((Le - s) / W0, 1.0); let re = sqrt(max(1.0 - qe * qe, 0.0));
        let ct = sign(cos(th)) * pow(abs(cos(th)), 0.82); let st = sign(sin(th)) * pow(abs(sin(th)), 0.88); let root = smoothstep(0.0, 0.32 * Lf, s); var mat = vec3f(s, w * ct * re, hh * st * re);
        // a skin label is exposed when the tip passes it; stalled toes age as a whole
        let te = min(t0 - tau * log(max(1.0 - s / Lf, 1e-6)), t0 + 4.0 * tau); let age = max(u.time - te, 0.0);
        let sd = vec3f(seed * 3.1, seed * 1.3, -seed * 2.2); let lump = gnoise(mat * vec3f(0.75, 0.9, 0.9) / W0 + sd) + 0.5 * gnoise(mat * vec3f(1.9, 2.2, 2.2) / W0 - sd);
        let swell = (0.86 + 0.14 * smoothstep(0.0, 6.0, age)) * (1.0 + 0.15 * lump * r); let grown = smoothstep(0.0, 0.35 * Lf, L) * 0.75 + 0.25;
        let slope = 2.0 * m[2].x * s + 6.0 * m[2].y * cos(s * 6.0 + seed); let fwd = normalize(vec2f(1.0, slope)); let lat = vec2f(-fwd.y, fwd.x); let off = m[2].x * s * s + m[2].y * (sin(s * 6.0 + seed) - sin(seed));
        let nl = normalize(vec3f(q * W0 / cap * 0.9, ct * r, st * r * w / hh) + 1e-5); // along, lateral, up
        // relief
        let ru = vec2f(s / 1.7 + seed * 0.37, clamp(mat.y / max(w * 1.15, 0.24) * 0.5 + 0.5, 0.0, 1.0)); let fold = ropeAt(ropes, smp, ru, i32(m[2].w)); let patch0 = smoothstep(-0.12, 0.42, gnoise(mat * vec3f(3.2, 3.6, 3.6) + sd.zxy) + 0.35 * gnoise(mat * 11.0 - sd));
        let up = smoothstep(-0.1, 0.55, st); let prof = ropeProfile(fold); let amp = m[3].z * u.ropeScale * patch0 * up * smoothstep(0.3, 5.0, age) * smoothstep(0.35, 0.95, re) * smoothstep(0.35, 0.95, r); let bump = gnoise(mat * 38.0 + sd) * 0.0022 + gnoise(mat * 90.0 - sd) * 0.0009 * smoothstep(250.0, 440.0, f32(u.rows));
        let h = amp * (prof - 0.6) + bump * smoothstep(0.0, 4.0, age) * r;
        var p: vec3f; let bl = baseAt(l, s / Lf * ${BS - 1}.0, (ct * r / 0.9 * 0.5 + 0.5) * ${BL}.0 - 0.5);
        let along = s + nl.x * h; let across = off + (ct * r * w * swell * grown + nl.y * h) * lat.y; let ax = along + (ct * r * w * swell * grown + nl.y * h) * lat.x;
        let ch = cos(m[0].z); let sh = sin(m[0].z); p = vec3f(m[0].x + sh * ax + ch * across, bl + hh * grown * swell * mix(0.35, 1.0, root) * (0.46 * smoothstep(0.0, 0.05, L) + 0.74 * r * st) - 0.45 * hh * (1.0 - root) + nl.z * h, m[0].y + ch * ax - sh * across);
        // temperature: patches of older skin, creases stay hot, under-side is insulated
        let pn = gnoise(mat * vec3f(9.0, 14.0, 14.0) + sd) + 0.6 * gnoise(mat * vec3f(20.0, 38.0, 38.0) - sd) * smoothstep(250.0, 440.0, f32(u.rows)); let crease = (1.0 - prof) * patch0 * up;
        var T = skinTemperature(age * exp(0.9 * pn) * (1.0 - 0.55 * crease) , m[3].y * u.cooling, m[3].w) ; T += (1.0 - smoothstep(-0.42, 0.25, st)) * 90.0 * exp(-age / 45.0); T = min(T, T_MELT);
        T = max(T - (T_MELT - u.melt), 380.0); if (u.time < t0) { p = vec3f(m[0].x, -9.0, m[0].y); }
        verts[(l * u.rows + g.y) * u.cols + g.x] = Vert(p, T, mat + vec3f(0.0, 0.0, seed), mix(0.65, prof, clamp(amp / 0.004, 0.0, 1.0))); }` });
  }
  /** Evaluate toes [first, first+count) at simulation time t. */
  bake({ time, cooling = 1, melt = 1423, ropeScale = 1 }, first = 0, count = this.count) {
    this.U.set({ time, rows: this.rows, cols: this.cols, first, cooling, melt, ropeScale });
    this.bakeK.run({ u: this.U, lobes: this.params, base: this.base, verts: this.verts, ropes: this.ropes.texture, smp: this.gpu.samplers.repeat }, Math.ceil(this.cols / 8), Math.ceil(this.rows / 8), count);
  }
  dispose() { for (const b of [this.params, this.base, this.verts, this.index]) b.destroy(); }
}

/** Static bedrock grid in the same vertex format, to close the gaps under a pile. */
export function bedrock(gpu, { extent: [x0, z0, x1, z1], height, rows = 420, cols = 420 }) {
  const v = new Float32Array(rows * cols * 8), ix = new Uint32Array((rows - 1) * (cols - 1) * 6); let k = 0;
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) { const x = x0 + (x1 - x0) * i / (cols - 1), z = z0 + (z1 - z0) * j / (rows - 1); v.set([x, height(x, z), z, 420, z, x, 0, 0.6], (j * cols + i) * 8); }
  for (let j = 0; j < rows - 1; j++) for (let i = 0; i < cols - 1; i++) { const a = j * cols + i; ix.set([a, a + 1, a + cols, a + 1, a + cols + 1, a + cols], k); k += 6; }
  const verts = gpu.buffer(v), index = gpu.buffer(ix); return { rows, cols, count: 1, verts, index, indexCount: ix.length, dispose() { verts.destroy(); index.destroy(); } };
}
