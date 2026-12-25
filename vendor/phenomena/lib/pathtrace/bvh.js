/**
 * lib/pathtrace/bvh.js — binned-SAH BVH2 on typed arrays, collapsed to a 4-wide BVH in breadth-first order. No GPU, no dependencies.
 *
 * BVH4 node = 32 words (128 bytes):  lo.x[4] lo.y[4] lo.z[4]  hi.x[4] hi.y[4] hi.z[4]  child[4]  pad[4]
 * child: internal = absolute node index; leaf = 0x80000000 | (count-1) << 28 | first (28 bits); 0xFFFFFFFF = empty slot.
 */
export const EMPTY = 0xffffffff, NODE_WORDS = 32;
const BINS = 16;

/**
 * Build a binary SAH tree over boxes. `boxes`: Float32Array of n*6 (lo.xyz, hi.xyz).
 * Returns { order: Uint32Array(n), node bounds, left/first, count } where count > 0 marks a leaf.
 */
export function buildBVH2(boxes, n, { leafSize = 4, traversalCost = 1.2 } = {}) {
  const order = new Uint32Array(n), cen = new Float32Array(n * 3), max = Math.max(1, 2 * n);
  const nb = new Float32Array(max * 6), left = new Uint32Array(max), count = new Uint32Array(max);
  for (let i = 0; i < n; i++) { order[i] = i; const b = i * 6, c = i * 3; cen[c] = (boxes[b] + boxes[b + 3]) * 0.5; cen[c + 1] = (boxes[b + 1] + boxes[b + 4]) * 0.5; cen[c + 2] = (boxes[b + 2] + boxes[b + 5]) * 0.5; }
  const bc = new Uint32Array(BINS * 3), bb = new Float32Array(BINS * 18), ra = new Float32Array(BINS), rc = new Uint32Array(BINS);
  let used = 1; left[0] = 0; count[0] = n; const stack = [0];
  while (stack.length) {
    const ni = stack.pop(), first = left[ni], cnt = count[ni], end = first + cnt;
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity, a0 = Infinity, a1 = Infinity, a2 = Infinity, c0 = -Infinity, c1 = -Infinity, c2 = -Infinity;
    for (let i = first; i < end; i++) {
      const t = order[i], b = t * 6, c = t * 3;
      if (boxes[b] < x0) x0 = boxes[b]; if (boxes[b + 1] < y0) y0 = boxes[b + 1]; if (boxes[b + 2] < z0) z0 = boxes[b + 2];
      if (boxes[b + 3] > x1) x1 = boxes[b + 3]; if (boxes[b + 4] > y1) y1 = boxes[b + 4]; if (boxes[b + 5] > z1) z1 = boxes[b + 5];
      const p = cen[c], q = cen[c + 1], r = cen[c + 2]; if (p < a0) a0 = p; if (p > c0) c0 = p; if (q < a1) a1 = q; if (q > c1) c1 = q; if (r < a2) a2 = r; if (r > c2) c2 = r;
    }
    const o = ni * 6; nb[o] = x0; nb[o + 1] = y0; nb[o + 2] = z0; nb[o + 3] = x1; nb[o + 4] = y1; nb[o + 5] = z1;
    if (cnt <= 1) continue;
    const ex = x1 - x0, ey = y1 - y0, ez = z1 - z0, areaP = ex * ey + ey * ez + ez * ex;
    // bin all three axes in one sweep
    const k0 = c0 > a0 ? BINS * 0.99999 / (c0 - a0) : 0, k1 = c1 > a1 ? BINS * 0.99999 / (c1 - a1) : 0, k2 = c2 > a2 ? BINS * 0.99999 / (c2 - a2) : 0;
    bc.fill(0); for (let i = 0; i < BINS * 3; i++) { const j = i * 6; bb[j] = bb[j + 1] = bb[j + 2] = Infinity; bb[j + 3] = bb[j + 4] = bb[j + 5] = -Infinity; }
    for (let i = first; i < end; i++) {
      const t = order[i], b = t * 6, c = t * 3, u0 = boxes[b], u1 = boxes[b + 1], u2 = boxes[b + 2], v0 = boxes[b + 3], v1 = boxes[b + 4], v2 = boxes[b + 5];
      for (let ax = 0; ax < 3; ax++) {
        const k = ax === 0 ? k0 : ax === 1 ? k1 : k2; if (k === 0) continue;
        const s = ax * BINS + (((cen[c + ax] - (ax === 0 ? a0 : ax === 1 ? a1 : a2)) * k) | 0), j = s * 6; bc[s]++;
        if (u0 < bb[j]) bb[j] = u0; if (u1 < bb[j + 1]) bb[j + 1] = u1; if (u2 < bb[j + 2]) bb[j + 2] = u2; if (v0 > bb[j + 3]) bb[j + 3] = v0; if (v1 > bb[j + 4]) bb[j + 4] = v1; if (v2 > bb[j + 5]) bb[j + 5] = v2;
      }
    }
    let best = Infinity, bAx = -1, bS = 0;
    for (let ax = 0; ax < 3; ax++) {
      if ((ax === 0 ? k0 : ax === 1 ? k1 : k2) === 0) continue; const base = ax * BINS;
      let l0 = Infinity, l1 = Infinity, l2 = Infinity, h0 = -Infinity, h1 = -Infinity, h2 = -Infinity, c = 0;
      for (let s = BINS - 1; s > 0; s--) { const j = (base + s) * 6; if (bb[j] < l0) l0 = bb[j]; if (bb[j + 1] < l1) l1 = bb[j + 1]; if (bb[j + 2] < l2) l2 = bb[j + 2]; if (bb[j + 3] > h0) h0 = bb[j + 3]; if (bb[j + 4] > h1) h1 = bb[j + 4]; if (bb[j + 5] > h2) h2 = bb[j + 5]; c += bc[base + s]; rc[s] = c; const a = h0 - l0, b = h1 - l1, d = h2 - l2; ra[s] = c ? a * b + b * d + d * a : 0; }
      l0 = l1 = l2 = Infinity; h0 = h1 = h2 = -Infinity; c = 0;
      for (let s = 0; s < BINS - 1; s++) { const j = (base + s) * 6; if (bb[j] < l0) l0 = bb[j]; if (bb[j + 1] < l1) l1 = bb[j + 1]; if (bb[j + 2] < l2) l2 = bb[j + 2]; if (bb[j + 3] > h0) h0 = bb[j + 3]; if (bb[j + 4] > h1) h1 = bb[j + 4]; if (bb[j + 5] > h2) h2 = bb[j + 5]; c += bc[base + s]; if (!c || !rc[s + 1]) continue; const a = h0 - l0, b = h1 - l1, d = h2 - l2, cost = (a * b + b * d + d * a) * c + ra[s + 1] * rc[s + 1]; if (cost < best) { best = cost; bAx = ax; bS = s; } }
    }
    if (cnt <= leafSize && (bAx < 0 || best + traversalCost * areaP >= cnt * areaP)) continue;
    let mid;
    if (bAx < 0) mid = first + (cnt >> 1); // coincident centroids: split by index
    else {
      const k = bAx === 0 ? k0 : bAx === 1 ? k1 : k2, m = bAx === 0 ? a0 : bAx === 1 ? a1 : a2; let i = first, j = end - 1;
      while (i <= j) { const t = order[i]; if ((((cen[t * 3 + bAx] - m) * k) | 0) <= bS) i++; else { order[i] = order[j]; order[j] = t; j--; } } mid = i;
      if (mid === first || mid === end) mid = first + (cnt >> 1);
    }
    const l = used; used += 2; left[l] = first; count[l] = mid - first; left[l + 1] = mid; count[l + 1] = end - mid; left[ni] = l; count[ni] = 0; stack.push(l + 1, l);
  }
  return { order, bounds: nb, left, count, nodes: used };
}

