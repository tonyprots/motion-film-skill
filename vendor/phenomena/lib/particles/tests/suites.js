import { rng } from '../../../core/math.js';
import { PrefixSum, RadixSort, NeighborGrid } from '../index.js';
import { over1D, LINEAR } from '../util.js';

const randU32 = (n, seed, mask = 0xffffffff) => { const a = new Uint32Array(n); let s = seed >>> 0; for (let i = 0; i < n; i++) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; a[i] = ((s ^ (s >>> 13)) >>> 0) & mask; } return a; };

export const suites = {
  async primitives({ gpu, log, check, time }) {
    for (const n of [1, 5, 1023, 1024, 1025, 65537, 3000001, 16000000]) {
      const src = randU32(n, n + 1, 1023), b = gpu.buffer(src), ps = new PrefixSum(gpu, n); ps.run(b, n); const o = await gpu.read(b, Uint32Array); let s = 0, bad = 0;
      for (let i = 0; i < n; i++) { if (o[i] !== s) bad++; s = (s + src[i]) >>> 0; } check(`prefix sum n=${n}`, !bad, `${bad} wrong`); ps.destroy(); b.destroy();
    }
    for (const [n, mask, bits] of [[2, 0xffffffff, 32], [1000, 0xffffffff, 32], [1025, 7, 32], [200003, 0xffffffff, 32], [1000000, 0xfffff, 20], [2000000, 0xffffffff, 32], [16000000, 0xffffffff, 32]]) {
      const src = randU32(n, n, mask), k = gpu.buffer(src), v = gpu.buffer(Uint32Array.from({ length: n }, (_, i) => i)), rs = new RadixSort(gpu, n); rs.run(k, v, n, { bits });
      const ko = await gpu.read(k, Uint32Array), vo = await gpu.read(v, Uint32Array); let bad = 0; const seen = new Uint8Array(n);
      for (let i = 0; i < n; i++) { if (src[vo[i]] !== ko[i] || seen[vo[i]]) bad++; seen[vo[i]] = 1; if (i && (ko[i] < ko[i - 1] || (ko[i] === ko[i - 1] && vo[i] < vo[i - 1]))) bad++; }
      check(`radix sort (order, permutation, stability) n=${n} bits=${bits}`, !bad, `${bad} wrong`); rs.destroy(); k.destroy(); v.destroy();
    }
    for (const n of [1e6, 4e6, 16e6]) {
      const src = gpu.buffer(randU32(n, 9)), k = gpu.buffer(n * 4), v = gpu.buffer(n * 4), rs = new RadixSort(gpu, n), ps = new PrefixSum(gpu, n);
      const c = await time(() => gpu.copy(src, k)); log(`${n / 1e6}M  scan ${(await time(() => ps.run(v, n))).toFixed(2)} ms   sort 32-bit ${((await time(() => { gpu.copy(src, k); rs.run(k, v, n); })) - c).toFixed(2)} ms   sort 16-bit ${((await time(() => { gpu.copy(src, k); rs.run(k, v, n, { bits: 16 }); })) - c).toFixed(2)} ms`);
      rs.destroy(); ps.destroy(); for (const b of [src, k, v]) b.destroy();
    }
  },
  async grid({ gpu, log, check, time }) {
    const n = 20000, h = 0.05, r = rng(4), p = new Float32Array(n * 4); for (let i = 0; i < n; i++) { p[i * 4] = r() * 1.0 - 0.5; p[i * 4 + 1] = r() * r(); p[i * 4 + 2] = r() - 0.5; p[i * 4 + 3] = i; }
    const want = new Uint32Array(n), wsum = new Float64Array(n); for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const a = p[i * 4] - p[j * 4], b = p[i * 4 + 1] - p[j * 4 + 1], c = p[i * 4 + 2] - p[j * 4 + 2]; if (Math.fround(a * a + b * b + c * c) < h * h) { want[i]++; } }
    const pos = gpu.buffer(p);
    const query = (g) => gpu.kernel({ label: 'query', code: /* wgsl */`${g.wgsl(1)}${LINEAR} @group(0) @binding(0) var<storage, read_write> res: array<u32>;
@compute @workgroup_size(64) fn main(@builtin(local_invocation_index) l: u32, @builtin(workgroup_id) w: vec3u, @builtin(num_workgroups) nw: vec3u) { let s = linGroup(w, nw) * 64u + l; if (s >= gridU.count) { return; } var c = 0u; ${g.loop('gridPos[s].xyz', 'c++;')} res[gridOrder[s]] = c; }` });
    for (const [name, o] of [['dense', { min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5] }], ['hash', {}]]) {
      const g = new NeighborGrid(gpu, { capacity: n, radius: h, ...o }); g.build(pos, n); const res = gpu.buffer(n * 4); over1D(query(g), { res, ...g.binds }, n); const got = await gpu.read(res, Uint32Array);
      let bad = 0; for (let i = 0; i < n; i++) if (Math.abs(got[i] - want[i]) > 1) bad++; let sg = 0, sw = 0; for (let i = 0; i < n; i++) { sg += got[i]; sw += want[i]; } check(`${name} grid vs brute force (${n} pts)`, !bad && Math.abs(sg - sw) < 20, `pairs ${sg} vs ${sw}`); g.destroy();
    }
    const N = 2e6, R = 0.012, big = new Float32Array(N * 4); for (let i = 0; i < N; i++) { big[i * 4] = r(); big[i * 4 + 1] = r(); big[i * 4 + 2] = r(); } const bp = gpu.buffer(big), res = gpu.buffer(N * 4);
    for (const [name, o] of [['dense', { min: [0, 0, 0], max: [1, 1, 1] }], ['hash', {}]]) { const g = new NeighborGrid(gpu, { capacity: N, radius: R, ...o }), q = query(g); g.build(bp, N); const tb = await time(() => g.build(bp, N)), tq = await time(() => over1D(q, { res, ...g.binds }, N)); log(`2M points, ~${(N * 4.18879 * R ** 3).toFixed(0)} neighbours: ${name} build ${tb.toFixed(2)} ms, query ${tq.toFixed(2)} ms`); g.destroy(); }
  },
};
suites.timing = async ({ gpu, log, time }) => {
  const n = 16e6, src = gpu.buffer(randU32(n, 9)), k = gpu.buffer(n * 4), v = gpu.buffer(n * 4), ps = new PrefixSum(gpu, n), rs = new RadixSort(gpu, n); gpu.copy(src, k); gpu.copy(src, v);
  const wall = async (f, reps) => { await gpu.read(k, Uint32Array, 16); const t = performance.now(); for (let i = 0; i < reps; i++) { f(); if (i % 20 === 19) gpu.flush(); } await gpu.read(k, Uint32Array, 16); return (performance.now() - t) / reps; };
  for (const [name, f] of [['scan', () => ps.run(k, n)], ['sort', () => rs.run(k, v, n)], ['copy64MB', () => gpu.copy(src, k)]]) log(`${name} 16M: stamps x2 ${(await time(f, 2)).toFixed(3)}  x20 ${(await time(f, 20)).toFixed(3)}  wall x100 ${(await wall(f, 100)).toFixed(3)}  wall x200 ${(await wall(f, 200)).toFixed(3)} ms`);
};
suites.points = async ({ gpu, log, check, time, view }) => {
  // Energy conservation: a grid of points over a black target must sum to the same flux whatever path renders them.
  const { PointRenderer } = await import('../index.js'); const W = 960, H = 540, n = 4096, r = rng(3), data = new Float32Array(n * 4); for (let i = 0; i < n; i++) { data[i * 4] = (r() - 0.5) * 3; data[i * 4 + 1] = (r() - 0.5) * 1.6; data[i * 4 + 2] = 0; }
  const { Host } = await import('../../../core/runner.js'); const { M } = await import('../../../core/math.js');
  const eye = [0, 0, 6], P = M.perspective(40 * Math.PI / 180, W / H, 0.05, 100), Vw = M.lookAt(eye, [0, 0, 0]), VP = M.mul(P, Vw);
  view.set({ viewProj: VP, invViewProj: M.invert(VP), view: Vw, proj: P, eye, right: [1, 0, 0], up: [0, 1, 0], fwd: [0, 0, -1], aspect: W / H, tanHalfFov: Math.tan(20 * Math.PI / 180), focus: 6, near: 0.05, far: 100, aperture: 0, frame: 0, sub: 0, subCount: 1, resolution: [W, H] });
  const target = gpu.texture({ size: [W, H], format: 'rgba16float' }), pts = gpu.buffer(data); const pr = new PointRenderer(gpu, { width: W, height: H, code: `@group(1) @binding(0) var<storage, read> pts: array<vec4f>; fn point(i: u32) -> Point { let p = pts[i]; return Point(p.xyz, 0.0, vec3f(1.0, 0.25, 40.0), vec3f(1.0, 0.4, 0.0)); }` });
  const sumK = gpu.kernel({ code: `@group(0) @binding(0) var t: texture_2d<f32>; @group(0) @binding(1) var<storage, read_write> o: array<vec4f>; @compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) g: vec3u) { let d = textureDimensions(t); if (all(g.xy < d)) { o[g.y * d.x + g.x] = textureLoad(t, g.xy, 0); } }` }), sb = gpu.buffer(W * H * 16);
  const want = [1, 0.25, 40].map((x) => x * n * (H / 1080) ** 2);
  for (const [name, o, tol] of [['in focus, bilinear', {}, 0.002], ['in focus, B-spline', { filter: 'bspline' }, 0.002], ['sampled bokeh r~4px', { aperture: 0.1, focus: 5, heroThreshold: 1e30 }, 0.01], ['sampled bokeh r~20px', { aperture: 0.5, focus: 5, heroThreshold: 1e30 }, 0.02], ['analytic discs', { aperture: 0.3, focus: 5, heroThreshold: 0 }, 0.02], ['analytic hexagon + rim', { aperture: 0.3, focus: 5, heroThreshold: 0, blades: 6, rim: 0.6 }, 0.02], ['sampled streaks', { shutter: 0.1, heroThreshold: 1e30 }, 0.01], ['analytic streaks', { shutter: 0.5, aperture: 0.05, focus: 5, heroThreshold: 0, maxTaps: 8 }, 0.02]]) {
    gpu.pass(target).end(); pr.render({ target, view, binds: { pts }, count: n, ...o }); sumK.over({ t: target, o: sb }, W, H); const px = await gpu.read(sb), s = [0, 0, 0]; for (let i = 0; i < W * H; i++) for (let c = 0; c < 3; c++) s[c] += px[i * 4 + c];
    const e = s.map((x, c) => x / want[c] - 1); check(`flux, ${name}`, e.every((x) => Math.abs(x) < tol), e.map((x) => (100 * x).toFixed(2) + '%').join(' ') + `  heroes ${await pr.heroCount()}`);
  }
  // overflow: one pixel receiving far more than 2^16
  const one = gpu.buffer(new Float32Array([0, 0, 0, 0])); const hot = new PointRenderer(gpu, { width: W, height: H, code: `@group(1) @binding(0) var<storage, read> pts: array<vec4f>; fn point(i: u32) -> Point { return Point(pts[0].xyz, 0.0, vec3f(4.0), vec3f(0.0)); }` });
  gpu.pass(target).end(); hot.render({ target, view, binds: { pts: one }, count: 100000 }); const a = await gpu.read(hot.acc, Uint32Array); let tot = 0; for (let i = 0; i < W * H * 3; i += 3) tot += a[i] / 65536 + a[i + hot.hiOff] * 65536; check('fixed-point carry', Math.abs(tot / (400000 * 0.25) - 1) < 1e-3, `${tot.toFixed(1)} of ${100000}`);
};
const setup = async (gpu, view, W, H, { sub = 0, subCount = 1, jitter = [0, 0], fov = 40, eye = [0, 0, 6] } = {}) => {
  const { M } = await import('../../../core/math.js'), P = M.perspective(fov * Math.PI / 180, W / H, 0.05, 100); P[8] = -jitter[0]; P[9] = -jitter[1]; const Vw = M.lookAt(eye, [0, 0, 0]), VP = M.mul(P, Vw);
  view.set({ viewProj: VP, invViewProj: M.invert(VP), view: Vw, proj: P, eye, right: [1, 0, 0], up: [0, 1, 0], fwd: [0, 0, -1], aspect: W / H, tanHalfFov: Math.tan(fov * Math.PI / 360), focus: 6, near: 0.05, far: 100, aperture: 0, frame: 0, sub, subCount, seed: sub + 1, resolution: [W, H], jitter });
  return 0.5 * H / (Math.tan(fov * Math.PI / 360) * eye[2]); // pixels per metre at the origin
};
const readTex = (gpu, W, H) => { const k = gpu.kernel({ label: 'readTex', code: `@group(0) @binding(0) var t: texture_2d<f32>; @group(0) @binding(1) var<storage, read_write> o: array<vec4f>; @compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) g: vec3u) { let d = textureDimensions(t); if (all(g.xy < d)) { o[g.y * d.x + g.x] = textureLoad(t, g.xy, 0); } }` }), b = gpu.buffer(W * H * 16); return async (t) => { k.over({ t, o: b }, W, H); return gpu.read(b); }; };

