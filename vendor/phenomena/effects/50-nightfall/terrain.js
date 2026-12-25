/**
 * terrain.js: a mountain lake as a heightfield on the GPU, plus the matching xpbd collider.
 * Ridged noise gives the first shape, then a stream-power + thermal erosion loop carves drainage into it.
 * Buffers: height (f32, metres), surface (vec4f: normal.xyz, flow 0..1). Water level is y = 0. Depends on core/ only.
 */
export class Terrain {
  /** @param o { nx, nz, min: [x, z], max: [x, z], iterations, seed, shape: WGSL body of fn(p: vec2f) -> f32 giving the uneroded height } */
  constructor(gpu, o) {
    this.gpu = gpu; Object.assign(this, { nx: 1024, nz: 512, min: [-24, -21], max: [24, 3], iterations: 220 }, o);
    const { nx, nz, min, max } = this, n = nx * nz, f = (x) => { const s = String(+x); return /[.e]/.test(s) ? s : s + '.0'; };
    this.height = gpu.buffer(n * 4); this.surface = gpu.buffer(n * 16);
    /** WGSL to sample the field; bind `terrainH` (storage, read) at the group/binding you pass. */
    this.wgsl = (group, binding) => /* wgsl */`
@group(${group}) @binding(${binding}) var<storage, read> terrainH: array<f32>;
const TN = vec2i(${nx}, ${nz}); const TMIN = vec2f(${f(min[0])}, ${f(min[1])}); const TMAX = vec2f(${f(max[0])}, ${f(max[1])});
fn terrainAt(c: vec2i) -> f32 { let q = clamp(c, vec2i(0), TN - 1); return terrainH[q.x + q.y * TN.x]; }
fn terrainHeight(p: vec2f) -> f32 { let g = (p - TMIN) / (TMAX - TMIN) * vec2f(TN - 1); let i = vec2i(floor(g)); let t = fract(g); return mix(mix(terrainAt(i), terrainAt(i + vec2i(1, 0)), t.x), mix(terrainAt(i + vec2i(0, 1)), terrainAt(i + vec2i(1, 1)), t.x), t.y); }
`;
    const head = /* wgsl */`
#include <noise>
@group(0) @binding(0) var<storage, read_write> H: array<f32>;
@group(0) @binding(1) var<storage, read_write> F: array<f32>;   // drainage area
@group(0) @binding(2) var<storage, read_write> H2: array<f32>;
@group(0) @binding(3) var<storage, read_write> F2: array<f32>;
@group(0) @binding(4) var<storage, read_write> S: array<vec4f>;
const N = vec2i(${nx}, ${nz}); const MN = vec2f(${f(min[0])}, ${f(min[1])}); const MX = vec2f(${f(max[0])}, ${f(max[1])}); const DX = (MX.x - MN.x) / f32(N.x - 1);
const NB = array<vec2i, 8>(vec2i(1, 0), vec2i(-1, 0), vec2i(0, 1), vec2i(0, -1), vec2i(1, 1), vec2i(-1, 1), vec2i(1, -1), vec2i(-1, -1));
fn id(c: vec2i) -> i32 { let q = clamp(c, vec2i(0), N - 1); return q.x + q.y * N.x; }
fn shape(p: vec2f) -> f32 { ${this.shape} }`;
    const k = (entry, code) => gpu.kernel({ label: 'terrain ' + entry, entry, code: head + code });
    const init = k('init', /* wgsl */`@compute @workgroup_size(8, 8) fn init(@builtin(global_invocation_id) g: vec3u) { let c = vec2i(g.xy); if (any(c >= N)) { return; } H[id(c)] = shape(MN + vec2f(c) * DX); F[id(c)] = 1.0; }`);
    // every cell hands its drainage area to its lower neighbours in proportion to slope; incision dh = -k sqrt(A) S; talus creep limits the slope
    const erode = k('erode', /* wgsl */`
fn share(from0: vec2i, to: vec2i) -> f32 { let h = H[id(from0)]; var sum = 0.0; for (var i = 0; i < 8; i++) { let d = h - H[id(from0 + NB[i])]; if (d > 0.0) { let s = d / length(vec2f(NB[i])); sum += s * s; } }
  let m = h - H[id(to)]; if (m <= 0.0 || sum <= 0.0) { return 0.0; } let s = m / length(vec2f(to - from0)); return s * s / sum; }
@compute @workgroup_size(8, 8) fn erode(@builtin(global_invocation_id) g: vec3u) { let c = vec2i(g.xy); if (any(c >= N)) { return; } let k = id(c); let h = H[k];
  var area = 1.0; var low = 0.0; var creep = 0.0;
  for (var i = 0; i < 8; i++) { let q = c + NB[i]; if (any(q < vec2i(0)) || any(q >= N)) { continue; } area += F[id(q)] * share(q, c); let l = length(vec2f(NB[i])) * DX; let s = (h - H[id(q)]) / l; low = max(low, s); creep -= sign(s) * max(abs(s) - 1.15, 0.0) * l; }
  F2[k] = area; let hard = 0.75 + 0.5 * gnoise(vec3f(vec2f(c) * DX * 0.9, h * 5.0));
  var nh = h - min(0.0009 * hard * sqrt(area) * low * smoothstep(-0.02, 0.12, h), low * DX * 0.35) + creep * 0.08; H2[k] = nh; }`);
    const finish = k('finish', /* wgsl */`@compute @workgroup_size(8, 8) fn finish(@builtin(global_invocation_id) g: vec3u) { let c = vec2i(g.xy); if (any(c >= N)) { return; }
  let x = H[id(c + vec2i(1, 0))] - H[id(c - vec2i(1, 0))]; let z = H[id(c + vec2i(0, 1))] - H[id(c - vec2i(0, 1))]; S[id(c)] = vec4f(normalize(vec3f(-x, 2.0 * DX, -z)), clamp(log2(F[id(c)]) / 12.0, 0.0, 1.0)); }`);
    let a = { H: this.height, F: gpu.buffer(n * 4) }, b = { H: gpu.buffer(n * 4), F: gpu.buffer(n * 4) };
    const bind = () => ({ H: a.H, F: a.F, H2: b.H, F2: b.F, S: this.surface });
    init.over(bind(), nx, nz); for (let i = 0; i < this.iterations; i++) { erode.over(bind(), nx, nz); [a, b] = [b, a]; if (i % 40 === 39) gpu.flush(); }
    if (a.H !== this.height) { gpu.copy(a.H, this.height); } finish.over({ H: this.height, F: a.F, H2: a.H === this.height ? b.H : a.H, F2: b.F, S: this.surface }, nx, nz); gpu.flush();
    this.tmp = [a.F, b.F, a.H === this.height ? b.H : a.H];
  }
  /** Add this terrain (and the lake surface) to an xpbd Colliders set. */
  collider(colliders, o = {}) { colliders.extra(this.wgsl(1, 0), { terrainH: this.height }); return colliders.add({ sdf: 'return (p.y - max(terrainHeight(p.xz), 0.0)) * 0.75;', friction: 1, ...o }); }
  destroy() { for (const b of [this.height, this.surface, ...this.tmp]) b.destroy(); }
}
