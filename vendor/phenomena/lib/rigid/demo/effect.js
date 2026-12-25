import { orbit, track, ease, rng } from '../../../core/math.js';
import { World, voronoi, glass, bricks, solid, merge, box, cylinder, MeshBuilder, RigidBuffers, Hull, hullOf } from '../index.js';
import { Stage, Dust } from './stage.js';

/** Scatter: small chips that fly off with the big fragments. They collide as spheres and draw as faceted stones. */
function chipHulls(r, n, size) { return Array.from({ length: n }, () => { const p = []; for (let i = 0; i < 11; i++) { const d = r.sphere(); p.push([d[0] * size * r.range(0.7, 1.1), d[1] * size * r.range(0.45, 0.8), d[2] * size * r.range(0.6, 1)]); } return hullOf(p); }); }

export const scenes = {
  wall({ rand, q }) {
    const w = new World({ impact: { efficiency: 0.4 } }); w.addGround({ friction: 0.75 }); const m = new MeshBuilder(), mats = [];
    const f = voronoi(box([5, 3.2, 0.32], [0, 1.6, 0]), { count: q.pieces, seed: 11, relax: 3, clusters: Math.round(q.pieces / 9), clusterBond: 9, density: (p) => { const d = Math.hypot(p[0] - 0.1, p[1] - 1.65); return 0.12 + 0.88 * Math.exp(-d * d / 0.9); } });
    const W = w.addFracture(f, { friction: 0.7, anchor: (p) => p[1] < 0.22, bonds: { tension: 1.1e5, shear: 2.2e5, compression: 1.1e6, toughness: 1300 } }); m.addFracture(f, W.first, { roughness: 0.014, roughScale: 0.085, detail: q.detail });
    const ball = w.addSphere(0.42, { position: [0.1, 1.95, 4.6], velocity: [0, 1.1, -15], spin: [-6, 1, 0], density: 7600, friction: 0.5 }); m.addSphere(0.42, ball, { segments: 128 }); mats[ball] = 1;
    return { w, m, mats, chips: { size: 0.026, count: q.chips, rate: 60 }, ball, stage: { center: [0, 1.0, -1.2], radius: 5.6, sun: [0.86, 0.5, -0.20], sunColor: [9, 7.4, 5.6], zenith: [0.13, 0.16, 0.21], window: [1.6, 1.9, 2.4], windowDir: [-0.75, 0.35, -0.6, 0.8], fog: [0.012, 0.014, 0.017], dust: { lo: [-4.5, 0, -6.5], size: [9, 4.6, 9.5], density: 4, fade: 0.55, sink: 0.12 } } };
  },
  glass({ q, rand }) {
    const w = new World({ impact: { efficiency: 0.8, minSpeed: 0.8 }, maxSpin: 90 }); w.addGround({ friction: 0.45 }); const m = new MeshBuilder(), mats = [];
    const f = glass(box([2.4, 1.7, 0.01], [0, 0, 0]), { impact: [0.12, 0.12], radials: 26, inner: 0.028, growth: 1.5, maxShard: 0.36, seed: 4 }), H = 1.25;
    const W = w.addFracture(f, { position: [0, H, 0], density: 2500, friction: 0.35, restitution: 0.12, anchor: (p, i) => { const s = f.pieces[i].solid; return s.faces.some((c) => c.pts.some((v) => Math.abs(v[0]) > 1.195 || v[1] < -0.845 || v[1] > 0.845)) && Math.hypot(p[0] - 0.12, p[1] - 0.12) > 0.62 && rand() < 0.55; }, bonds: { tension: 4e6, shear: 6e6, compression: 5e8, toughness: 60, jitter: 0.8 } }); m.addFracture(f, W.first, { detail: 0.05 }); for (let i = 0; i < W.count; i++) mats[W.first + i] = 2;
    const bar = (s, p) => { const F = solid(box(s, p)), r = w.addFracture(F, { type: 'static' }); m.addFracture(F, r.first, { bevel: 0.004 }); mats[r.first] = 3; }; bar([2.54, 0.07, 0.07], [0, H + 0.885, 0]); bar([2.54, 0.07, 0.07], [0, H - 0.885, 0]); bar([0.07, 1.7, 0.07], [-1.235, H, 0]); bar([0.07, 1.7, 0.07], [1.235, H, 0]); bar([0.07, H - 0.92, 0.07], [-1.0, (H - 0.92) / 2, 0]); bar([0.07, H - 0.92, 0.07], [1.0, (H - 0.92) / 2, 0]);
    const ball = w.addSphere(0.085, { position: [0.12, H - 0.62, 4.9], velocity: [0, 3.0, -9], density: 7800, restitution: 0.2 }); m.addSphere(0.085, ball, { segments: 96 }); mats[ball] = 1; void q;
    return { w, m, mats, ball, fall: Array.from({ length: W.count }, (_, i) => W.first + i).filter((i) => w.anchored[i] && w.position(i)[1] > H - 0.2 && Math.abs(w.position(i)[0]) < 1.05).map((i) => [0.8 + 0.9 * rand(), i]), stage: { center: [0, 0.9, -0.6], radius: 3, glass: true, floorTone: 0.10, floorRough: 0.62, sun: [-0.42, 0.6, -0.68], sunColor: [5, 4.7, 4.3], zenith: [0.05, 0.065, 0.085], window: [7.5, 8.4, 9.6], windowDir: [-0.32, 0.30, -0.9, 0.62], fog: [0.010, 0.012, 0.015], fogStart: 4, fogDensity: 0.16 } };
  },
  collapse({ q }) {
    const S = 3, w = new World({ impact: { efficiency: 0.5, minSpeed: 2 }, }); w.addGround({ friction: 0.8 }); const m = new MeshBuilder(), mats = [], parts = [], nx = 3, nz = 2, L = 5, h = 3.2, t = 0.34, c = 0.55, N = 4; let y = 0;
    for (let k = 0; k < N; k++) { for (let i = 0; i <= nx; i++) for (let j = 0; j <= nz; j++) parts.push(voronoi(box([c, h - t, c], [(i - nx / 2) * L, y + (h - t) / 2, (j - nz / 2) * L]), { count: q.column, seed: 100 + k * 37 + i * 5 + j })); y += h - t; parts.push(voronoi(box([nx * L + 1.4, t, nz * L + 1.4], [0, y + t / 2, 0]), { count: q.slab, seed: 900 + k, planar: 'y', relax: 4, clusters: Math.round(q.slab / 5), clusterBond: 2.2 })); y += t; }
    const f = merge(parts), W = w.addFracture(f, { friction: 0.75, anchor: (p) => p[1] < 0.5, bonds: { tension: 2.9e6, shear: 4.6e6, compression: 3e7, toughness: 9000, ...q.bonds } }); m.addFracture(f, W.first, { roughness: 0.05, roughScale: 0.3, detail: q.detail * 5 });
    return { w, m, mats, big: true, blast: [[-7.5, 1.4, 5], [-2.5, 1.4, 5], [2.5, 1.4, 5]], stage: { scale: S, center: [0, 5, 0], radius: 17, floorTone: 0.75, sun: [-0.80, 0.42, -0.22], sunColor: [12, 9.0, 6.0], zenith: [0.24, 0.30, 0.40], window: [1.4, 1.5, 1.6], windowDir: [0.8, 0.4, 0.5, 1.0], fog: [0.20, 0.205, 0.21], fogStart: 26, fogDensity: 0.012, dust: { lo: [-17, 0, -14], size: [34, 17, 28], density: 14, fade: 0.28, sink: 0.45 } } };
  },
};

