/**
 * draped-front.js: the leading edge of an eruption as what it really is, overlying coronal loops piled up on the shock.
 * Every thread is an arc around `origin`; each step its points are re-fitted to the outermost compression found in a gas density volume
 * (r = density / background), so the front is as uneven as the simulation and has no surface of its own.
 */
export const FP = 72; // points per thread
/** Thread seeds in clustered sheaves: pole axis + offset along it, stand-off behind the shock, brightness. */
export function seedFront(rng, n, axis = [0.36, 0.2, 0.9]) {
  const a = [], b = []; while (a.length < n * 4) {
    const w = 0.04 + 0.3 * rng() ** 2, A = axis.map((c) => c + rng.gauss() * 0.34), s = Math.max(-0.92, Math.min(0.92, rng.gauss() * 0.5)), back = 0.24 * rng() ** 2.2, amp = Math.exp(rng.gauss() * 1.1 - 3 * back), mid = rng.gauss() * 0.55, span = 0.5 + 1.1 * rng(), m = 3 + rng.int(26);
    for (let k = 0; k < m && a.length < n * 4; k++) { const v = A.map((c) => c + rng.gauss() * w * 0.12), l = Math.hypot(...v); a.push(v[0] / l, v[1] / l, v[2] / l, s + rng.gauss() * w * 0.16); b.push(back + 0.05 * w * Math.abs(rng.gauss()) * 4, amp * Math.exp(rng.gauss() * 0.6), mid + rng.gauss() * 0.25, span * rng.range(0.6, 1.25)); }
  }
  return new Float32Array([...a, ...b]);
}
export class DrapedFront {
  constructor(gpu, { seeds, gas, origin = [0, 1, 0], threshold = 0.07 }) {
    Object.assign(this, { gpu, gas }); this.count = seeds.length / 8; this.seeds = gpu.buffer(seeds); this.pos = gpu.buffer(this.count * FP * 16);
    this.U = gpu.uniforms('Front', { center: 'vec3f', size: 'f32', origin: 'vec3f', threshold: 'f32', count: 'u32', voxel: 'f32' }, { center: gas.center, size: gas.size, origin, threshold, count: this.count, voxel: gas.size / gas.n });
    this.kernel = gpu.kernel({ label: 'draped-front', code: /* wgsl */`
      #include <noise>
      ${this.U.wgsl}
      @group(0) @binding(0) var<uniform> f: Front; @group(0) @binding(1) var<storage, read> seeds: array<vec4f>; @group(0) @binding(2) var<storage, read_write> pos: array<vec4f>; @group(0) @binding(3) var gas: texture_3d<f32>; @group(0) @binding(4) var smp: sampler;
      var<private> R: array<vec2f, ${FP}>; var<private> D: array<vec3f, ${FP}>;
      fn over(p: vec3f) -> f32 { let g = (p - f.center) / f.size + 0.5; if (any(g < vec3f(0.02)) || any(g > vec3f(0.98)) || dot(p, p) < 1.0) { return 0.0; } return textureSampleLevel(gas, smp, g, 0.0).x - 1.0; }
      // (radius of the outermost compression along d, its strength)
      fn shock(d: vec3f) -> vec2f { var r = f.size; var last = 0.0; for (var i = 0; i < 260 && r > 0.02; i++) { let c = over(f.origin + d * r); if (c > f.threshold) { var peak = c; for (var j = 1; j < 6; j++) { peak = max(peak, over(f.origin + d * (r - f32(j) * f.voxel))); } return vec2f(r + f.voxel * (c - f.threshold) / max(c - last, 1e-4), peak); } last = c; r -= f.voxel; } return vec2f(0.0); }
      @compute @workgroup_size(16) fn main(@builtin(global_invocation_id) id: vec3u) { let k = id.x; if (k >= f.count) { return; } let A = seeds[k]; let B = seeds[f.count + k]; let up = normalize(vec3f(0.0, 1.0, 0.0) - A.xyz * A.y); let sd = cross(A.xyz, up); let s = clamp(A.w, -0.95, 0.95); let c = sqrt(1.0 - s * s);
        for (var i = 0; i < ${FP}; i++) { let t = B.z + B.w * (f32(i) / ${FP - 1}.0 * 2.0 - 1.0); let d = normalize(A.xyz * s + c * (cos(t) * up + sin(t) * sd)); D[i] = d; R[i] = shock(d); }
        // bridge gaps, then relax voxel-scale steps along the thread (field lines are stiff)
        for (var i = 1; i < ${FP}; i++) { if (R[i].x <= 0.0) { R[i].x = R[i - 1].x; } } for (var i = ${FP - 2}; i >= 0; i--) { if (R[i].x <= 0.0) { R[i].x = R[i + 1].x; } }
        for (var n = 0; n < 10; n++) { var a = R[0]; for (var i = 1; i < ${FP - 1}; i++) { let b = R[i]; R[i] = 0.25 * a + 0.5 * b + 0.25 * R[i + 1]; a = b; } }
        for (var i = 0; i < ${FP}; i++) { let d = D[i]; let x = f32(i) / ${FP - 1}.0; let wob = gnoise(d * 4.0 + 3.0) + 0.16 * gnoise(d * 9.0 + A.w) ; let r = R[i].x * (1.0 - B.x * (0.75 + 0.7 * wob) + 0.05 * wob); let torn = 0.22 + 1.25 * smoothstep(-0.35, 0.55, gnoise(d * 2.3 + 20.0) + 0.4 * gnoise(d * 6.0)); let e = B.y * torn * smoothstep(0.03, 0.55, R[i].y) * smoothstep(0.0, 0.3, x) * smoothstep(1.0, 0.7, x) * (0.25 + 1.1 * smoothstep(-0.3, 0.6, gnoise(d * 7.0 + f32(k) * 0.013))); pos[k * ${FP}u + u32(i)] = vec4f(f.origin + d * r, e); } }` });
  }
  step() { this.kernel.over({ f: this.U, seeds: this.seeds, pos: this.pos, gas: this.gas.tex, smp: this.gpu.samplers.linear }, this.count); }
  destroy() { this.seeds.destroy(); this.pos.destroy(); this.U.destroy(); }
}