suites.strands = async ({ gpu, log, check, wall: time, view }) => {
  const { StrandRenderer, LightRig, strandBuffer } = await import('../index.js'); const W = 960, H = 540, n = 400, P = 16, r = rng(8), px = await setup(gpu, view, W, H), read = readTex(gpu, W, H), target = gpu.texture({ size: [W, H], format: 'rgba16float' });
  const rig = new LightRig(gpu, { size: 2048, layers: 8, lights: 1 }).set({ center: [0, 0, 0], radius: 2.5, lights: [{ dir: [0, 0, 1], color: [0, 0, 0] }] });
  const emit = `fn strandMaterial(s: u32, u: f32, p: vec3f) -> Fibre { return Fibre(vec3f(0.0), 0.5, 0.0, 1.0, 0.0, 0.0, vec3f(1.0)); }`, sr = new StrandRenderer(gpu, { width: W, height: H, points: P, rig, code: strandBuffer(P) + emit });
  for (const wpx of [0.05, 0.3, 1, 3, 8]) { // disjoint curved strands: sum of coverage must equal projected area = width * arc length
    const m = 40, d = new Float32Array(m * P * 4), rad = wpx / px / 2; let area = 0; for (let s = 0; s < m; s++) { const y0 = (s - m / 2 + 0.5) * 0.095, a = r() * 0.02; let last = null; for (let i = 0; i < P; i++) { const x = (i / (P - 1) - 0.5) * 3, y = y0 + a * Math.sin(x * 4 + s); d.set([x, y, 0, rad], (s * P + i) * 4); if (last) area += Math.hypot(x - last[0], y - last[1]) * px * wpx * Math.hypot(1, y / 6); /* a cylinder off the view axis projects 1/cos(theta) wider */ last = [x, y]; } }
    const pts = gpu.buffer(d); sr.set({ strands: m, binds: { pts } }); let sum = 0; const N = 32; for (let k = 0; k < N; k++) { await setup(gpu, view, W, H, { sub: k, subCount: N, jitter: [(r() * 2 - 1) / W, (r() * 2 - 1) / H] }); rig.update({ view, casters: [sr] }); gpu.pass(target).end(); sr.render({ target, view }); const o = await read(target); for (let i = 0; i < W * H; i++) sum += o[i * 4] / N; }
    check(`coverage energy, strands ${wpx} px wide`, Math.abs(sum / area - 1) < 0.01, `${(100 * (sum / area - 1)).toFixed(2)}%`); pts.destroy();
  }
  // statistical transmittance of a random mat of parallel-plane threads: T = (1 - w/D)^n for independent uniform positions
  for (const [cnt, w] of [[300, 0.0006], [600, 0.004], [1200, 0.004]]) {
    const D = 4, d = new Float32Array(cnt * P * 4); for (let s = 0; s < cnt; s++) { const y = (r() - 0.5) * D, z = r() * 0.8; for (let i = 0; i < P; i++) d.set([(i / (P - 1) - 0.5) * 6, y, z, w / 2], (s * P + i) * 4); }
    const pts = gpu.buffer(d); sr.set({ strands: cnt, binds: { pts } }); rig.update({ view, casters: [sr], sub: 0, subCount: 1 });
    const res = gpu.buffer(65536 * 4), k = gpu.kernel({ label: 'probe', code: `${rig.wgsl(0, 0)}\n#include <hash>\n@group(1) @binding(0) var<storage, read_write> res: array<f32>; @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) { let q = vec2f(hash11(g.x), hash11(g.x + 99999u)); res[g.x] = rigTransmittance(0u, vec3f((q - 0.5) * 3.0, -0.5), 0.0, hash11(g.x + 7u)); }` });
    k.over({ ...rig.binds, res }, 65536); const o = await gpu.read(res); let m = 0; for (const x of o) m += x / o.length; const want = (1 - w / D) ** cnt; check(`shadow transmittance, ${cnt} threads ${(w / (5 / 2048)).toFixed(2)} texel wide`, Math.abs(m - want) < 0.035, `${m.toFixed(3)} vs ${want.toFixed(3)}`);
  }
  // throughput
  const N = 40000, big = new Float32Array(N * 96 * 4); for (let s = 0; s < N; s++) { const x = (r() - 0.5) * 3, z = (r() - 0.5) * 1.5, k = r() * 6; for (let i = 0; i < 96; i++) big.set([x + 0.1 * Math.sin(i * 0.1 + k), (i / 95 - 0.5) * 3, z + 0.1 * Math.cos(i * 0.13 + k), 0.0015], (s * 96 + i) * 4); }
  const W2 = 1920, H2 = 1080, t2 = gpu.texture({ size: [W2, H2], format: 'rgba16float' }), pts = gpu.buffer(big), s2 = new StrandRenderer(gpu, { width: W2, height: H2, points: 96, rig, code: strandBuffer(96) }); rig.set({ center: [0, 0, 0], radius: 2.3, lights: [{ dir: [1, 1, 1], color: [3, 3, 3] }] }); await setup(gpu, view, W2, H2); s2.set({ strands: N, binds: { pts } });
  log(`3.8M segments at 1080p: opacity map 2048^2x8 ${(await time(() => rig.update({ view, casters: [s2] }))).toFixed(1)} ms per light, shading ${(await time(() => s2.render({ target: t2, view }))).toFixed(1)} ms`);
  gpu.pass(t2).end(); s2.render({ target: t2, view }); const chk = await readTex(gpu, W2, H2)(t2); let cov = 0; for (let i = 3; i < chk.length; i += 4) cov += chk[i]; log(`benchmark frame coverage ${(100 * cov / (W2 * H2)).toFixed(1)}% of pixels, verts ${s2.verts} x ${s2.strands}`);
};
suites.spheres = async ({ gpu, log, check, wall: time, view }) => {
  const { SphereRenderer, LightRig } = await import('../index.js'); const W = 960, H = 540, px = await setup(gpu, view, W, H), read = readTex(gpu, W, H), target = gpu.texture({ size: [W, H], format: 'rgba16float' }), depth = gpu.texture({ size: [W, H], format: 'depth32float' });
  const rig = new LightRig(gpu, { size: 1024, layers: 8, lights: 1 }).set({ center: [0, 0, 0], radius: 2, lights: [{ dir: [0, 0, 1], color: [Math.PI, Math.PI, Math.PI] }] });
  const sp = new SphereRenderer(gpu, { width: W, height: H, rig, code: `fn grainMaterial(i: u32, p: vec3f, n: vec3f, l: vec3f) -> Surface { return Surface(vec3f(0.0), 1.0, 0.0, n, vec3f(1.0, p.z, 0.0)); }` });
  const R = 0.7, g = gpu.buffer(new Float32Array([0.9, 0.3, 0, R])); sp.set({ count: 1, binds: { grains: g }, ao: 0 }); rig.update({ view, casters: [sp] }); gpu.pass(target, { depth }).end(); sp.render({ target, view, depth }); const o = await read(target);
  let bad = 0, area = 0, truth = 0; const f = 0.5 * H / Math.tan(20 * Math.PI / 180); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let dx = (x + 0.5 - W / 2) / f, dy = -(y + 0.5 - H / 2) / f, dz = -1; const L = Math.hypot(dx, dy, dz); dx /= L; dy /= L; dz /= L; const ox = -0.9, oy = -0.3, oz = 6, b = ox * dx + oy * dy + oz * dz, D = b * b - (ox * ox + oy * oy + oz * oz - R * R); const i = (y * W + x) * 4; if (D > 0) { truth++; const z = 6 + dz * (-b - Math.sqrt(D)); if (o[i] === 1 && Math.abs(o[i + 1] - z) > 2e-3) bad++; } if (o[i] > 0) area++; }
  check('sphere silhouette (perspective)', Math.abs(area - truth) <= 4, `${area} vs ${truth} px`); check('sphere surface position', !bad, `${bad} px off by > 2 mm`);
  const N = 1e6, q = rng(2), b = new Float32Array(N * 4); for (let i = 0; i < N; i++) b.set([(q() - 0.5) * 3, (q() - 0.5) * 2, (q() - 0.5) * 2, 0.006], i * 4); const big = gpu.buffer(b), t2 = gpu.texture({ size: [1920, 1080], format: 'rgba16float' }), d2 = gpu.texture({ size: [1920, 1080], format: 'depth32float' }), s2 = new SphereRenderer(gpu, { width: 1920, height: 1080, rig }); await setup(gpu, view, 1920, 1080); s2.set({ count: N, binds: { grains: big } });
  log(`1M grains at 1080p: opacity map 1024^2x8 ${(await time(() => rig.update({ view, casters: [s2] }))).toFixed(1)} ms per light, visibility + shading ${(await time(() => s2.render({ target: t2, view, depth: d2, depthLoad: false }))).toFixed(1)} ms`);
};
suites.pointspeed = async ({ gpu, log, wall: time, view }) => {
  const { PointRenderer } = await import('../index.js'); const W = 1920, H = 1080, N = 20e6, r = rng(3), d = new Float32Array(N * 4); for (let i = 0; i < N * 4; i += 4) { d[i] = (r() - 0.5) * 6; d[i + 1] = (r() - 0.5) * 3.4; d[i + 2] = (r() - 0.5) * 2; } const pts = gpu.buffer(d), t = gpu.texture({ size: [W, H], format: 'rgba16float' }); await setup(gpu, view, W, H);
  const pr = new PointRenderer(gpu, { width: W, height: H, code: `@group(1) @binding(0) var<storage, read> pts: array<vec4f>; fn point(i: u32) -> Point { return Point(pts[i].xyz, 0.0, vec3f(0.02), vec3f(0.0)); }` });
  for (const [name, o] of [['in focus bilinear', {}], ['in focus B-spline', { filter: 'bspline' }], ['bokeh, 12 taps', { aperture: 0.1, focus: 4 }]]) for (const n of [5e6, 20e6]) log(`${name}, ${n / 1e6}M points: ${(await time(() => pr.render({ target: t, view, binds: { pts }, count: n, ...o }))).toFixed(1)} ms`);
};
suites.collapse = async ({ gpu, log, check }) => {
  // Granular column collapse. Lube et al. 2004 (experiments): r_inf = r0 (1 + 1.24 a) for a = h/r0 < 1.7. Also: no volume loss while settled.
  const { GrainSim } = await import('../demo/grains.js'); const n = 60000, sim = new GrainSim(gpu, { count: n }), dt = 1 / 3000, r0 = 0.45, prof = async () => { const p = await gpu.read(sim.pos), R = [], Y = []; let ov = 0; for (let i = 0; i < n; i++) { R.push(Math.hypot(p[i * 4], p[i * 4 + 2])); Y.push(p[i * 4 + 1]); if (!(Math.abs(p[i * 4 + 1]) < 5)) ov++; } R.sort((a, b) => a - b); Y.sort((a, b) => a - b); return { r: R[Math.floor(n * 0.98)], h: Y[Math.floor(n * 0.995)], bad: ov, p }; };
  for (let i = 0; i < 450; i++) { sim.step(dt, 4); if (i % 30 === 29) await gpu.sync(); } const a = await prof(); let vg = 0; for (let i = 0; i < n; i++) vg += 4.18879 * a.p[i * 4 + 3] ** 3; const phi = vg / (Math.PI * r0 * r0 * a.h); check('settled column packing fraction 0.55..0.70', phi > 0.55 && phi < 0.70, phi.toFixed(3));
  sim.release(); for (let i = 0; i < 3000; i++) { sim.step(dt, 4); if (i % 30 === 29) await gpu.sync(); if (i % 600 === 599) { const q = await prof(); log(`t=${((i + 1) * dt).toFixed(2)}  r98=${q.r.toFixed(3)} h=${q.h.toFixed(3)} invalid=${q.bad}`); } }
  const b = await prof(), asp = a.h / r0, want = r0 * (1 + 1.24 * asp); log(`aspect ${asp.toFixed(2)}: run-out (98% radius) ${b.r.toFixed(3)}, experimental law ${want.toFixed(3)}, ratio ${(b.r / want).toFixed(2)}`);
};
suites.camera = async ({ gpu, check, view }) => {
  // core cameraRay() must invert the raster projection for any jitter + lens shear (host lens:'global').
  const { M, V } = await import('../../../core/math.js'), r = rng(6), W = 1920, H = 1080, th = Math.tan(20 * Math.PI / 180), asp = W / H, F = 3, right = V.norm([0.8, 0, -0.6]), fwd = V.norm([-0.6, -0.2, -0.8]), up = V.norm(V.cross(right, fwd)), R = V.cross(fwd, up); let worst = 0;
  const pts = new Float32Array(4096 * 4), out = gpu.buffer(4096 * 4), pb = gpu.buffer(pts.byteLength);
  const k = gpu.kernel({ label: 'ray-check', code: `\n#include <view>\n@group(0) @binding(0) var<uniform> view: View; @group(0) @binding(1) var<storage, read> p: array<vec4f>; @group(0) @binding(2) var<storage, read_write> o: array<f32>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) { let c = view.viewProj * vec4f(p[g.x].xyz, 1.0); let uv = c.xy / c.w * vec2f(0.5, -0.5) + 0.5; let ray = cameraRay(view, uv, vec2f(0.5)); let d = normalize(p[g.x].xyz - ray.o); o[g.x] = length(cross(ray.d, d)) / (2.0 * view.tanHalfFov / view.resolution.y); }` });
  for (let t = 0; t < 8; t++) {
    const jn = [(r() - 0.5) * 2 / W, (r() - 0.5) * 2 / H], ox = (r() - 0.5) * 0.1, oy = (r() - 0.5) * 0.1, eye = V.add(V.add([1, 2, 3], V.mul(R, ox)), V.mul(up, oy)), P = M.perspective(40 * Math.PI / 180, asp, 0.05, 500); P[8] = -jn[0] - ox / (F * th * asp); P[9] = -jn[1] - oy / (F * th); const Vw = M.basis(eye, R, up, fwd), VP = M.mul(P, Vw);
    view.set({ viewProj: VP, invViewProj: M.invert(VP), view: Vw, proj: P, eye, right: R, up, fwd, aspect: asp, tanHalfFov: th, focus: F, near: 0.05, far: 500, aperture: 0, jitter: jn, resolution: [W, H] });
    for (let i = 0; i < 4096; i++) { const z = 0.5 + r() * 10, x = (r() * 2 - 1) * z * th * asp, y = (r() * 2 - 1) * z * th; pts.set(V.add(V.add(V.add(eye, V.mul(R, x)), V.mul(up, y)), V.mul(fwd, z)), i * 4); } gpu.flush(); gpu.write(pb, pts); k.over({ view, p: pb, o: out }, 4096); for (const e of await gpu.read(out)) worst = Math.max(worst, e);
  }
  check('cameraRay inverts the raster projection (jitter + lens shear)', worst < 0.05, `worst ${worst.toFixed(4)} px`);
};
suites.misc = async ({ gpu, log, check, view }) => {
  const { PointRenderer, NeighborGrid, FIBRE_BSDF, STRAND_STRUCT } = await import('../index.js'); const W = 960, H = 540, r = rng(12); await setup(gpu, view, W, H);
  // occlusion: half the points lie behind a depth buffer cleared to the depth of the plane z = 0
  const n = 4000, d = new Float32Array(n * 4); for (let i = 0; i < n; i++) d.set([(r() - 0.5) * 3, (r() - 0.5) * 1.6, i & 1 ? 0.5 : -0.5, 0], i * 4); const pts = gpu.buffer(d), t = gpu.texture({ size: [W, H], format: 'rgba16float' }), z = gpu.texture({ size: [W, H], format: 'depth32float' }), P = view.values.proj, read = readTex(gpu, W, H);
  const pr = new PointRenderer(gpu, { width: W, height: H, code: '@group(1) @binding(0) var<storage, read> pts: array<vec4f>; fn point(i: u32) -> Point { return Point(pts[i].xyz, 0.0, vec3f(8.0), vec3f(0.0)); }' });
  for (const [name, o] of [['in focus', {}], ['sampled bokeh', { aperture: 0.2, focus: 5, heroThreshold: 1e30 }], ['analytic discs', { aperture: 0.2, focus: 5, heroThreshold: 0 }]]) { gpu.pass([], { depth: z, depthClear: -P[10] + P[14] / 6 }).end(); gpu.pass(t).end(); pr.render({ target: t, view, binds: { pts }, count: n, depth: z, ...o }); const px = await read(t); let s = 0; for (let i = 0; i < W * H; i++) s += px[i * 4]; const q = s / (8 * n * 0.25); check(`depth occlusion, ${name}`, Math.abs(q - 0.5) < 0.01, `${(q * 100).toFixed(2)}% of the flux visible (50% expected)`); }
  // grid: reorder + setRadius
  const g = new NeighborGrid(gpu, { capacity: n, radius: 0.1, min: [-1.5, -1, -0.6], max: [1.5, 1, 0.6] }), dst = gpu.buffer(n * 16); g.setRadius(0.17); g.build(pts, n); g.reorder(pts, dst, 16); const a = await gpu.read(dst), b = await gpu.read(g.sorted); let bad = 0; for (let i = 0; i < n * 4; i++) if (a[i] !== b[i]) bad++;
  const cnt = gpu.buffer(16), k = gpu.kernel({ label: 'cnt', code: `${g.wgsl(1)} @group(0) @binding(0) var<storage, read_write> c: atomic<u32>; @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) q0: vec3u) { let s = q0.x; if (s >= gridU.count) { return; } var m = 0u; ${g.loop('gridPos[s].xyz', 'm++;')} atomicAdd(&c, m); }` }); k.over({ c: cnt, ...g.binds }, n); const got = (await gpu.read(cnt, Uint32Array))[0]; let want = 0; for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const x = d[i * 4] - d[j * 4], y = d[i * 4 + 1] - d[j * 4 + 1], w = d[i * 4 + 2] - d[j * 4 + 2]; if (x * x + y * y + w * w < 0.17 * 0.17) want++; } check('grid reorder + setRadius', !bad && Math.abs(got - want) <= 2, `pairs ${got} vs ${want}`);
  // furnace: directional albedo of the hair BSDF under uniform light, for white and brown fibres
  const f = gpu.buffer(64 * 16), hk = gpu.kernel({ label: 'furnace', code: `\n#include <sampling>\n${STRAND_STRUCT}${FIBRE_BSDF} @group(0) @binding(0) var<storage, read_write> o: array<vec4f>; @compute @workgroup_size(1) fn main(@builtin(global_invocation_id) q: vec3u) { let th = (f32(q.x % 8u) + 0.5) / 8.0 * 1.4; let V = vec3f(sin(th), cos(th), 0.0); let white = q.x < 8u; let c = select(vec3f(0.4, 0.2, 0.08), vec3f(1.0), white); let m = Fibre(c, 0.3, 1.0, 0.0, 0.0, 0.0, vec3f(0.0)); var m2 = m; m2.scatter = 1.0; var s = vec3f(0.0); var s2 = 0.0; for (var i = 0u; i < 40000u; i++) { let L = fib(f32(i), 40000.0); s += hairBsdf(vec3f(1.0, 0.0, 0.0), V, L, m); s2 += hairBsdf(vec3f(1.0, 0.0, 0.0), V, L, m2).x; } o[q.x] = vec4f(s, s2) * 4.0 * PI / 40000.0; }` });
  hk.over({ o: f }, 16); const e = await gpu.read(f); for (const [nm, o] of [['white', 0], ['brown', 8]]) log(`hair albedo ${nm}, inclination 5..75 deg: single ${Array.from({ length: 8 }, (_, i) => e[(o + i) * 4].toFixed(2)).join(' ')} | +multiple ${Array.from({ length: 8 }, (_, i) => e[(o + i) * 4 + 3].toFixed(2)).join(' ')}`); let mx = 0; for (let i = 0; i < 8; i++) mx = Math.max(mx, e[i * 4]); check('hair BSDF, single scattering does not create energy', mx <= 1.02, `max albedo ${mx.toFixed(3)}`);
};
