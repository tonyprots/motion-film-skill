/** Numerical validation of lib/fluid3d. Run: node tools/render.mjs lib/fluid3d/test still --verbose --w 640 --h 360 */
import { GasSolver, Multigrid } from '../index.js';
const f = (x) => Number(x).toExponential(3);
const time = async (gpu, n, fn) => { await gpu.sync(); const t = performance.now(); for (let i = 0; i < n; i++) { fn(); if (i % 4 === 3) await gpu.sync(); } await gpu.sync(); return (performance.now() - t) / n; };

async function poisson(gpu) {
  for (const [name, closed] of [['open top', false], ['closed box', true]]) {
    const size = [128, 192, 128], mg = new Multigrid(gpu, { size });
    gpu.kernel({ label: 'fill', code: `
      @group(0) @binding(0) var w: texture_storage_3d<rgba8unorm, write>; @group(0) @binding(1) var r: texture_storage_3d<r32float, write>;
      const N = vec3i(${size});
      fn d(x: vec3f) -> f32 { return length(x - vec3f(60.3, 70.1, 66.6)) - 21.7; }
      fn o(i: vec3i, a: i32) -> f32 { var x = vec3f(i) + 0.5; x[a] -= 0.5; var m = N; m[a] += 1; if (any(i >= m) || i[a] == 0 || (i[a] == N[a] && (a != 1 || ${closed}))) { return 0.0; } let f = clamp(0.5 + d(x), 0.0, 1.0); return select(f, 0.0, f < 0.05); }
      @compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) g: vec3u) { let i = vec3i(g); if (any(i > N)) { return; } let v = vec3f(o(i,0), o(i,1), o(i,2)); let q = max(v, vec3f(o(i + vec3i(1,0,0),0), o(i + vec3i(0,1,0),1), o(i + vec3i(0,0,1),2)));
        let a = max(q.x, max(q.y, q.z)); textureStore(w, i, vec4f(v, select(0.0, 1.0, a > 0.0))); if (all(i < N)) { let x = vec3f(i); textureStore(r, i, vec4f(select(0.0, sin(x.x * 0.21) * cos(x.y * 0.043) + 0.4 * sin(x.z * 1.7 + x.y) + 0.3, a > 0.0))); } }` }).over({ w: mg.weights, r: mg.rhs }, size.map((s) => s + 1));
    mg.coarsen(); if (closed) mg.removeMean(); let s = []; s.push((await mg.residual()).relative); for (let c = 0; c < 6; c++) { mg.solve({ cycles: 1 }); s.push((await mg.residual()).relative); }
    console.log(`multigrid ${size} ${name} + sphere, ${mg.levels.length} levels, relative residual per V-cycle: ${s.map(f).join('  ')}`); console.log(`  V-cycle ${(await time(gpu, 40, () => mg.solve({ cycles: 1 }))).toFixed(2)} ms`); mg.destroy();
  }
}
const BLOB = `fn gasEmit(p: vec3f, g: ptr<function, Gas>, dt: f32) { if (sim.step < 1u) { let d = length(p - vec3f(0.0, 1.2, 0.0)); (*g).density = smoothstep(0.6, 0.3, d); (*g).temperature = 600.0 * smoothstep(0.6, 0.3, d); } }`;
async function conservation(gpu, mc = 1) {
  if (mc) await conservation(gpu, 0); console.log(`closed box, MacCormack ${mc ? 'on' : 'off'} for the scalars`);
  const s = new GasSolver(gpu, { size: [96, 128, 96], voxel: 0.03, open: false, params: { cooling: 0, weight: 0, vorticity: 0, maccormack: mc }, hooks: { emitter: BLOB } });
  let a; for (let i = 0; i <= 180; i++) { s.step(1 / 60); if (i % 4 === 0) await gpu.sync(); if (i % 60 === 0) { const t = await s.stats(); a ||= t; console.log(`closed box t=${t.time.toFixed(2)} mass ${(t.mass / a.mass).toFixed(4)} heat ${(t.heat / a.heat).toFixed(4)} KE ${f(t.kinetic)} max|u| ${t.maxSpeed.toFixed(2)} div rms ${f(t.divRms)} max ${f(t.divMax)} 1/s  bad=${t.bad}`); } } s.destroy();
}
async function still(gpu) { // no forcing: nothing may move; pure translation: mass and peak preserved
  const s = new GasSolver(gpu, { size: [128, 64, 64], voxel: 1 / 64, open: true, params: { buoyancy: 0, weight: 0, cooling: 0, vorticity: 0 }, hooks: { emitter: `fn gasEmit(p: vec3f, g: ptr<function, Gas>, dt: f32) { if (sim.step < 1u) { (*g).velocity = vec3f(0.5, 0.0, 0.0); (*g).density = exp(-dot(p - vec3f(-0.6, 0.5, 0.0), p - vec3f(-0.6, 0.5, 0.0)) * 200.0); } }` } });
  let a; for (let i = 0; i <= 120; i++) { s.step(1 / 60); if (i === 0) a = await s.stats(); if (i % 8 === 0) await gpu.sync(); } const t = await s.stats(); console.log(`translation 1 m (64 cells, 120 steps): mass ${(t.mass / a.mass).toFixed(4)} peak ${(t.maxDensity / a.maxDensity).toFixed(4)} max|u| ${a.maxSpeed.toFixed(4)} -> ${t.maxSpeed.toFixed(4)}`); s.destroy();
}
async function explosion(gpu) { // stability under violent expansion + volume added must equal the integrated source
  const s = new GasSolver(gpu, { size: [96, 96, 96], voxel: 0.1, params: { expansion: 20, burnRate: 10, radiativeCooling: 0.5 }, hooks: { emitter: `fn gasEmit(p: vec3f, g: ptr<function, Gas>, dt: f32) { if (sim.time < 0.1 && length(p - vec3f(0.0, 1.5, 0.0)) < 1.0) { (*g).fuel = 1.0; (*g).temperature = 1500.0; } }` } });
  for (let i = 0; i <= 120; i++) { s.step(1 / 60); if (i % 4 === 0) await gpu.sync(); if ([2, 6, 20, 60, 120].includes(i)) { const t = await s.stats(); console.log(`explosion t=${t.time.toFixed(2)} max|u| ${t.maxSpeed.toFixed(1)} T ${t.maxTemperature.toFixed(0)} mass ${t.mass.toFixed(2)} div rms ${f(t.divRms)} max ${f(t.divMax)} bad=${t.bad}`); } } s.destroy();
}
async function perf(gpu) {
  for (const size of [[96, 128, 96], [128, 192, 128], [192, 256, 192], [256, 384, 256]]) {
    const s = new GasSolver(gpu, { size, voxel: 0.03, detail: true, params: { turbulence: 2 }, hooks: { emitter: BLOB } }); s.step(1 / 60); await gpu.sync();
    console.log(`step ${size.join('x')}: ${(await time(gpu, 12, () => { s.step(1 / 60); if (size[0] > 128) gpu.flush(); })).toFixed(1)} ms, ${(s.bytes / 2 ** 20).toFixed(0)} MiB`); s.destroy();
  }
}
export default { id: 'fluid3d-test', number: 0, title: 'fluid3d tests', category: 'Tests', summary: '', params: {}, quality: { high: { subframes: 1 } }, shots: { hero: { duration: 1, camera: () => ({ eye: [0, 0, 5], target: [0, 0, 0] }) } },
  async create({ gpu, q }) { const T = { poisson, still, conservation, explosion, perf, ...(await import('./render-tests.js').catch(() => ({ tests: {} }))).tests }; for (const [k, fn] of Object.entries(T)) if (q.only ? String(q.only).split(',').includes(k) : true) await fn(gpu, undefined); return { render({ target }) { gpu.pass(target, { clear: [0.1, 0.3, 0.1, 1] }).end(); } }; } };
