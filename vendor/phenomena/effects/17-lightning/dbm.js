/**
 * dbm.js — dielectric breakdown (Niemeyer–Pietronero–Wiesmann eta model) in 3D, off-lattice, with a real potential solve.
 *
 * The leader is a conductor held at the cloud potential, the ground is the counter electrode. After every growth round the Laplace
 * equation is relaxed on a GPU grid (red-black SOR, warm-started), every candidate step of every tip is evaluated in that field and
 * the next steps are drawn with probability proportional to E^eta. Candidates point in arbitrary directions, so the grid never shows.
 *
 * Standalone: needs core/gpu.js only. Returns plain arrays (no scene knowledge).
 */
import { V } from '../../core/math.js';

const code = /* wgsl */`
struct G { n: vec3u, parity: u32, h: f32, omega: f32, count: u32, pad: u32 }
@group(0) @binding(0) var<uniform> g: G;
@group(0) @binding(1) var<storage, read_write> phi: array<f32>;     // potential
@group(0) @binding(2) var<storage, read_write> fixd: array<u32>;    // 1 = conductor
@group(0) @binding(3) var<storage, read> pts: array<vec4f>;         // xyz in cells, w = potential
@group(0) @binding(4) var<storage, read_write> res: array<f32>;
fn ix(p: vec3i) -> u32 { let q = vec3u(clamp(p, vec3i(0), vec3i(g.n) - 1)); return q.x + g.n.x * (q.y + g.n.y * q.z); }
// Uniform field between the ground (1) and the charge layer at the top (0).
@compute @workgroup_size(4, 4, 4) fn init(@builtin(global_invocation_id) i: vec3u) { if (any(i >= g.n)) { return; } let k = ix(vec3i(i));
  phi[k] = 1.0 - f32(i.y) / f32(g.n.y - 1u); fixd[k] = select(0u, 1u, i.y == 0u || i.y == g.n.y - 1u); }
@compute @workgroup_size(8, 8, 4) fn relax(@builtin(global_invocation_id) j: vec3u) { let i = vec3u(j.x * 2u + ((j.y + j.z + g.parity) & 1u), j.y, j.z); if (any(i >= g.n)) { return; }
  let k = ix(vec3i(i)); if (fixd[k] != 0u) { return; } let p = vec3i(i);
  let s = phi[ix(p + vec3i(1,0,0))] + phi[ix(p - vec3i(1,0,0))] + phi[ix(p + vec3i(0,1,0))] + phi[ix(p - vec3i(0,1,0))] + phi[ix(p + vec3i(0,0,1))] + phi[ix(p - vec3i(0,0,1))];
  phi[k] += g.omega * (s / 6.0 - phi[k]); }
@compute @workgroup_size(64) fn conduct(@builtin(global_invocation_id) i: vec3u) { if (i.x >= g.count) { return; } let p = pts[i.x]; let k = ix(vec3i(round(p.xyz))); phi[k] = p.w; fixd[k] = 1u; }
@compute @workgroup_size(64) fn probe(@builtin(global_invocation_id) i: vec3u) { if (i.x >= g.count) { return; } let q = pts[i.x].xyz; let b = vec3i(floor(q)); let f = fract(q); var s = 0.0;
  for (var c = 0; c < 8; c++) { let o = vec3i(c & 1, (c >> 1) & 1, c >> 2); let w = mix(1.0 - f, f, vec3f(o)); s += w.x * w.y * w.z * phi[ix(b + o)]; } res[i.x] = s - pts[i.x].w; }
`;

/**
 * @param gpu Gpu
 * @param o.rng seeded generator   @param o.size [x,y,z] box in metres (y = height of the charge layer), centred on x,z = 0, ground at y = 0
 * @param o.start seed point   @param o.eta branching exponent   @param o.step mean leader step (m)   @param o.batch steps per potential solve
 * @param o.spread cone of candidate directions (rad-ish)   @param o.threshold breakdown field relative to the strongest tip
 * @returns { pos:[[x,y,z]], parent:Int32Array, birth:Float32Array (0..1 at contact), main:Uint8Array, load:Float32Array (metres of channel fed through a node), toGround:Float32Array }
 */
