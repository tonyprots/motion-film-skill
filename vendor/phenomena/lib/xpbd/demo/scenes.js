/** Scene set-ups for the demo: each returns { update, render, dispose }. */
import { Model, Solver, Colliders } from '../index.js';
import { Renderer, meshItem, solverItem, sphereMesh, planeMesh, revolve } from './render.js';
import { detail } from './surfaces.js';
import { Q, track, ease } from '../../../core/math.js';

const host = (ctx, solver, scene, before) => { const { gpu, q, width, height, view } = ctx, r = new Renderer(gpu, { detail, floorY: 0, ...scene }, { width, height, shadow: q.shadow, spec: q.spec });
  return { solver, async update({ dt, time }) { before?.(time + dt, dt); solver.advance(dt); if (dt > 0.01) await gpu.sync(); }, render({ target }) { r.render(target, view); }, dispose() { r.dispose(); solver.dispose(); } }; };

const softStage = { boxes: [{ dir: [-0.75, 0.75, 0.35], size: [0.55, 0.42], color: [7.2, 6.7, 6.0] }, { dir: [0.85, 0.42, -0.75], size: [0.18, 0.75], color: [5.2, 5.9, 7.0] }, { dir: [0.4, 0.22, 1], size: [0.5, 0.3], color: [0.35, 0.33, 0.32] }], sky: [[0.09, 0.095, 0.105], [0.035, 0.034, 0.034]] };

const metalStage = { boxes: [{ dir: [-0.85, 0.42, 0.42], size: [0.2, 0.8], color: [9.5, 8.9, 8.2] }, { dir: [0.95, 0.3, -0.2], size: [0.11, 0.9], color: [8.0, 9.0, 10.4] }, { dir: [0.35, 0.5, 1], size: [0.35, 0.5], color: [0.75, 0.7, 0.66] }], sky: [[0.13, 0.135, 0.15], [0.035, 0.034, 0.034]] };

function silk(ctx) {
  const { gpu, params: p, q } = ctx, n = Math.round(512 * q.detail), W = 2.1, R = 0.3, c = new Colliders(), m = new Model(), dx = W / (n - 1); c.plane(0, { friction: 1.6 }); c.sphere([0, R, 0], R);
  const a = 0.5, ca = Math.cos(a), sa = Math.sin(a), body = m.cloth({ nu: n, nv: n, width: W, height: W, density: 0.12, bendStiffness: p.bend, shearStiffness: 12, compress: 1, tethers: [4, 16], thickness: 0.0025, selfThickness: 0.9 * dx, selfFriction: 0.15, friction: p.friction, damping: 0.25, settle: 2, drag: 1.1, smooth: 0.5,
    place: (u, v) => { const x = (u - 0.5) * W, z = (v - 0.5) * W, y = 0.74 + 0.10 * x + 0.05 * z; return [ca * x - sa * z + 0.03, y, sa * x + ca * z - 0.02]; } });
  const s = new Solver(gpu, m, { colliders: c, substep: q.substep }); const floor = { ...meshItem(gpu, planeMesh(40), { base: [0.066, 0.058, 0.052], rough: 0.3, a: [0.55, 0, 0, 0], kind: 0 }), shadow: false };
  return host(ctx, s, { ...softStage, bound: [[0, 0.42, 0], 1.4], floorColor: [0.05, 0.045, 0.04], items: [floor, meshItem(gpu, translate(sphereMesh(R), [0, R, 0]), { base: [0.03, 0.03, 0.032], rough: 0.4, kind: 1.5 }), solverItem(s, body, { base: [0.17, 0.006, 0.014], rough: 0.18, a: [W, W, 0.4, 0.2], b: [0.55, 0.115, 0.1, 0], kind: 1 })] });
}
const translate = (m, t) => { for (let i = 0; i < m.positions.length; i++) m.positions[i] += t[i % 3]; return m; };

