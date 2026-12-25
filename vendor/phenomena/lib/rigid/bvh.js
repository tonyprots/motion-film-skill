/** lib/rigid/bvh.js — flat binary AABB tree over an external box array (6 doubles per item: min xyz, max xyz). Rebuild is O(n log n), refit O(n). */
const LEAF = 3;
export class BVH {
  constructor() { this.cap = 0; this.count = 0; this.nodes = 0; }
  _grow(n) { this.cap = Math.ceil(n * 1.5) + 16; const m = this.cap * 2; this.box = new Float64Array(6 * m); this.left = new Int32Array(m); this.start = new Int32Array(m); this.num = new Int32Array(m); this.items = new Int32Array(this.cap); this.stack = new Int32Array(256); }
  /** ids: Int32Array of item indices into B. */
  build(ids, n, B) {
    if (n > this.cap) this._grow(n); this.count = n; const it = this.items, { left, start, num } = this; for (let i = 0; i < n; i++) it[i] = ids[i]; this.nodes = 0; if (!n) return;
    const st = [0]; start[0] = 0; num[0] = n; this.nodes = 1;
    while (st.length) { const k = st.pop(), s = start[k], m = num[k]; if (m <= LEAF) { left[k] = -1; continue; }
      let ax = 1e300, ay = 1e300, az = 1e300, bx = -1e300, by = -1e300, bz = -1e300, mx = 0, my = 0, mz = 0;
      for (let i = s; i < s + m; i++) { const o = it[i] * 6, x = B[o] + B[o + 3], y = B[o + 1] + B[o + 4], z = B[o + 2] + B[o + 5]; if (x < ax) ax = x; if (x > bx) bx = x; if (y < ay) ay = y; if (y > by) by = y; if (z < az) az = z; if (z > bz) bz = z; mx += x; my += y; mz += z; }
      const ex = bx - ax, ey = by - ay, ez = bz - az, a = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2, piv = (a === 0 ? mx : a === 1 ? my : mz) / m;
      let i = s, j = s + m - 1; while (i <= j) { const o = it[i] * 6 + a; if (B[o] + B[o + 3] < piv) i++; else { const t = it[i]; it[i] = it[j]; it[j] = t; j--; } }
      let c = i - s; if (c < 1 || c > m - 1) c = m >> 1; const l = this.nodes; this.nodes += 2; left[k] = l; start[l] = s; num[l] = c; start[l + 1] = s + c; num[l + 1] = m - c; st.push(l, l + 1); }
    this.refit(B);
  }
  refit(B) {
    const { box: X, left, start, num, items } = this;
    for (let k = this.nodes - 1; k >= 0; k--) { const o = k * 6; let a, b, c, d, e, f;
      if (left[k] < 0) { a = b = c = 1e300; d = e = f = -1e300; for (let i = start[k], z = i + num[k]; i < z; i++) { const p = items[i] * 6; if (B[p] < a) a = B[p]; if (B[p + 1] < b) b = B[p + 1]; if (B[p + 2] < c) c = B[p + 2]; if (B[p + 3] > d) d = B[p + 3]; if (B[p + 4] > e) e = B[p + 4]; if (B[p + 5] > f) f = B[p + 5]; } }
      else { const l = left[k] * 6, r = l + 6; a = Math.min(X[l], X[r]); b = Math.min(X[l + 1], X[r + 1]); c = Math.min(X[l + 2], X[r + 2]); d = Math.max(X[l + 3], X[r + 3]); e = Math.max(X[l + 4], X[r + 4]); f = Math.max(X[l + 5], X[r + 5]); }
      X[o] = a; X[o + 1] = b; X[o + 2] = c; X[o + 3] = d; X[o + 4] = e; X[o + 5] = f; }
  }
  /** Writes ids of items whose box overlaps B[6*q..] into out; returns the count. */
  query(q, B, out) {
    if (!this.nodes) return 0; const { box: X, left, start, num, items, stack } = this, o = q * 6, a = B[o], b = B[o + 1], c = B[o + 2], d = B[o + 3], e = B[o + 4], f = B[o + 5]; let n = 0, sp = 1; stack[0] = 0;
    while (sp) { const k = stack[--sp], p = k * 6; if (X[p] > d || X[p + 3] < a || X[p + 1] > e || X[p + 4] < b || X[p + 2] > f || X[p + 5] < c) continue;
      if (left[k] >= 0) { stack[sp++] = left[k] + 1; stack[sp++] = left[k]; continue; }
      for (let i = start[k], z = i + num[k]; i < z; i++) { const t = items[i], r = t * 6; if (t !== q && B[r] <= d && B[r + 3] >= a && B[r + 1] <= e && B[r + 4] >= b && B[r + 2] <= f && B[r + 5] >= c && n < out.length) out[n++] = t; } }
    return n;
  }
}
