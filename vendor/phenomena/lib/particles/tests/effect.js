/** Numeric validation, run headless: node tools/render.mjs lib/particles/tests still --shot primitives --t 0 --w 64 --h 64 */
import { suites } from './suites.js';
const shots = Object.fromEntries(Object.keys(suites).map((k) => [k, { duration: 1, camera: () => ({ eye: [0, 0, 5], target: [0, 0, 0] }) }]));
export default {
  id: 'particles-tests', number: 0, title: 'lib/particles validation', category: 'Tests', summary: 'Numeric checks', shots, quality: { high: { subframes: 1 } },
  async create({ gpu, shotName, view }) {
    const log = (m) => console.log('[phx] ' + m), check = (name, ok, extra = '') => { log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${extra}`); if (!ok) console.error('test failed: ' + name + ' ' + extra); };
    /** GPU ms of f(), from timestamp queries around `reps` repetitions in one submission (median of 5). */
    const qs = gpu.device.createQuerySet({ type: 'timestamp', count: 2 }), qb = gpu.buffer(16, { usage: GPUBufferUsage.QUERY_RESOLVE });
    const stamp = (i) => gpu.enc.beginComputePass({ timestampWrites: { querySet: qs, endOfPassWriteIndex: i } }).end();
    const time = async (f, reps = 4) => { const v = []; for (let k = 0; k < 5; k++) { await gpu.sync(); stamp(0); for (let i = 0; i < reps; i++) f(); stamp(1); gpu.enc.resolveQuerySet(qs, 0, 2, qb, 0); const t = await gpu.read(qb, BigUint64Array, 16); v.push(Number(t[1] - t[0]) / 1e6 / reps); } return v.sort((a, b) => a - b)[2]; };
    /** Raster work is not covered by compute timestamps: wall clock of 24 repetitions minus an empty round trip, both ended by a mapped readback; minimum of 6 trials. */
    const wall = async (f, reps = 24) => { const run = async (n) => { await gpu.read(qb, Uint32Array, 16); const t = performance.now(); for (let i = 0; i < n; i++) { f(); gpu.flush(); } await gpu.read(qb, Uint32Array, 16); return performance.now() - t; }; let a = 1e9, b = 1e9; for (let k = 0; k < 6; k++) { a = Math.min(a, await run(0)); b = Math.min(b, await run(reps)); } return (b - a) / reps; };
    await suites[shotName]({ gpu, log, check, time, wall, view });
    const s = gpu.screen({ code: '@fragment fn fs(in: FsIn) -> @location(0) vec4f { return vec4f(in.uv, 0.0, 1.0); }' });
    return { render({ target }) { s.full({}, target); }, dispose() {} };
  },
};