/** Thin-walled can as one mesh: rings of vertices, halving the ring resolution towards the lid centres. */
export function canMesh({ seg = 192, rows = 110, r = 0.033, h = 0.118, neck = 0.027, foot = 0.0245 } = {}) {
  const rings = [], add = (rad, y, n, v) => rings.push({ rad, y, n, v }), body = [], dx = (2 * Math.PI * r) / seg;
  const lid = (rad, y, dome, rev, v) => { const l = []; let n = seg, q = rad; while (q > dx * 1.5) { q -= Math.max(dx, (2 * Math.PI * q) / n * 0.9); if (q <= dx) break; while (n > 8 && (2 * Math.PI * q) / n < dx * 0.72) n /= 2; l.push([q, y + dome * (1 - (q / rad) ** 2), n]); } l.push([0, y + dome, 1]); if (rev) l.reverse(); l.forEach((x) => add(...x, v)); };
  lid(foot, 0.0006, 0.007, true, 0); const L = track([[0, [foot, 0.0006]], [0.1, [r, 0.0125]], [0.13, [r, 0.0165]], [0.87, [r, h - 0.0165]], [0.9, [r - 0.0004, h - 0.0125]], [1, [neck, h]]]); const first = rings.length;
  for (let j = 0; j <= rows; j++) { const t = j / rows, y = t * h, f = y < 0.0125 ? foot + (r - foot) * Math.sin((Math.PI / 2) * Math.min(1, y / 0.0125)) : y > h - 0.0125 ? neck + (r - neck) * Math.sin((Math.PI / 2) * Math.min(1, (h - y) / 0.0125)) : r; add(f, y + 0.0006, seg, 0.02 + 0.96 * t); body.push(rings.length - 1); }
  lid(neck, h - 0.0024, 0.0, false, 1); const pos = [], uv = [], idx = [], off = [];
  for (const R of rings) { off.push(pos.length / 3); for (let i = 0; i < R.n; i++) { const a = (i / R.n) * 2 * Math.PI; pos.push(R.rad * Math.cos(a), R.y, R.rad * Math.sin(a)); uv.push(1 - Math.abs((2 * i) / R.n - 1), R.v); } }
  for (let j = 0; j + 1 < rings.length; j++) { const A = rings[j], B = rings[j + 1], a = off[j], b = off[j + 1]; if (A.n === 1) for (let i = 0; i < B.n; i++) idx.push(a, b + i, b + ((i + 1) % B.n)); else if (B.n === 1) for (let i = 0; i < A.n; i++) idx.push(a + i, b, a + ((i + 1) % A.n)); else { let i = 0, k = 0; while (i < A.n || k < B.n) { if (k >= B.n || (i < A.n && (i + 0.5) / A.n <= (k + 0.5) / B.n)) { idx.push(a + (i % A.n), b + (k % B.n), a + ((i + 1) % A.n)); i++; } else { idx.push(a + (i % A.n), b + (k % B.n), b + ((k + 1) % B.n)); k++; } } } }
  return { positions: Float32Array.from(pos), uvs: Float32Array.from(uv), indices: Uint32Array.from(idx), side: { first: off[first], nu: seg, nv: rows + 1 } };
}
function can(ctx) {
  const { gpu, params: p, q } = ctx, seg = 192, r = 0.033, dx = (2 * Math.PI * r) / seg, rows = Math.round(0.118 / dx), M = canMesh({ seg, rows }), m = new Model(), c = new Colliders(), rho = 0.35, B = 3e-3;
  const body = m.mesh({ mesh: M, density: rho, bendStiffness: B, yieldCurvature: p.yieldCurvature, bendCreep: 0.25, maxBendPlastic: 2.6, yieldStrain: 0.004, stretchCreep: 0.1, maxStretchPlastic: 0.06, thickness: 0.0005, selfThickness: 0.85 * dx, selfFriction: 0.4, friction: 0.5, damping: 6, settle: 20, drag: 0.2, smooth: 0.3 });
  const at = (i) => [M.positions[i * 3], M.positions[i * 3 + 1], M.positions[i * 3 + 2]], S = M.side; m.gridConstraints({ nu: seg, nv: S.nv, wrapU: true, index: (i, j) => body.first + S.first + j * seg + i, restAt: (i) => at(i - body.first), stretch: false, tethers: [4, 12], struts: [2, 4], strutYield: 0.006, strutCreep: 0.15, bending: 'dihedral', bendStrides: [2], bendStiffness: B, yieldCurvature: p.yieldCurvature, bendCreep: 0.25, maxBendPlastic: 2.6, yieldStrain: 0.004, stretchCreep: 0.1, maxStretchPlastic: 0.06 });
  c.plane(0, { friction: 1.5 }); const press = c.cylinder([0, 0.2, 0], 0.05, 0.02, { radius: 0.002, friction: 1 }), bars = [1, -1].map((k) => c.capsule([0.12, 0.07, 0.01], 0.008, 0.055, { rotation: Q.axis([1, 0, 0], 1.45 + 0.1 * k), friction: 0.6 }));
  const s = new Solver(gpu, m, { colliders: c, substep: Math.min(q.substep, 1 / 18000), rehash: 8 });
  const py = track([[0, 0.1445], [0.35, 0.1393], [1.35, 0.1390], [3.4, 0.054], [3.6, 0.054], [4.3, 0.15], [6, 0.19]]), bx = track([[0, 0.085], [0.3, 0.07], [0.95, 0.0235], [1.05, 0.0235], [1.6, 0.1], [2.2, 0.2], [6, 0.2]]);
  const drive = (t) => { press.set({ position: [0, py(t), 0], rotation: Q.axis([0.3, 0, 1], 0.035) }); bars.forEach((b, i) => b.set({ position: [i ? -bx(t) : bx(t), i ? 0.058 : 0.074, 0.004] })); }; drive(0); press.set({ teleport: true }); bars.forEach((b) => b.set({ teleport: true }));
  const pm = revolve([[0, -0.02], [0.046, -0.02], [0.0485, -0.0193], [0.05, -0.018], [0.05, 0.02], [0.02, 0.0205], [0.02, 0.3]], 192), bm = revolve([...Array.from({ length: 17 }, (_, i) => { const a = -Math.PI / 2 + (i / 16) * Math.PI / 2; return [0.008 * Math.cos(a), -0.055 + 0.008 * Math.sin(a)]; }), ...Array.from({ length: 17 }, (_, i) => { const a = (i / 16) * Math.PI / 2; return [0.008 * Math.cos(a), 0.055 + 0.008 * Math.sin(a)]; })], 96);
  const steel = { base: [0.40, 0.40, 0.42], rough: 0.16, a: [60, 60, 1.5, 0], kind: 2 }, pi = meshItem(gpu, pm, steel), bi = bars.map(() => meshItem(gpu, bm, steel)), move = (it, col) => { const P = it.mesh.positions, N = it.mesh.normals, n = P.length / 3, a = new Float32Array(n * 4), b = new Float32Array(n * 4); for (let i = 0; i < n; i++) { const x = Q.rot(col.rotation, P.subarray(i * 3, i * 3 + 3)), y = Q.rot(col.rotation, N.subarray(i * 3, i * 3 + 3)); for (let k = 0; k < 3; k++) { a[i * 4 + k] = x[k] + col.position[k]; b[i * 4 + k] = y[k]; } } gpu.flush(); gpu.write(it.position, a); gpu.write(it.normal, b); };
  const floor = { ...meshItem(gpu, planeMesh(6), { base: [0.066, 0.06, 0.055], rough: 0.3, a: [0.12, 0, 0, 0], kind: 0 }), shadow: false };
  const scene = { ...metalStage, bound: [[0, 0.06, 0], 0.17], floorColor: [0.05, 0.046, 0.042], items: [floor, pi, ...bi, solverItem(s, body, { base: [0.9, 0.9, 0.91], rough: 0.12, a: [90, 45, 0.6, 1], b: [0.92, 0.22, 0.045, 0], kind: 2 })] };
  return host(ctx, s, scene, (t) => { drive(t); move(pi, press); bars.forEach((b, i) => move(bi[i], b)); });
}

