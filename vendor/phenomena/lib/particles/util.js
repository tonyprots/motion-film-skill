/** lib/particles/util.js — small helpers shared by the module's files. */

/** Workgroup counts for `groups` 1D workgroups, folded into 2D when the 65535 per-dimension limit would be exceeded. Pair with WGSL `linGroup`. */
export const spread = (groups) => { if (groups <= 65535) return [Math.max(1, groups), 1]; const y = Math.ceil(groups / 65535); return [Math.ceil(groups / y), y]; };

/** WGSL: linear workgroup / invocation index under `spread()`. */
export const LINEAR = /* wgsl */`
fn linGroup(wid: vec3u, nwg: vec3u) -> u32 { return wid.x + wid.y * nwg.x; }
`;

/** Run kernel `k` over n invocations (1D), any n. */
export const over1D = (k, binds, n) => k.run(binds, ...spread(Math.ceil(n / k.wg[0])));

/** Normalise a GPUBuffer | typed array | byte size into a GPUBuffer. */
export const asBuffer = (gpu, x) => (x instanceof GPUBuffer ? x : gpu.buffer(x));
