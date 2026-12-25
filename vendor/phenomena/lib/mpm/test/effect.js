/**
 * Numerical validation of lib/mpm. Run one test per "shot":
 *   node tools/render.mjs lib/mpm/test still --shot svd --w 64 --h 64 --verbose
 */
import { MPM, materials, svdWGSL } from '../index.js';
const log = (...a) => console.log('[mpm] ' + a.join(' ')), f = (x, n = 4) => (Array.isArray(x) ? '(' + x.map((y) => f(y, n)).join(', ') + ')' : Math.abs(x) > 1e4 || (Math.abs(x) < 1e-3 && x) ? x.toExponential(2) : x.toFixed(n));
const run = async (s, T) => { const n = Math.round(T / s.dt); for (let i = 0; i < n; i++) { s.step(); if (i % 64 === 63) await s.gpu.sync(); } await s.gpu.sync(); return n; };
const OPEN = { floor: { mode: 'open' }, sides: { mode: 'open' }, ceiling: { mode: 'open' } };

const tests = {
  async svd(gpu, rng) {
    const n = 1 << 16, d = new Float32Array(n * 12); for (let i = 0; i < n; i++) { const amp = [1, 0.01, 1e-4, 3][i & 3]; for (let k = 0; k < 9; k++) d[i * 12 + Math.floor(k / 3) * 4 + (k % 3)] = (k % 4 === 0 && (i & 3) !== 3 ? 1 : 0) + amp * (rng() * 2 - 1); }
    const A = gpu.buffer(d), E = gpu.buffer(n * 16);
    gpu.kernel({ label: 'svdtest', code: svdWGSL + `@group(0) @binding(0) var<storage, read> a: array<mat3x3f>; @group(0) @binding(1) var<storage, read_write> e: array<vec4f>;
      fn mx(m: mat3x3f) -> f32 { let q = max(abs(m[0]), max(abs(m[1]), abs(m[2]))); return max(q.x, max(q.y, q.z)); }
      @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) { let F = a[id.x]; let s = svd3(F); let I = mat3x3f(1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0); e[id.x] = vec4f(mx(udvt(s.U, s.s, s.V) - F) / mx(F), mx(transpose(s.U) * s.U - I), mx(transpose(s.V) * s.V - I), determinant(s.U)); }` }).over({ a: A, e: E }, n);
    const e = await gpu.read(E); const m = [0, 0, 0, 0], a = [0, 0, 0]; for (let i = 0; i < n; i++) { for (let k = 0; k < 3; k++) { m[k] = Math.max(m[k], e[i * 4 + k]); a[k] += e[i * 4 + k] / n; } m[3] = Math.max(m[3], Math.abs(e[i * 4 + 3] - 1)); }
    log('svd: 65536 random matrices. max |USV^T-F|/|F|', f(m[0]), 'mean', f(a[0]), ' max |U^TU-I|', f(m[1]), '|V^TV-I|', f(m[2]), '|det U - 1|', f(m[3]));
  },
  async conserve(gpu) {
    for (const [name, mat] of [['neo-Hookean', materials.elastic({ E: 5e4, nu: 0.3 })], ['corotated', materials.elastic({ model: 'corotated', E: 5e4, nu: 0.3 })], ['fluid', materials.fluid()], ['snow', materials.snow()], ['clay', materials.clay()]]) {
      const s = new MPM(gpu, { bounds: { min: [0, 0, 0], max: [1, 1, 1] }, dx: 1 / 64, capacity: 200000, materials: { m: mat }, gravity: [0, 0, 0], walls: OPEN });
      // spinning, translating block in free space
      await s.add({ sdf: 'sdBox(p - vec3f(0.45, 0.45, 0.5), vec3f(0.15, 0.1, 0.12))', min: [0.2, 0.2, 0.2], max: [0.8, 0.8, 0.8], velocity: 'vec3f(0.2, 0.1, 0.0) + cross(vec3f(0.0, 0.0, 4.0), p - vec3f(0.45, 0.45, 0.5))' });
      const L = (o) => { let l = 0; const V = o.momentum.map((x) => x / o.mass); for (let i = 0; i < o.count; i++) { const x = o.positions[i * 4] - o.com[0], y = o.positions[i * 4 + 1] - o.com[1]; l += x * (o.velocities[i * 4 + 1] - V[1]) - y * (o.velocities[i * 4] - V[0]); } return l; };
      const a = await s.stats(), n = await run(s, 0.4), b = await s.stats(); let m = 0; const g = await gpu.read(s.grid, Float32Array); for (let i = 3; i < g.length; i += 4) m += g[i];
      log(`conserve ${name}: ${a.count} particles, ${n} steps. grid mass/particle mass ${f(m / a.count, 7)}; momentum ${f(a.momentum)} -> ${f(b.momentum)}; angular ratio ${f(L(b) / L(a))}; kinetic ratio ${f(b.kinetic / a.kinetic)}; COM error ${f(b.com.map((x, i) => x - a.com[i] - 0.4 * a.momentum[i] / a.mass), 6)}; bad ${b.bad}`); s.destroy();
    }
  },
  async hydrostatic(gpu) {
    const s = new MPM(gpu, { bounds: { min: [0, 0, 0], max: [0.4, 0.8, 0.4] }, dx: 1 / 80, capacity: 400000, materials: { water: materials.fluid({ soundSpeed: 30 }) }, walls: { floor: { mode: 'slip', friction: 0 } } });
    await s.add({ min: [0, 0, 0], max: [0.2, 0.4, 0.4], material: 'water' }); const a = await s.stats();
    for (const T of [1, 2, 3, 4]) { await run(s, 1); const b = await s.stats(); const h = []; for (let i = 0; i < b.count; i++) h.push(b.positions[i * 4 + 1]); h.sort((x, y) => x - y); let in0 = 0, k = 0; for (let i = 0; i < b.count; i++) { const y = b.positions[i * 4 + 1]; if (y > 0.05 && y < 0.15) { in0 += b.positions[i * 4 + 3]; k++; } }
      log(`dam break t=${T}s: expected level 0.2000 m, measured ${f(h[Math.floor(h.length * 0.995)])} (2x mean height ${f(2 * b.com[1])}); interior density ratio ${f(in0 / k)}; kinetic/potential ${f(b.kinetic / (b.mass * 9.81 * b.com[1]))}; bad ${b.bad}`); }
    s.destroy();
  },
  async film(gpu) {
    // viscous film on a sticky plate driven by tangential gravity: u(h) = rho g h^2 / (2 eta)
    for (const [n, m, eta] of [['Newtonian fluid', materials.fluid({ soundSpeed: 20, viscosity: 20 }), 20], ['viscous (Maxwell)', materials.viscous({ density: 1000, E: 4e4, viscosity: 20 }), 20], ['viscous x10', materials.viscous({ density: 1000, E: 4e4, viscosity: 200 }), 200]]) {
      const s = new MPM(gpu, { bounds: { min: [0, 0, 0], max: [4, 0.4, 0.1] }, dx: 1 / 80, capacity: 900000, materials: { m }, gravity: [1, -4, 0], walls: { floor: { mode: 'sticky' }, sides: { mode: 'slip', friction: 0 } } });
      const H = 0.2; await s.add({ min: [0, 0, 0], max: [4, H, 0.1] }); const Tm = 0.4; await run(s, Tm); const b = await s.stats(); let u = 0, k = 0; for (let i = 0; i < b.count; i++) if (Math.abs(b.positions[i * 4] - 2) < 0.2 && b.positions[i * 4 + 1] > H - 0.02) { u += b.velocities[i * 4]; k++; }
      log(`film ${n}: eta ${eta}, surface speed ${f(u / k, 5)} m/s, analytic (transient series) ${f(1000 * H * H / (2 * eta) * (1 - [0, 1, 2, 3].reduce((q, n) => q + 32 / Math.PI ** 3 * (-1) ** n / (2 * n + 1) ** 3 * Math.exp(-((2 * n + 1) ** 2) * Math.PI ** 2 / 4 * eta / 1000 / H / H * Tm), 0)), 5)}; dt ${f(s.dt)} bad ${b.bad}`); s.destroy(); }
  },
  async heat(gpu) {
    const kap = 2e-3, s = new MPM(gpu, { bounds: { min: [0, 0, 0], max: [1, 0.2, 0.2] }, dx: 1 / 64, capacity: 200000, materials: { m: materials.elastic({ E: 2e4, nu: 0.2, diffusivity: kap }) }, gravity: [0, 0, 0], heat: true });
    await s.add({ min: [0, 0, 0], max: [1, 0.2, 0.2], temperature: '300.0 + 1000.0 * exp(-(p.x - 0.5) * (p.x - 0.5) / (2.0 * 0.01))' });
    const v = async () => { const o = await s.stats(); let a = 0, b = 0; for (let i = 0; i < o.count; i++) { const t = o.velocities[i * 4 + 3] - 300, x = o.positions[i * 4] - 0.5; a += t; b += t * x * x; } return [a, b / a]; }; const a = await v(); await run(s, 1); const b = await v();
    log(`heat: variance growth ${f((b[1] - a[1]) / (2 * kap * s.time))} x analytic, energy ratio ${f(b[0] / a[0], 6)}`); s.destroy();
  },
  async repose(gpu) {
    for (const phi of [25, 35, 42]) {
      const s = new MPM(gpu, { bounds: { min: [0, 0, 0], max: [1.2, 0.45, 1.2] }, dx: 1 / 100, capacity: 600000, materials: { sand: materials.sand({ friction: phi, E: 2e5 }) }, walls: { floor: { friction: 0.6 } } });
      const r0 = 0.12, h0 = 0.24; await s.add({ sdf: `length(p.xz - 0.6) - ${r0}`, min: [0.4, 0, 0.4], max: [0.8, h0, 0.8], material: 'sand' }); const a = await s.stats(); await run(s, 1.5); const b = await s.stats();
      const N = 60, dr = 0.01, top = new Array(N).fill(0).map(() => []); for (let i = 0; i < b.count; i++) { const r = Math.hypot(b.positions[i * 4] - 0.6, b.positions[i * 4 + 2] - 0.6), k = Math.floor(r / dr); if (k < N) top[k].push(b.positions[i * 4 + 1]); }
      const hs = top.map((t) => { t.sort((x, y) => x - y); return t.length > 20 ? t[Math.floor(t.length * 0.97)] : 0; }); let rinf = 0; hs.forEach((h, k) => { if (h > 0.012) rinf = (k + 1) * dr; });
      const vol = hs.reduce((q, h, k) => q + Math.PI * dr * dr * (2 * k + 1) * h, 0), i0 = 4, i1 = Math.floor(rinf * 0.7 / dr); let sx = 0, sy = 0, sxx = 0, sxy = 0, n = 0; for (let k = i0; k <= i1; k++) { const x = k * dr; sx += x; sy += hs[k]; sxx += x * x; sxy += x * hs[k]; n++; } const slope = -(n * sxy - sx * sy) / (n * sxx - sx * sx);
      log(`repose phi=${phi}: ${b.count} particles, dt ${f(s.dt)}. height ${f(hs[0], 3)}, runout ${f(rinf, 3)} (Lube 2004 for a=${h0 / r0}: ${f(r0 * (1 + (h0 / r0 < 1.7 ? 1.24 * h0 / r0 : 1.6 * Math.sqrt(h0 / r0))), 3)}), flank slope ${f(Math.atan(slope) * 57.2958, 1)} deg, heap/initial volume ${f(vol / (Math.PI * r0 * r0 * h0), 3)}, max speed ${f(b.maxSpeed)}, bad ${b.bad}`); log('  profile mm: ' + hs.slice(0, 40).map((h) => Math.round(h * 1000)).join(' ')); s.destroy();
    }
  },
  async moving(gpu) {
    // a wall sweeping at 0.5 m/s must carry a block with it; the velocity is supplied through a caller-owned uniform
    const col = gpu.uniforms('Plate', { x: 'f32', v: 'f32' }), v = 0.5, s = new MPM(gpu, { bounds: { min: [0, 0, 0], max: [1, 0.3, 0.3] }, dx: 1 / 100, capacity: 100000, materials: { m: materials.elastic({ E: 3e4, nu: 0.3 }) }, gravity: [0, 0, 0], walls: OPEN, collider: { uniforms: col, wgsl: 'fn colliderSDF(p: vec3f) -> f32 { return abs(p.x - col.x) - 0.03; } fn colliderBC(p: vec3f, n: vec3f) -> MpmBC { return MpmBC(vec3f(col.v, 0.0, 0.0), 0.0, MPM_SEPARATE); }' } });
    s.onStep = (time) => col.set({ x: 0.1 + v * time, v }); await s.add({ min: [0.15, 0.1, 0.1], max: [0.25, 0.2, 0.2] }); await run(s, 0.8); const b = await s.stats();
    log(`moving wall: at ${f(0.1 + v * s.time + 0.03)} m, block starts at ${f(b.min[0])} m, block speed ${f(b.momentum[0] / b.mass)} (wall ${v}; elastic rebound may exceed it), bad ${b.bad}`); s.destroy();
  },
  async tear(gpu) {
    for (const tear of [0, 1.5]) { const s = new MPM(gpu, { bounds: { min: [0, 0, 0], max: [1, 0.2, 0.2] }, dx: 1 / 100, capacity: 100000, materials: { m: materials.viscoelastic({ tear, viscosity: 1e5 }) }, gravity: [0, 0, 0], walls: OPEN });
      await s.add({ sdf: 'length(p.yz - vec2f(0.1)) - 0.04', min: [0.35, 0, 0], max: [0.65, 0.2, 0.2], velocity: 'vec3f((p.x - 0.5) * 40.0, 0.0, 0.0)' }); await run(s, 0.05); const b = await s.stats(); const st = await gpu.read(s.state, Float32Array, s.count * 96); let D = 0; for (let i = 0; i < s.count; i++) D += st[i * 24 + 19] >= 1 ? 1 : 0; log(`tear=${tear}: length ${f(b.max[0] - b.min[0])} m from 0.30, broken particles ${D}/${b.count}, bad ${b.bad}`); s.destroy(); }
  },
  async pour(gpu) {
    for (const phi of [25, 35, 45]) {
      const s = new MPM(gpu, { bounds: { min: [0, 0, 0], max: [0.8, 0.4, 0.8] }, dx: 1 / 125, capacity: 300000, materials: { sand: materials.sand({ friction: phi, E: 1.5e5 }) }, walls: { floor: { mode: 'sticky' } } });
      const jet = { center: [0.4, 0.2, 0.4], direction: [0, -1, 0], radius: 0.025, speed: 0.6, material: 'sand' }; for (let i = 0; i < 150; i++) { if (i > 2) jet.center[1] = 0.22; s.emitJet(jet, 0.02); s.advance(0.02); if (i % 4 === 3) await gpu.sync(); } for (let i = 0; i < 50; i++) { s.advance(0.02); if (i % 4 === 3) await gpu.sync(); }
      const b = await s.stats(), dr = 0.008, top = Array.from({ length: 40 }, () => []); for (let i = 0; i < b.count; i++) { const k = Math.floor(Math.hypot(b.positions[i * 4] - 0.4, b.positions[i * 4 + 2] - 0.4) / dr); if (k < 40) top[k].push(b.positions[i * 4 + 1]); } const hs = top.map((t) => { t.sort((x, y) => x - y); return t.length > 20 ? t[Math.floor(t.length * 0.97)] : 0; }); let R = hs.findIndex((h) => h < 0.012); if (R < 0) R = 40; const i0 = Math.ceil(R * 0.25), i1 = Math.floor(R * 0.8);
      log(`pour phi=${phi}: ${b.count} particles, flank angle ${f(Math.atan((hs[i0] - hs[i1]) / ((i1 - i0) * dr)) * 57.2958, 1)} deg, max speed ${f(b.maxSpeed)}, bad ${b.bad}; profile mm ${hs.slice(0, R + 1).map((h) => Math.round(h * 1000)).join(' ')}`); s.destroy(); }
  },
  async speed(gpu) {
    for (const [cap, dx, n] of [[1.05e6, 1 / 128, 'sand'], [1.05e6, 1 / 128, 'fluid'], [1.05e6, 1 / 128, 'elastic'], [3.1e6, 1 / 190, 'sand']]) {
      const s = new MPM(gpu, { bounds: { min: [0, 0, 0], max: [1, 1, 1] }, dx, capacity: cap, materials: { m: materials[n]() } }); const h = Math.min(1, cap / 8 * dx ** 3 / 0.36);
      await s.add({ min: [0.2, 0, 0.2], max: [0.8, h, 0.8] }); await run(s, s.dt * 48); const t = []; for (const every of [24, 1e9]) { s.sortEvery = every; const t0 = performance.now(); await run(s, s.dt * 192); t.push((performance.now() - t0) / 192); }
      log(`speed ${n}: ${s.count} particles, grid ${s.res.join('x')}, ${f(t[0], 2)} ms/step (${f(t[1], 2)} without re-sorting), ${f(s.gpuBytes / 2 ** 20, 0)} MiB`);
      const kt = {}; const b = s.binds; const bl = s.blocks; for (const [k, fn] of Object.entries({ clear: () => gpu.clear(s.grid), p2g: () => s.k.p2g.over({ ...b, grid: s.grid }, s.count), grid: () => s.k.grid.run({ mpm: s.uniforms, grid: s.grid }, Math.min(bl, 65535), Math.ceil(bl / 65535)), g2p: () => s.k.g2p.over({ ...b, gridV: s.grid }, s.count), sort: () => s.sort() })) { await gpu.sync(); const t0 = performance.now(); for (let i = 0; i < 40; i++) { fn(); if (i % 10 === 9) gpu.flush(); } await gpu.sync(); kt[k] = f((performance.now() - t0) / 40, 2); } log('  per kernel ms ' + JSON.stringify(kt)); s.destroy();
    }
  },
};
export default { id: 'mpm-test', number: 0, title: 'MPM validation', category: 'Library', summary: 'Numerical checks, output on the console.', techniques: [], seed: 1, params: {}, quality: { high: { subframes: 1 } }, post: {},
  shots: Object.fromEntries(Object.keys(tests).map((k) => [k, { duration: 0.1, camera: () => ({ eye: [0, 0, 5], target: [0, 0, 0] }) }])),
  async create({ gpu, rng, shotName, params }) { for (const k of (params.tests ? String(params.tests).split('+') : [shotName])) { try { await tests[k](gpu, rng(3)); } catch (e) { log('FAILED ' + k + ' ' + e.stack); } } return { render({ target }) { gpu.pass(target, { clear: [0.1, 0.1, 0.1, 1] }).end(); } }; } };
