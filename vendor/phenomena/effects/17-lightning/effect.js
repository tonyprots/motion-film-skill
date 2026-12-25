import { FixedStep } from '../../core/runner.js';
import { M, V, ease, lerp, sstep } from '../../core/math.js';
import { growLeader } from './dbm.js';
import { Flash } from './flash.js';
import { StormLight } from './storm.js';
import { deadTree } from './tree.js';
import { postFence, joinMeshes } from './fence.js';
import { PlasmaChannel, channelPath, BANDS } from './plasma.js';
import { SCENE, landscapeWGSL, channelPassWGSL, treeWGSL, dropsWGSL, plasmaPassWGSL } from './landscape.js';

export default {
  id: '17-lightning', number: 17, title: 'Branching Lightning Discharge', category: 'Atmospheric and natural',
  summary: 'A stepped leader grows by dielectric breakdown in a solved electric field, touches a flooded salt flat and lights a storm from the inside.',
  techniques: ['Dielectric breakdown model with GPU Laplace solve', 'Return-stroke current history', 'Pre-traced volumetric light transport'], seed: 17,
  params: {
    eta: { label: 'Branching exponent eta', value: 1.1, min: 0.4, max: 3, restart: true, help: 'Low: bushy. High: a single tortuous channel.' },
    brightness: { label: 'Channel brightness', value: 260, min: 20, max: 1200 },
    scatter: { label: 'Light on the storm', value: 0.5, min: 0, max: 2 },
    rain: { label: 'Rain', value: 0.6, min: 0, max: 1 },
    wet: { label: 'Water level', value: 0.62, min: 0, max: 1 },
    chop: { label: 'Water roughness', value: 1, min: 0, max: 6 },
    dusk: { label: 'Dusk light', value: 1, min: 0, max: 4 },
    strokes: { label: 'Return strokes', value: 4, min: 1, max: 6, step: 1, restart: true },
  },
  quality: { preview: { cell: 0.034, cloudSteps: 44, scale: 0.75 }, high: { cell: 0.02, cloudSteps: 64, subframes: 4 }, cinematic: { cell: 0.014, cloudSteps: 72, subframes: 16 } },
  post: { bloom: 0.045, bloomRadius: 0.6, halation: 0.01, vignette: 0.25, contrast: 1.12, grain: 0.014 },
  film: ['leader', 'strike', 'channel'],
  shots: {
    leader: { duration: 5, start: 0, timeScale: 0.0016, seed: 8, at: [20, 0, -1560], leader: 0.0117, from: 0.46, tree: [0, 0, 0], glow: 0.6, rain: { streak: 0.0035, bokeh: 0.004, focus: 17, gain: 3.5 }, params: { rain: 0.4, dusk: 0.42, scatter: 0.26 }, post: (t) => ({ exposure: 1.1 - 3.3 * sstep(3.92, 4.02, t) }),
      camera: (t, { u }) => ({ eye: [4.6 + 0.6 * u, 1.35, 17 - 1.6 * ease.inOut(u)], target: [lerp(4.4, 4.2, u), lerp(8.4, 6.4, ease.inOut(u)), 0], fov: 46, near: 0.2, far: 9000, focus: 17 }) },
    strike: { duration: 4.8, start: 0, timeScale: (t) => lerp(lerp(0.037, 0.013, sstep(1.05, 1.22, t)), 0.095, sstep(1.55, 2.1, t)), seed: 12, at: [380, 0, -2050], leader: 0.045, from: 0, tree: [-6.5, 0, 0], params: { dusk: 0.6, scatter: 0.34, wet: 0.44 }, post: (t) => ({ exposure: 0.15 - 1.75 * sstep(1.29, 1.34, t) * (1 - sstep(1.4, 1.85, t)), contrast: 1.24 }),
      rain: { streak: 0.011, gain: 3.4 }, fence: (k) => [3.5 + 0.7 * k + 0.5 * Math.sin(k * 0.45), 21 - 3.4 * k],
      camera: (t, { u }) => ({ eye: [lerp(0.3, -0.9, ease.inOut(u)), 1.05, 27 - 2.6 * u], target: [0.2, 5.6, 0], fov: 38, near: 0.2, far: 9000, focus: 26 }) },
    channel: { duration: 4.2, start: 0, timeScale: 0.0314, seed: 4, at: [0.6, 0, 0], leader: 0.004, from: 0, tree: [-5.2, 0, -13], glow: 0, rain: { streak: 0.0035, bokeh: 0.003, focus: 9, gain: 2.5 }, fence: (k) => [2.6 + 0.46 * k + 0.12 * Math.sin(k * 0.8), -0.3 - 3.2 * k], params: { rain: 0.35, brightness: 14, chop: 0.4, wet: 0.5, dusk: 1.3, scatter: 0.02 }, plasma: { strokes: [[0.004, 1], [0.043, 0.6], [0.074, 0.8]], hold: 0.088, sim: { size: [2.8, 4.9, 2.2] } }, post: (t) => ({ exposure: -1.6 + 0.9 * sstep(0.2, 0.9, t) + 0.6 * sstep(2.9, 4.2, t), bloom: 0.08, halation: 0.012 }),
      camera: (t, { u }) => ({ eye: [0.3 * u - 1.1, 0.95, 9.2 - 0.6 * ease.inOut(u)], target: [-0.75, 1.5, 0], fov: 26, near: 0.2, far: 9000, focus: 9 }) },
  },
  async create(ctx) {
    const { gpu, params, q, view, shot, width, height } = ctx, own = [], keep = (x) => (own.push(x), x);
    const P = shot.plasma, rng = (k) => ctx.rng(k + (shot.seed || 0) * 131), tree = await growLeader(gpu, { rng: rng(1), eta: params.eta });
    const r = rng(2), strokes = [{ t: 0, amp: 1 }]; for (let k = 1; k < params.strokes; k++) strokes.push({ t: strokes[k - 1].t + r.range(0.038, 0.072), amp: r.range(0.35, 0.75) });
    const flash = keep(new Flash(gpu, tree, { rng: rng(3), origin: shot.at, leader: shot.leader, strokes: P ? P.strokes.map(([t, amp]) => ({ t: t - P.strokes[0][0], amp })) : strokes })), light = keep(new StormLight(gpu, flash.lights)); await light.build(flash.centres);
    const snag = deadTree(ctx.rng(5)), g = shot.fence ? joinMeshes(snag, postFence(rng(7), shot.fence, { origin: shot.tree })) : snag, tb = { P: keep(gpu.buffer(g.positions)), N: keep(gpu.buffer(g.normals)), T: keep(gpu.buffer(g.uvs)) }, ib = keep(gpu.buffer(g.indices));
    const U = keep(gpu.uniforms('Scene', SCENE)), tex = (label, format = 'rgba16float', size = [width, height]) => keep(gpu.texture({ label, size, format })), bolt = tex('bolt'), mirror = tex('mirror'), depth = tex('depth', 'depth32float'), shadow = tex('shadow', 'depth32float', [2048, 2048]);
    const max = { color: { operation: 'max', srcFactor: 'one', dstFactor: 'one' }, alpha: { operation: 'max', srcFactor: 'one', dstFactor: 'one' } }, D = { write: true };
    const ch = channelPassWGSL(U), tr = treeWGSL(U), hdr = 'rgba16float';
    const land = gpu.screen({ label: 'landscape', code: landscapeWGSL(U) }), chan = gpu.raster({ label: 'channel', code: ch, targets: [{ format: hdr, blend: max }] }), chanM = gpu.raster({ label: 'channel-mirror', code: ch, vs: 'vsMirror', targets: [{ format: hdr, blend: max }] });
    const wood = gpu.raster({ label: 'tree', code: tr, targets: [hdr], depth: D }), woodM = gpu.raster({ label: 'tree-mirror', code: tr, vs: 'vsMirror', fs: 'fsMirror', targets: [hdr], depth: D }), woodS = gpu.raster({ label: 'tree-shadow', code: tr, vs: 'vsShadow', fs: null, targets: [], depth: { write: true, slope: 2, bias: 2 } }), drops = gpu.raster({ label: 'drops', code: dropsWGSL(U), targets: [{ format: hdr, blend: 'add' }], depth: { write: false } });
    const base = { view, s: U, noiseTex: light.noise, rep: gpu.samplers.repeat, smp: gpu.samplers.linear, lightVol: light.volume, boltTex: bolt, mirrorTex: mirror, shadowTex: shadow, shadowSmp: gpu.samplers.shadow, segs: flash.segBuf, lum: flash.lumBuf, ...tb };
    const clock = new FixedStep(0.0009), plasma = P && keep(new PlasmaChannel(gpu, { cell: q.cell, path: channelPath(rng(6)), ...P.sim })); let shine = [];
    const pcode = plasmaPassWGSL(U), glow = P && [undefined, 'fsMirror'].map((fs) => gpu.screen({ label: 'plasma', code: pcode, fs, targets: [hdr] }));
    const seq = (i) => (i * 0.6180339887) % 1; let sampleIx = 0;
    return {
      lens: 'global',
      async update({ dt }) {
        if (!plasma) return; let moved = !shine.length; for (let n = clock.steps(dt); n--;) { let I = 0; for (const [t, a] of P.strokes) if (plasma.time >= t) I += a * Math.exp(-(plasma.time - t) / 0.0011); plasma.step(clock.h, I * 0.4 + (plasma.time < P.hold ? 0.003 : 0), I * 2500); moved = true; }
        if (moved) shine = await plasma.lights();
      },
      render({ target, time, sub, subCount }) {
        const ft = time - shot.leader * (1 - shot.from) - (plasma ? 2.2 * clock.h : 0); // the drawn gas lags the clock by one to two steps
        flash.update(ft); light.update(flash.centres, flash.power);
        // one shadow map per sub-frame, seen from a random point of the lower channel: averaging them gives the tall, thin penumbra of a line light
        const a = shot.tree, src = V.add(flash.pos[tree.contact], [0, lerp(120, 900, seq(++sampleIx)), 0]), dir = V.norm(V.sub(src, a)), eye = V.mad(V.add(a, [0, 4, 0]), dir, 40), S = M.mul(M.ortho(-8, 8, -7, 7, 1, 90), M.lookAt(eye, V.add(a, [0, 4, 0])));
        const age = Math.max(0, ft - strokes[strokes.length - 1].t), d = params.dusk, L = flash.centres.map((c, k) => [...c, flash.power[k]]), cool = sstep(0.004, 0.06, age); let tint = V.lerp([0.60, 0.70, 1.0], [0.72, 0.62, 0.88], cool);
        if (plasma) { let sum = [1e-9, 1e-9, 1e-9]; shine.forEach((b, k) => { const w = V.dot(b.rgb, [0.3, 0.5, 0.2]); L[k + BANDS] = [...L[k].slice(0, 3), L[k][3] * 0.004]; L[k] = [...b.pos, w * 14 * 3 * params.brightness / 1e4]; sum = V.add(sum, b.rgb); }); tint = V.mul(sum, 1 / V.dot(sum, [0.3, 0.5, 0.2])); }
        U.set({ lights: L, boltXZ: [shot.at[0], shot.at[2], plasma ? 1.6 : 420, plasma ? 1 : 0], shadowM: S, dusk: [0.16 * d, 0.19 * d, 0.26 * d, d * (shot.glow ?? 1)], treeAt: [...a, 0], time, grow: flash.grow, gain: params.brightness, halo: 9, radius: 0.35, rain: params.rain, wet: params.wet, chop: params.chop, scatter: params.scatter, dtSub: view.values.dt * 0.5 / subCount, drops: 60000 * params.rain, streak: shot.rain?.streak ?? 0, rainGain: shot.rain?.gain ?? 1, bokeh: shot.rain?.bokeh ?? 0, focus: shot.rain?.focus ?? 10, cloudSteps: q.cloudSteps, tint: [...tint, cool], ...(plasma && { plasLo: [...plasma.lo, plasma.h], plasSize: [...plasma.size, clock.alpha] }) });
        const inst = flash.segments, n = g.indices.length; let p; const B = plasma && { ...base, plasA: plasma.prev, plasB: plasma.state, mistTex: plasma.mist.read };
        if (plasma) { glow[0].full(B, bolt); glow[1].full(B, mirror); } else { p = gpu.pass(bolt); chan.draw(p, base, 6, inst); p.end(); p = gpu.pass(mirror); chanM.draw(p, base, 6, inst); p.end(); }
        p = gpu.pass(null, { depth: shadow }); woodS.drawIndexed(p, base, ib, n); p.end();
        p = gpu.pass(mirror, { load: true, depth }); woodM.drawIndexed(p, base, ib, n); p.end();
        land.full(base, target); p = gpu.pass(target, { load: true, depth }); wood.drawIndexed(p, base, ib, n); drops.draw(p, base, 6, 60000); p.end();
      },
      dispose() { for (const o of own) o.destroy(); },
    };
  },
};