/** Collapse to BVH4. Children are absolute (nodeBase added); leaf firsts get leafBase added. `leafMap(i)` optionally renames single-item leaves (TLAS). */
export function collapseBVH4(b2, { nodeBase = 0, leafBase = 0, leafMap = null } = {}) {
  const { bounds, left, count } = b2, area = (i) => { const o = i * 6, x = bounds[o + 3] - bounds[o], y = bounds[o + 4] - bounds[o + 1], z = bounds[o + 5] - bounds[o + 2]; return x * y + y * z + z * x; };
  let cap = Math.max(4, b2.nodes), F = new Float32Array(cap * NODE_WORDS), U = new Uint32Array(F.buffer); const queue = [0], levels = []; let used = 1, i = 0;
  while (i < used) {
    const start = i, stop = used; levels.push([start + nodeBase, stop - start]);
    for (; i < stop; i++) {
      const src = queue[i], kids = count[src] ? [src] : [left[src], left[src] + 1];
      while (kids.length < 4) { let bi = -1, ba = -1; for (let k = 0; k < kids.length; k++) if (!count[kids[k]]) { const a = area(kids[k]); if (a > ba) { ba = a; bi = k; } } if (bi < 0) break; const l = left[kids[bi]]; kids[bi] = l; kids.push(l + 1); }
      const o = i * NODE_WORDS;
      for (let k = 0; k < 4; k++) {
        if (k >= kids.length) { for (let a = 0; a < 3; a++) { F[o + a * 4 + k] = 1e30; F[o + 12 + a * 4 + k] = -1e30; } U[o + 24 + k] = EMPTY; continue; }
        const c = kids[k], b = c * 6; for (let a = 0; a < 3; a++) { F[o + a * 4 + k] = bounds[b + a]; F[o + 12 + a * 4 + k] = bounds[b + 3 + a]; }
        if (count[c]) U[o + 24 + k] = (0x80000000 | ((count[c] - 1) << 28) | (leafMap ? leafMap(b2.order[left[c]]) : left[c] + leafBase)) >>> 0; else { U[o + 24 + k] = used + nodeBase; queue[used++] = c; }
      }
    }
  }
  return { words: U.subarray(0, used * NODE_WORDS), count: used, levels };
}

