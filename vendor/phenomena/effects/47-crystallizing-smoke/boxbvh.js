/** boxbvh.js — binned-SAH bounding volume hierarchy over arbitrary boxes, for GPU traversal. No dependencies. */
/**
 * @param {Float32Array} boxes 6 floats per item (min xyz, max xyz)
 * @param {ArrayLike<number>} items item ids to include
 * @param {ArrayLike<number>} key one number per item; every node stores the minimum of its subtree (used to skip what does not exist yet)
 * @returns {{nodes:Float32Array, order:Uint32Array}} node = [min xyz, first(u32)], [max xyz, count(u8) | quantised key << 8]; inner nodes have count 0 and children first, first+1
 */
export function buildBoxBVH(boxes, items, key, { leaf = 4, keyScale = 1000 } = {}) {
  const n = items.length, order = Uint32Array.from(items), N = new Float32Array(Math.max(1, 2 * n) * 8), U = new Uint32Array(N.buffer), BINS = 12, c = (i, a) => boxes[i * 6 + a] + boxes[i * 6 + a + 3]; let nn = 1; const st = [[0, 0, n]], area = (b) => { const x = b[3] - b[0], y = b[4] - b[1], z = b[5] - b[2]; return x < 0 ? 0 : x * y + y * z + z * x; }, empty = () => [1e9, 1e9, 1e9, -1e9, -1e9, -1e9];
  const grow = (b, i) => { for (let k = 0; k < 3; k++) { const l = boxes[i * 6 + k], h = boxes[i * 6 + k + 3]; if (l < b[k]) b[k] = l; if (h > b[k + 3]) b[k + 3] = h; } }, join = (a, b) => { for (let k = 0; k < 3; k++) { a[k] = Math.min(a[k], b[k]); a[k + 3] = Math.max(a[k + 3], b[k + 3]); } };
  while (st.length) {
    const [id, s, e] = st.pop(), B = empty(), lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9]; let K = 1e9;
    for (let i = s; i < e; i++) { const t = order[i]; grow(B, t); K = Math.min(K, key[t]); for (let k = 0; k < 3; k++) { const x = c(t, k); if (x < lo[k]) lo[k] = x; if (x > hi[k]) hi[k] = x; } }
    const o = id * 8, q = Math.max(0, Math.min(0xffffff, Math.floor(K * keyScale))); N.set(B.slice(0, 3), o); N.set(B.slice(3), o + 4); const makeLeaf = () => { U[o + 3] = s; U[o + 7] = ((e - s) | (q << 8)) >>> 0; };
    if (e - s <= leaf) { makeLeaf(); continue; }
    let best = Infinity, ba = 0, bs = 0;
    for (let a = 0; a < 3; a++) { const w = hi[a] - lo[a]; if (w < 1e-9) continue; const bb = Array.from({ length: BINS }, empty), bc = new Array(BINS).fill(0); for (let i = s; i < e; i++) { const t = order[i], b = Math.min(BINS - 1, Math.floor((c(t, a) - lo[a]) / w * BINS)); bc[b]++; grow(bb[b], t); }
      const R = empty(), ra = []; let rc = 0; for (let b = BINS - 1; b > 0; b--) { join(R, bb[b]); rc += bc[b]; ra[b] = area(R) * rc; } const L = empty(); let lc = 0; for (let b = 1; b < BINS; b++) { join(L, bb[b - 1]); lc += bc[b - 1]; const cost = area(L) * lc + ra[b]; if (lc && lc < e - s && cost < best) { best = cost; ba = a; bs = b; } } }
    let m = s; if (best < Infinity) { const w = hi[ba] - lo[ba]; let j = e - 1; while (m <= j) { if (Math.min(BINS - 1, Math.floor((c(order[m], ba) - lo[ba]) / w * BINS)) < bs) m++; else { const t = order[m]; order[m] = order[j]; order[j--] = t; } } } if (m === s || m === e) m = (s + e) >> 1;
    U[o + 3] = nn; U[o + 7] = (q << 8) >>> 0; st.push([nn, s, m], [nn + 1, m, e]); nn += 2;
  }
  return { nodes: N.slice(0, nn * 8), order };
}
