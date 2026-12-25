/**
 * plate.js — a plate of cooled crust on fresh melt that splits. Crust is carried away from each crack line and uncovers melt that stays put,
 * so the skin in the gap is oldest on the axis and incandescent at the retreating walls. Output uses the same vertex records as lobes.js.
 */
import { crustWgsl } from './crust.js';
import { VERT } from './lobes.js';
export class CrackingPlate {
  constructor(gpu, { ropes, size = [0.9, 0.7], rows = 1100, cols = 1500 }) {
    this.gpu = gpu; this.rows = rows; this.cols = cols; this.count = 1; this.ropes = ropes; this.verts = gpu.buffer(rows * cols * 32); this.U = gpu.uniforms('Plate', { size: 'vec2f', time: 'f32', cooling: 'f32', melt: 'f32', ropeScale: 'f32', rows: 'u32', cols: 'u32', gape: 'f32' }, { size, rows, cols });
    const ix = new Uint32Array((rows - 1) * (cols - 1) * 6); let k = 0; for (let j = 0; j < rows - 1; j++) for (let i = 0; i < cols - 1; i++) { const a = j * cols + i; ix[k++] = a; ix[k++] = a + 1; ix[k++] = a + cols; ix[k++] = a + 1; ix[k++] = a + cols + 1; ix[k++] = a + cols; } this.index = gpu.buffer(ix); this.indexCount = ix.length;
    this.bakeK = gpu.kernel({ label: 'plate-bake', code: this.U.wgsl + VERT + crustWgsl + /* wgsl */`
      #include <noise>
      @group(0) @binding(0) var<uniform> u: Plate; @group(0) @binding(1) var<storage, read_write> verts: array<Vert>; @group(0) @binding(2) var ropes: texture_2d_array<f32>; @group(0) @binding(3) var smp: sampler;
      fn jag(x: f32, k: f32) -> f32 { return 0.036 * gnoise(vec3f(x * 7.0, k, 0.5)) + 0.020 * gnoise(vec3f(x * 19.0, k, 3.5)) + 0.0085 * gnoise(vec3f(x * 55.0, k, 7.5)) + 0.0032 * gnoise(vec3f(x * 150.0, k, 9.5)); }
      struct Gap { d: f32, open: f32, wmax: f32, t0: f32, a: f32 }
      fn gap(d: f32, along: f32, start: f32, speed: f32, wmax: f32, a: f32) -> Gap { let t0 = start + along / speed; return Gap(d, wmax * (1.0 - exp(-max(u.time - t0, 0.0) / a)), wmax, t0, a); }
      @compute @workgroup_size(8, 8, 1) fn main(@builtin(global_invocation_id) g: vec3u) {
        if (g.x >= u.cols || g.y >= u.rows) { return; } let c0 = vec2f(g.xy) / vec2f(f32(u.cols - 1u), f32(u.rows - 1u)) * 2.0 - 1.0; let e0 = 0.5 * u.size * c0 * (0.42 + 0.58 * c0 * c0);
        // the mesh follows the fracture lines, so torn edges stay crisp: e0.y is the signed distance to the main split, columns bend onto the branches
        let side = e0.y; let g1x = smoothstep(0.0, 0.03, side) * (0.40 * side + 0.8 * jag(side + 3.0, 5.1)); let g2x = smoothstep(0.0, -0.03, side) * (-0.55 * side + 0.8 * jag(side - 5.0, 9.4)); let x1 = 0.050; let x2 = -0.085;
        var q = vec2f(e0.x + g1x * exp(-pow((e0.x - x1) / 0.13, 2.0)) + g2x * exp(-pow((e0.x - x2) / 0.13, 2.0)), 0.0); q.y = side + jag(q.x, 1.7) - 0.16 * q.x; var m = q;
        // main split runs left to right; a branch leaves it towards the lens; a third relieves the far plate
        let g0 = gap(side, q.x + 0.24, -0.55, 0.36, u.gape * (0.026 + 0.008 * sin(q.x * 13.0 + 1.0)) * smoothstep(0.44, 0.15, abs(q.x + 0.01)), 1.7);
        let g1 = gap(q.x - x1 - g1x, max(side, 0.0), 1.0, 0.14, u.gape * 0.016 * smoothstep(0.0, 0.02, side) * smoothstep(0.26, 0.06, side), 1.5);
        let g2 = gap(q.x - x2 - g2x, max(-side, 0.0), 0.45, 0.13, u.gape * 0.012 * smoothstep(0.0, -0.02, side) * smoothstep(-0.24, -0.05, side), 1.5);
        var gs = array<Gap, 3>(g0, g1, g2); var inside = 0.0; var age = 0.0; var wall = 1.0; var dep = 0.0; var lip = 0.0; var near = 0.0;
        for (var i = 0; i < 3; i++) { let c = gs[i]; let e = abs(c.d) - c.open; let sgn = sign(c.d); let shift = sgn * c.open * exp(-max(e, 0.0) / 0.16) * smoothstep(-0.0016, 0.0012, e); if (i == 0) { m.y -= shift; } else { m.x -= shift; }
          let on = smoothstep(0.0004, 0.004, c.open); let k = smoothstep(0.0012, -0.0016, e) * on; let ta = c.t0 - c.a * log(max(1.0 - abs(c.d) / max(c.wmax, 1e-5), 1e-4)); let ag = max(u.time - ta, 0.0);
          let floorD = mix(0.019, 0.0085, smoothstep(0.0, 3.5, u.time - c.t0)) - 0.0045 * (1.0 - pow(min(abs(c.d) / max(c.open, 1e-4), 1.0), 2.0)) * min(c.open / 0.02, 1.0); let dd = k * floorD * min(1.0, c.open / 0.004); if (k > 0.0) { age = max(age, ag); } dep = max(dep, dd); inside = max(inside, k);
          near = max(near, on * exp(-max(e, 0.0) / 0.0075) * min(c.open / 0.008, 1.0)); lip += 0.0035 * on * exp(-max(e, 0.0) / 0.012) * (1.0 - k) * min(c.open / 0.01, 1.0); }
        let M = vec3f(m.x, m.y, 0.0); let dome = -0.34 * dot(q, q) + 0.012 * gnoise(vec3f(m * 5.0, 2.0)) + 0.006 * gnoise(vec3f(m * 13.0, 5.0));
        let wr = m + 0.0035 * vec2f(gnoise(vec3f(m * 30.0, 11.0)), gnoise(vec3f(m * 30.0, 17.0))); let f0 = ropeAt(ropes, smp, vec2f(wr.x / 1.25 + 0.13, wr.y / 0.62 + 0.5), 1) * (1.0 + 0.55 * gnoise(vec3f(m * vec2f(20.0, 34.0), 23.0))) + 0.30 * gnoise(vec3f(m * 48.0, 29.0)); let pt = smoothstep(-0.55, 0.25, gnoise(vec3f(m * 6.0, 8.0)) + 0.2); let prof = ropeProfile(f0); let fine = 0.0011 * gnoise(vec3f(m * 95.0, 1.0)) + 0.0005 * gnoise(vec3f(m * 230.0, 2.0));
        // young melt skin: striations drawn out parallel to the crack
        let melt = 0.0010 * gnoise(vec3f(m * 130.0, 4.0)) * smoothstep(0.1, 2.0, age);
        let y = dome + mix(0.0105 * u.ropeScale * pt * (prof - 0.6) + fine + lip, melt, inside) - dep;
        let Tin = skinTemperature(age * exp(0.8 * gnoise(vec3f(m * vec2f(60.0, 90.0), 3.0))), 190.0 * u.cooling, 1.15); let below = clamp(dep / 0.013, 0.0, 1.0);
        let Tcrust = 700.0 + 95.0 * (1.0 - prof) * pt + 330.0 * near; var T = mix(Tcrust, mix(1330.0, Tin, smoothstep(0.85, 1.0, inside)), smoothstep(0.03, 0.75, below) * step(0.001, inside)); T = max(T - (T_MELT - u.melt), 380.0);
        verts[g.y * u.cols + g.x] = Vert(vec3f(q.x, y, q.y), T, M, mix(mix(0.65, prof, pt), 0.8, inside)); }` });
  }
  bake({ time, cooling = 1, melt = 1423, ropeScale = 1, gape = 1 }) { this.U.set({ time, cooling, melt, ropeScale, gape }); this.bakeK.run({ u: this.U, verts: this.verts, ropes: this.ropes.texture, smp: this.gpu.samplers.repeat }, Math.ceil(this.cols / 8), Math.ceil(this.rows / 8), 1); }
  dispose() { this.verts.destroy(); this.index.destroy(); }
}