/** Boxes of indexed triangles. */
export function triangleBoxes(positions, indices) {
  const n = indices ? indices.length / 3 : positions.length / 9, out = new Float32Array(n * 6);
  for (let t = 0; t < n; t++) {
    const a = (indices ? indices[t * 3] : t * 3) * 3, b = (indices ? indices[t * 3 + 1] : t * 3 + 1) * 3, c = (indices ? indices[t * 3 + 2] : t * 3 + 2) * 3;
    for (let k = 0; k < 3; k++) { const p = positions[a + k], q = positions[b + k], r = positions[c + k]; out[t * 6 + k] = Math.min(p, q, r); out[t * 6 + 3 + k] = Math.max(p, q, r); }
  }
  return out;
}
/** Surface-area-heuristic cost of a BVH4 (for tests and for deciding when a refit tree should be rebuilt). */
export function sahCost(words, count) {
  const F = new Float32Array(words.buffer, words.byteOffset, count * NODE_WORDS), U = words; let c = 0, root = 0;
  for (let i = 0; i < count; i++) { let x0 = 1e30, y0 = 1e30, z0 = 1e30, x1 = -1e30, y1 = -1e30, z1 = -1e30; const o = i * NODE_WORDS;
    for (let k = 0; k < 4; k++) { const ch = U[o + 24 + k]; if (ch === EMPTY) continue; const a = F[o + k], b = F[o + 4 + k], d = F[o + 8 + k], e = F[o + 12 + k], f = F[o + 16 + k], g = F[o + 20 + k]; x0 = Math.min(x0, a); y0 = Math.min(y0, b); z0 = Math.min(z0, d); x1 = Math.max(x1, e); y1 = Math.max(y1, f); z1 = Math.max(z1, g); if (ch >>> 31) c += (((ch >>> 28) & 7) + 1) * ((e - a) * (f - b) + (f - b) * (g - d) + (g - d) * (e - a)); }
    const A = (x1 - x0) * (y1 - y0) + (y1 - y0) * (z1 - z0) + (z1 - z0) * (x1 - x0); if (!i) root = A; c += A; }
  return c / root;
}