export async function growLeader(gpu, { rng, size = [2300, 1750, 2300], cell = 14, start = [0, 1500, 0], eta = 2.4, step = 21, batch = 6, sweeps = 14, drop = 0.05, maxNodes = 5000, contact = 55, fork = 5, spread = 0.85, threshold = 0.17 }) {
  const n = size.map((s) => Math.round(s / cell) + 1), cells = n[0] * n[1] * n[2], MAXC = 16384;
  const phi = gpu.buffer(cells * 4), fixd = gpu.buffer(cells * 4), pts = gpu.buffer(MAXC * 16), res = gpu.buffer(MAXC * 4);
  const omega = 2 / (1 + Math.PI / Math.max(...n) * 1.6);
  const U = (parity) => { const b = gpu.device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }); const set = (count) => { const d = new ArrayBuffer(32); new Uint32Array(d).set([...n, parity]); new Float32Array(d).set([cell, omega], 4); new Uint32Array(d)[6] = count; gpu.device.queue.writeBuffer(b, 0, d); }; set(0); return { b, set }; };
  const red = U(0), black = U(1), cu = U(0), pu = U(0), K = (e) => gpu.kernel({ code, entry: e, label: 'dbm-' + e }), init = K('init'), relax = K('relax'), conduct = K('conduct'), probe = K('probe');
  const cpts = gpu.buffer(4096 * 16), half = [Math.ceil(n[0] / 2), n[1], n[2]];
  const grid = (p) => [p[0] / cell + (n[0] - 1) / 2, p[1] / cell, p[2] / cell + (n[2] - 1) / 2];
  init.over({ g: red.b, phi, fixd }, n);

  const pos = [], parent = [], birth = [], pot = [], dirs = []; let cand = [], fresh = [], clock = 0;
  const add = (p, par, dir) => {
    const i = pos.length, v = par < 0 ? 0 : pot[par] + drop * V.dist(p, pos[par]) / size[1]; pos.push(p); parent.push(par); birth.push(clock); pot.push(v); dirs.push(dir);
    const a = par < 0 ? p : pos[par], m = Math.ceil(V.dist(a, p) / (cell * 0.6)) || 1; for (let k = 1; k <= m; k++) fresh.push([...grid(V.lerp(a, p, k / m)), v]);
    for (let k = 0; k < fork; k++) { const d = V.norm(V.mad(dir, rng.sphere(), spread * rng() ** 0.5)); cand.push({ i, d, L: step * (0.6 + 0.8 * rng()), e: 1 }); }
    return i;
  };
  add(start, -1, [0, -1, 0]); let hit = -1;
  while (pos.length < maxNodes && hit < 0) {
    const f = new Float32Array(fresh.length * 4); fresh.forEach((p, k) => f.set(p, k * 4)); gpu.flush(); gpu.write(cpts, f); cu.set(fresh.length); conduct.over({ g: cu.b, phi, fixd, pts: cpts }, fresh.length); fresh = [];
    for (let s = 0; s < (pos.length === 1 ? 160 : sweeps); s++) { relax.over({ g: red.b, phi, fixd }, half); relax.over({ g: black.b, phi, fixd }, half); }
    // the field that each candidate step would see
    if (cand.length > MAXC) { cand.sort((a, b) => b.e - a.e); cand.length = MAXC; }
    const reach = cell * 2.1, q = new Float32Array(cand.length * 4); cand.forEach((c, k) => q.set([...grid(V.mad(pos[c.i], c.d, reach)), pot[c.i]], k * 4));
    gpu.write(pts, q); pu.set(cand.length); probe.over({ g: pu.b, phi, pts, res }, cand.length); const e = await gpu.read(res, Float32Array, cand.length * 4);
    let top = 0, sum = 0; cand.forEach((c, k) => { c.e = Math.max(e[k], 0) / reach; top = Math.max(top, c.e); }); cand = cand.filter((c) => c.e > top * 0.12); for (const c of cand) sum += (c.w = Math.max(c.e / top - threshold, 0) ** eta); const dt = 1 / (sum * top);
    for (let b = 0; b < batch && cand.length; b++) {
      let r = rng() * sum, k = 0; while (k < cand.length - 1 && (r -= cand[k].w) > 0) k++; const c = cand[k]; sum -= c.w; cand[k] = cand[cand.length - 1]; cand.pop();
      const p = V.mad(pos[c.i], c.d, c.L); if (Math.abs(p[0]) > size[0] * 0.48 || Math.abs(p[2]) > size[2] * 0.48 || p[1] > start[1] + 150) continue;
      clock += dt; const id = add(p, c.i, c.d); if (p[1] < contact) { hit = id; break; }
    }
  }
  if (hit < 0) hit = pos.reduce((m, p, i) => (p[1] < pos[m][1] ? i : m), 0);
  const tHit = clock || 1; for (let i = 0; i < birth.length; i++) birth[i] /= tHit;
  // Upward connecting leader: starts on the ground once the downward tip is close, and meets it at t = 1.
  let a = hit; const from = pos[hit], foot = [from[0] + rng.range(-10, 10), 0, from[2] + rng.range(-10, 10)], m = 4; for (let k = 1; k <= m; k++) { const w = k / m, p = V.lerp(from, foot, w); if (k < m) { p[0] += rng.range(-3, 3); p[2] += rng.range(-3, 3); } pos.push(p); parent.push(a); birth.push(1 - 0.03 * w); a = pos.length - 1; }
  const N = pos.length, main = new Uint8Array(N), load = new Float32Array(N), toGround = new Float32Array(N); for (let i = a; i >= 0; i = parent[i]) main[i] = 1;
  for (let i = N - 1; i > 0; i--) load[parent[i]] += load[i] + V.dist(pos[i], pos[parent[i]]);
  for (let i = parent[a], c = a; i >= 0; c = i, i = parent[i]) toGround[i] = toGround[c] + V.dist(pos[i], pos[c]);
  for (let i = 1; i < N; i++) if (!main[i]) toGround[i] = toGround[parent[i]] + V.dist(pos[i], pos[parent[i]]);
  gpu.flush(); for (const b of [phi, fixd, pts, res, cpts, red.b, black.b, cu.b, pu.b]) b.destroy();
  return { pos, parent: Int32Array.from(parent), birth: Float32Array.from(birth), main, load, toGround, contact: a };
}
