/**
 * lib/mesh/tables.js — marching-cubes case table, derived instead of typed in.
 * Corner c sits at (c&1, c>>1&1, c>>2&1). Edge e = axis*4 + k; its lower corner and axis are EDGE_BASE[e], floor(e/4). Bit c of a case is set when corner c is inside (field < iso).
 * On ambiguous faces the two inside corners are always separated. The rule only looks at the face's own four corners, so neighbouring cells
 * agree and the surface is closed by construction (cf. Montani, Scateni & Scopigno 1994). Loops are triangulated without diagonals inside a cube face
 * wherever possible, which keeps the welded index mesh 2-manifold.
 */
export const EDGE_BASE = []; for (let ax = 0; ax < 3; ax++) for (let k = 0; k < 4; k++) { const u = (ax + 1) % 3, v = (ax + 2) % 3; EDGE_BASE.push(((k & 1) << u) | ((k >> 1) << v)); }
const edgeId = (a, b) => { const lo = Math.min(a, b), ax = Math.log2(a ^ b); return EDGE_BASE.findIndex((c, e) => c === lo && (e >> 2) === ax); };
const FACES = []; for (let ax = 0; ax < 3; ax++) for (const s of [0, 1]) { const u = 1 << (ax + 1) % 3, v = 1 << (ax + 2) % 3, b = s << ax, q = [b, b | u, b | u | v, b | v]; FACES.push(s ? q : q.reverse()); } // CCW seen from outside
const edgeFaces = Array.from({ length: 12 }, (_, e) => FACES.map((f, i) => (f.some((c, k) => edgeId(c, f[(k + 1) % 4]) === e) ? i : -1)).filter((i) => i >= 0));
const shareFace = (a, b) => edgeFaces[a].some((f) => edgeFaces[b].includes(f));
function triangulateLoop(L) { // all triangulations by recursion, fewest in-face diagonals
  const memo = new Map(), go = (i, j) => { if (j - i < 2) return [0, []]; const k = i * 16 + j; if (memo.has(k)) return memo.get(k); let best = [Infinity, null]; for (let m = i + 1; m < j; m++) { const a = go(i, m), b = go(m, j), c = a[0] + b[0] + (m - i > 1 && shareFace(L[i], L[m]) ? 1 : 0) + (j - m > 1 && shareFace(L[m], L[j]) ? 1 : 0); if (c < best[0]) best = [c, [...a[1], ...b[1], L[i], L[j], L[m]]]; } memo.set(k, best); return best; }; return go(0, L.length - 1);
}
export const TRI_TABLE = [], stats = { maxTriangles: 0, faceDiagonals: 0 };
for (let cs = 0; cs < 256; cs++) {
  const inside = (c) => (cs >> c) & 1, next = new Map();
  for (const f of FACES) for (let k = 0; k < 4; k++) { // walking the face CCW: a segment starts where we leave the inside and ends where we entered it
    const a = f[k], b = f[(k + 1) % 4]; if (!inside(a) || inside(b)) continue; let j = k; while (inside(f[j])) j = (j + 3) % 4; next.set(edgeId(a, b), edgeId(f[j], f[(j + 1) % 4])); }
  const tris = []; while (next.size) { const s = next.keys().next().value, L = []; let e = s; do { L.push(e); const n = next.get(e); next.delete(e); e = n; } while (e !== s); const [d, t] = triangulateLoop(L); stats.faceDiagonals += d; tris.push(...t); }
  TRI_TABLE.push(tris); stats.maxTriangles = Math.max(stats.maxTriangles, tris.length / 3);
}
/** Packed for WGSL: 2 u32 per case, 16 nibbles. Nibble 0 = triangle count, nibbles 1..15 = edge ids. */
export function mcTableData() { const o = new Uint32Array(512); TRI_TABLE.forEach((t, c) => { o[c * 2] = t.length / 3; t.forEach((e, i) => { const s = i + 1; o[c * 2 + (s >> 3)] |= e << ((s & 7) * 4); }); }); return o; }
