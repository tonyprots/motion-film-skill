/** WGSL chunk registry. Use `#include <name>` in any shader passed to gpu.kernel/raster/screen. Each chunk is emitted once, dependencies first. */
import { hash, noise, sampling } from './noise.js';
import { sdf, intersect } from './sdf.js';
import { color, spectral } from './color.js';
import { pbr, phase, studio } from './light.js';
import { view } from './view.js';
export const chunks = { hash, noise, sampling, sdf, intersect, color, spectral, pbr, phase, studio, view };
/** Add your own reusable chunk. */
export const registerChunk = (name, code) => { chunks[name] = code; };
export function resolveIncludes(code, seen = new Set()) {
  return code.replace(/^[ \t]*#include\s*<([\w-]+)>[^\n]*$/gm, (_, n) => { if (seen.has(n)) return ''; seen.add(n); if (chunks[n] == null) throw new Error(`Unknown WGSL chunk <${n}>. Known: ${Object.keys(chunks).join(', ')}`); return resolveIncludes(chunks[n], seen); });
}