/** 3 rows of hanging silk threads, parted by a swinging ball. */
function threads(ctx) {
  const { gpu, q } = ctx, m = new Model(), c = new Colliders(), R = ctx.rng(3), count = Math.round(4200 * q.detail), points = 72, L = 0.85, r = 0.13;
  const roots = Array.from({ length: count }, (_, i) => [-0.62 + 1.24 * ((i + R()) / count), 1.02, (i % 3 - 1) * 0.012 + R.range(-0.004, 0.004), R() * 6.283, R.range(0.96, 1.02), R.range(0.0006, 0.0016)]);
  const body = m.strands({ count, points, radius: 0.0005, linearDensity: 1.2e-4, bendStiffness: 2e-9, twistStiffness: 1e-10, tethers: [3, 9, 27], curve: (i, s) => { const k = roots[i], a = k[3] + s * 40; return [k[0] + k[5] * Math.cos(a) * s ** 0.3, k[1] - s * L * k[4], k[2] + k[5] * Math.sin(a) * s ** 0.3]; }, thickness: 0.001, friction: 0.25, damping: 0.5, drag: 1.1, selfThickness: 0.0016, selfFriction: 0.1 });
  const pos = (t) => [0.34 * Math.sin(t * 1.15 - 0.9), 0.5 + 0.10 * Math.cos(t * 2.3), 0.62 * Math.cos(t * 2.0)], ball = c.sphere(pos(0), r, { friction: 1 }); const s = new Solver(gpu, m, { colliders: c, substep: Math.max(q.substep, 1 / 6000) });
  const sm = sphereMesh(r), bi = meshItem(gpu, sm, { base: [0.72, 0.70, 0.66], rough: 0.16, a: [20, 6, 0, 0], kind: 2 }), n = sm.positions.length / 3, floor = { ...meshItem(gpu, planeMesh(40), { base: [0.066, 0.058, 0.052], rough: 0.3, a: [0.55, 0, 0, 0], kind: 0 }), shadow: false }, rail = meshItem(gpu, translate({ ...sphereMesh(1, 24), positions: sphereMesh(1, 24).positions.map((x, i) => x * [0.7, 0.012, 0.02][i % 3]) }, [0, 1.025, 0]), { base: [0.75, 0.6, 0.4], rough: 0.25, a: [20, 6, 0, 0], kind: 2 });
  const item = { position: s.position, normal: s.normal, uv: s.uv, index: s.index, points, radius: 0.0005, count: count * (points - 1), mat: { base: [0.55, 0.27, 0.07], a: [0, 0, 0, 0], b: [0.8, 0.62, 0.4, 0], kind: 3 } };
  return host(ctx, s, { ...softStage, bound: [[0, 0.55, 0], 1.0], floorColor: [0.05, 0.045, 0.04], items: [floor, bi, rail, item] }, (t) => { ball.set({ position: pos(t) }); const a = new Float32Array(n * 4); for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) a[i * 4 + k] = sm.positions[i * 3 + k] + ball.position[k]; gpu.flush(); gpu.write(bi.position, a); });
}
/** A stretched cotton sheet, blown by gusts and torn open by a ball. */
function tear(ctx) {
  const { gpu, params: p, q } = ctx, m = new Model(), c = new Colliders(), n = Math.round(200 * Math.max(0.6, q.detail)), W = 1.3, r = 0.085;
  const body = m.cloth({ nu: n, nv: Math.round(n * 0.75), width: W, height: W * 0.75, density: 0.2, stretchStiffness: 1500, bendStiffness: 3e-5, tearStrain: 0.3, tearVariation: 0.4, tearPropagation: 0.22, smooth: 0.4, thickness: 0.003, selfThickness: 0.8 * W / n, friction: 0.3, damping: 0.6, drag: 1.2, place: (u, v) => [(u - 0.5) * W, 1.08 - v * W * 0.75, 0.02 * Math.sin(u * 9) * Math.sin(v * 7)], pins: (i, j) => j === 0 || j === Math.round(n * 0.75) - 1 });
  const track1 = track([[0, -0.7], [0.4, -0.25], [1.6, 0.6], [2.2, 0.9], [9, 1.2]]), pos = (t) => [0.05 + 0.05 * t, 0.62, track1(t)], ball = c.sphere(pos(0), r, { friction: 1 }); c.plane(0);
  const s = new Solver(gpu, m, { colliders: c, substep: Math.max(q.substep, 1 / 6000), hooks: { wind: 'return S.wind * (0.55 + 0.75 * gnoise(vec3f(p.xy * 1.6, p.z + time * 1.3))) + vec3f(0.0, 0.0, 1.5) * gnoise(p * 3.0 + time * 2.0);' }, wind: [0, 0, p.wind * 0.5] });
  const sm = sphereMesh(r), bi = meshItem(gpu, sm, { base: [0.72, 0.70, 0.66], rough: 0.16, a: [20, 6, 0, 0], kind: 2 }), k0 = sm.positions.length / 3, floor = { ...meshItem(gpu, planeMesh(40), { base: [0.066, 0.058, 0.052], rough: 0.3, a: [0.55, 0, 0, 0], kind: 0 }), shadow: false };
  return host(ctx, s, { ...softStage, bound: [[0, 0.6, 0], 1.05], floorColor: [0.05, 0.045, 0.04], items: [floor, bi, solverItem(s, body, { base: [0.42, 0.38, 0.30], rough: 0.6, a: [0.35, 0, 0, 0], kind: 1.5 })] }, (t) => { s.set({ wind: [0, 0, p.wind * 0.5] }); ball.set({ position: pos(t) }); const a = new Float32Array(k0 * 4); for (let i = 0; i < k0; i++) for (let k = 0; k < 3; k++) a[i * 4 + k] = sm.positions[i * 3 + k] + ball.position[k]; gpu.flush(); gpu.write(bi.position, a); });
}
/** Tetrahedral soft bodies dropped on each other. */
function soft(ctx) {
  const { gpu, q } = ctx, m = new Model(), c = new Colliders(), cell = q.detail > 0.5 ? 0.0125 : 0.018, o = { cell, density: 1000, selfThickness: cell * 0.85, thickness: 0.002, friction: 0.5, selfFriction: 0.3, damping: 0.3, smooth: 0.6 }; c.plane(0, { friction: 1.2 });
  const items = [], cols = [[0.62, 0.16, 0.05], [0.10, 0.28, 0.20], [0.55, 0.42, 0.16], [0.35, 0.06, 0.09]], T = (P, p) => [p[0] - P[0], p[1] - P[1], p[2] - P[2]], bodies = [];
  const add = (P, e, sdf, stiffness) => bodies.push(m.lattice({ ...o, stiffness, sdf: (p) => sdf(T(P, p)), min: P.map((x) => x - e), max: P.map((x) => x + e) }));
  add([0, 0.2, 0], 0.18, (p) => Math.hypot(Math.hypot(p[0], p[2]) - 0.115, p[1]) - 0.05, 9e3); add([0.03, 0.46, 0.01], 0.12, (p) => Math.hypot(...p) - 0.105, 7e3); add([-0.05, 0.76, 0.02], 0.12, (p) => { const d = p.map((x) => Math.abs(x) - 0.06); return Math.hypot(...d.map((x) => Math.max(x, 0))) + Math.min(Math.max(...d), 0) - 0.03; }, 9e3); add([-0.03, 1.02, 0.0], 0.19, (p) => Math.hypot(Math.hypot(p[0], p[2]) - 0.125, p[1]) - 0.042, 9e3);
  const s = new Solver(gpu, m, { colliders: c, substep: Math.max(q.substep, 1 / 6000), contactRelax: 0.5 }); const floor = { ...meshItem(gpu, planeMesh(20), { base: [0.066, 0.058, 0.052], rough: 0.3, a: [0.35, 0, 0, 0], kind: 0 }), shadow: false };
  return host(ctx, s, { ...softStage, bound: [[0, 0.25, 0], 0.62], floorColor: [0.05, 0.045, 0.04], items: [floor, ...bodies.map((b, i) => solverItem(s, b, { base: cols[i], rough: 0.28, a: [0.25, 0, 0, 0], kind: 1.5 }))] });
}
export const scenes = { silk, folds: silk, can, threads, tear, soft };