export default {
  id: 'lib-rigid', number: 0, title: 'Fracture and rigid bodies', category: 'Library', summary: 'Voronoi concrete, plate glass and a progressive collapse solved by lib/rigid.', techniques: ['Voronoi fracture', 'TGS soft contacts', 'Bond-graph stress analysis'],
  params: { dust: { label: 'Dust', value: 1, min: 0, max: 3 }, sun: { label: 'Sun', value: 1, min: 0, max: 3 } },
  quality: { preview: { pieces: 500, slab: 60, column: 6, detail: 0.05, chips: 300, dustSteps: 24 }, high: { pieces: 1300, slab: 170, column: 12, detail: 0.034, chips: 2600, dustSteps: 36, subframes: 4 }, cinematic: { pieces: 1300, slab: 170, column: 12, detail: 0.03, chips: 2600, dustSteps: 40, subframes: 16 } },
  post: { exposure: 0.0, bloom: 0.03, contrast: 1.14, vignette: 0.35, saturation: 1.0, grain: 0.014 },
  film: ['wall', 'glass', 'collapse', 'pile'],
  shots: {
    wall: { duration: 6, start: 0, shutter: 0.5, timeScale: (t) => 1 - 0.78 * ease.inOut((t - 0.12) / 0.2) + 0.78 * ease.inOut((t - 2.3) / 1.0), camera: (t, { u }) => ({ eye: orbit([0, 1.3, -0.6], 7.9 - 0.9 * ease.inOut(u), 148 + 16 * u, 6 + 3 * u), target: [0.0, 1.35 - 0.35 * ease.inOut(u), -0.9], fov: 37 }) },
    pile: { duration: 4, start: 3.2, scene: 'wall', camera: (t, { u }) => ({ eye: orbit([0.1, 0.3, -1.4], 2.9 - 0.5 * u, 186 + 20 * u, 14), target: [0.1, 0.32, -1.3], fov: 34, focus: 2.6, aperture: 0.012 }) },
    glass: { duration: 6, start: 0, shutter: 0.5, timeScale: (t) => 1 - 0.93 * ease.inOut((t - 0.46) / 0.12) + 0.68 * ease.inOut((t - 2.8) / 1.2) + 0.25 * ease.inOut((t - 4.3) / 0.8), camera: (t, { u }) => ({ eye: orbit([0, 0.95, 0], 4.5 - 0.5 * u, 20 + 16 * u, -4 + 9 * u), target: [0, 1.16 - 0.10 * ease.inOut(u * 1.1), 0], fov: 37 }) },
    collapse: { duration: 7, start: 0, shutter: 0.5, camera: (t, { u }) => ({ eye: orbit([0, 5, 0], 34 - 3 * u, -34 + 10 * u, 5), target: [0, 5.4 - 1.5 * ease.inOut(u), 0], fov: 36, near: 0.3, far: 900 }), post: { exposure: 0.1 } },
  },
  async create(ctx) {
    const { gpu, params, q, shot, shotName } = ctx, name = shot.scene || shotName, rand = ctx.rng(3), S = scenes[name]({ rand, q }), { w, m, mats } = S; let chips = null;
    if (S.chips) { const kinds = chipHulls(rand, 8, S.chips.size).map((s) => Hull.fromSolid(s)); chips = { kinds, first: w.np, used: 0 }; for (let i = 0; i < S.chips.count; i++) { const h = kinds[i % 8]; const id = w.addChip(h, { position: [i % 40, -50 - Math.floor(i / 40), 0], friction: 0.7, group: 2, mask: 1 }); w.setType(id, 'static'); w.pp[3 * id + 1] = -50; const pos = [], nor = [], idx = []; for (let f = 0; f < h.nf; f++) { const s = h.faceStart[f], e = h.faceStart[f + 1], b = pos.length / 3; for (let k = s; k < e; k++) { pos.push(...h.verts.subarray(3 * h.faceVerts[k], 3 * h.faceVerts[k] + 3)); nor.push(...h.normals.subarray(3 * f, 3 * f + 3)); } for (let k = 1; k + 1 < e - s; k++) idx.push(b, b + k, b + k + 1); } m.addMesh({ positions: pos, normals: nor, indices: idx }, id, { kind: -1 }); } }
    const mesh = m.build(), buffers = new RigidBuffers(gpu, mesh, w.np), M = new Uint32Array(w.np); for (const k in mats) M[k] = mats[k]; const matBuf = gpu.buffer(M);
    const st = S.stage; let dust = null; if (st.dust) { st.dust.res = [88, Math.round(88 * st.dust.size[1] / st.dust.size[0]), Math.round(88 * st.dust.size[2] / st.dust.size[0])]; st.dust.steps = q.dustSteps; dust = new Dust({ ...st.dust, scale: st.scale || 1 }); } const base = st.dust?.density, stage = new Stage(gpu, st), sun = stage.o.sunColor.slice();
    console.log(`[phx] ${name}: ${w.np} pieces, ${w.stress.n} bonds, ${mesh.vertexCount} vertices, ${mesh.indexCount / 3} triangles`);
    const events = () => { for (const e of w.events) { const V = e.type === 'break' ? w.velocity(e.a, e.position) : w.velocity(w.kind[e.a] === 2 ? e.b : e.a, e.position), k = S.big ? 3 : 1;
        if (dust && e.type === 'break' && rand() < (S.big ? 0.8 : 0.55)) dust.emit(e.position, V.map((x) => x * (S.big ? 0.8 : 0.5)), 0.0045 * k * k * Math.min(2, e.area / (0.02 * k * k)), 0.13 * k * (S.big ? 1.8 : 1));
        if (dust && e.type === 'hit' && e.impulse > 12 * k ** 3 && rand() < 0.5) dust.emit([e.position[0], Math.max(e.position[1], 0.03), e.position[2]], [V[0] * 0.4 + rand.range(-1, 1) * k + (S.big ? e.position[0] * 0.7 : 0), 0.25 * k, V[2] * 0.4 + rand.range(-1, 1) * k + (S.big ? e.position[2] * 0.9 : 0)], 0.0035 * k * k * Math.min(3, e.impulse / (60 * k ** 3)), 0.16 * k * (S.big ? 2 : 1));
        if (chips && e.type === 'break') { const want = e.area * S.chips.rate; let c = Math.floor(want + rand()); while (c-- > 0 && chips.used < S.chips.count) { const id = chips.first + chips.used++; w._place(id, e.position.map((x) => x + rand.range(-0.05, 0.05)), [rand() - 0.5, rand() - 0.5, rand() - 0.5, rand() - 0.5].map((x, i, a) => x / Math.hypot(...a))); S.pending.push([id, V]); } } } w.clearEvents(); };
    S.pending = []; let bang = 0;
    return { lens: 'global', world: w,
      update({ dt }) { w.acc += dt; let n = Math.floor(w.acc / w.dt + 1e-6); w.acc = Math.max(0, w.acc - n * w.dt); while (n-- > 0) { if (S.blast && bang < S.blast.length && w.time > 0.35 + bang * 0.12) { w.explode(S.blast[bang++], { radius: 1.5, speed: 7 }); } if (S.fall) for (const f of S.fall) if (f[0] > 0 && w.time > f[0]) { f[0] = -1; w.setType(f[1], 'dynamic'); }
        w.step(); events(); for (const [id, V] of S.pending) { w.setType(id, 'dynamic'); w.setVelocity(id, V.map((x) => x * rand.range(0.3, 1.1) + rand.range(-1.2, 1.2)), [rand.range(-20, 20), rand.range(-20, 20), rand.range(-20, 20)]); w._update(w.body[id]); w._fatten(id); w.freeAt[id] = w.time; } S.pending.length = 0; } if (dust && dt > 0) dust.step(dt, w.time); },
      render({ target, view, sub, subCount, time }) { buffers.update(w); stage.o.sunColor = sun.map((x) => x * params.sun); if (st.dust) st.dust.density = base * params.dust; stage.render({ target, view, sub, subCount, buffers, mats: matBuf, time, dustGrid: dust?.splat() }); },
      dispose() { buffers.destroy(); matBuf.destroy(); stage.dispose(); } };
  },
};
