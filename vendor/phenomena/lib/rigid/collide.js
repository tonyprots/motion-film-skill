/**
 * lib/rigid/collide.js — contact manifolds between convex shapes, all in world space.
 * Hull–hull: full separating-axis test (faces of A, faces of B, Gauss-map-pruned edge pairs; Gregorius, GDC 2013) followed by reference-face clipping (at most 8 points).
 * Output `M`: normal (from A to B), n points, witness points on A and B, and the winning feature (used as next step's hint).
 */
export const M = { nx: 0, ny: 0, nz: 0, n: 0, A: new Float64Array(24), B: new Float64Array(24), kind: 0, index: 0 };
const MAXP = 256, P0 = new Float64Array(3 * MAXP), P1 = new Float64Array(3 * MAXP), SEP = new Float64Array(MAXP), used = new Uint8Array(MAXP), eA = new Int32Array(4096), eB = new Int32Array(4096);

/** Copy the m candidate points in P (with SEP) into M. More than MAXC points are reduced to the extremes along 8 in-plane directions, with the deepest point always kept (dropping real support corners makes bodies rock). */
export const MAXC = 8;
function emit(P, m, nx, ny, nz, onB) {
  M.n = 0; M.nx = nx; M.ny = ny; M.nz = nz;
  const put = (i) => { const k = M.n++ * 3, s = SEP[i], x = P[3 * i], y = P[3 * i + 1], z = P[3 * i + 2]; if (onB) { M.B[k] = x; M.B[k + 1] = y; M.B[k + 2] = z; M.A[k] = x - s * nx; M.A[k + 1] = y - s * ny; M.A[k + 2] = z - s * nz; } else { M.A[k] = x; M.A[k + 1] = y; M.A[k + 2] = z; M.B[k] = x + s * nx; M.B[k + 1] = y + s * ny; M.B[k + 2] = z + s * nz; } };
  if (m <= MAXC) { for (let i = 0; i < m; i++) put(i); return M.n; }
  let ux, uy, uz; if (Math.abs(nx) < 0.57) { ux = 0; uy = nz; uz = -ny; } else { ux = -nz; uy = 0; uz = nx; } const l = 1 / Math.sqrt(ux * ux + uy * uy + uz * uz); ux *= l; uy *= l; uz *= l; const vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux;
  let deep = 0; for (let i = 0; i < m; i++) { used[i] = 0; if (SEP[i] < SEP[deep]) deep = i; } used[deep] = 1; put(deep);
  for (let d = 0; d < 8 && M.n < MAXC; d++) { const c = COS8[d], s = COS8[(d + 6) & 7], x = c * ux + s * vx, y = c * uy + s * vy, z = c * uz + s * vz; let b = 0, bs = -1e300; for (let i = 0; i < m; i++) { const q = P[3 * i] * x + P[3 * i + 1] * y + P[3 * i + 2] * z; if (q > bs) { bs = q; b = i; } } if (!used[b]) { used[b] = 1; put(b); } }
  return M.n;
}
const COS8 = Array.from({ length: 8 }, (_, i) => Math.cos(i * Math.PI / 4));

/** Hulls ha, hb with world vertices V[va..], world normals N[na..], tight boxes X[6*ia..], centres C[3*ia..]. Returns number of points (0 = separated by more than margin). */
export function hullHull(ha, va, na, ia, hb, vb, nb, ib, V, N, X, C, margin, slop, hk, hi) {
  const nva = ha.nv * 3, nvb = hb.nv * 3, oa = ia * 6, ob = ib * 6; M.n = 0;
  const faceSep = (f, h, v0, n0, u0, nu) => { const o = n0 + 3 * f, x = N[o], y = N[o + 1], z = N[o + 2], w = v0 + 3 * h.faceVerts[h.faceStart[f]], d = x * V[w] + y * V[w + 1] + z * V[w + 2]; let m = 1e300; for (let i = u0, e = u0 + nu; i < e; i += 3) { const s = x * V[i] + y * V[i + 1] + z * V[i + 2]; if (s < m) m = s; } return m - d; };
  // last step's axis first: most near misses end here
  if (hk === 1) { if (hi < ha.nf && faceSep(hi, ha, va, na, vb, nvb) > margin) { M.kind = 1; M.index = hi; return 0; } } else if (hk === 2) { if (hi < hb.nf && faceSep(hi, hb, vb, nb, va, nva) > margin) { M.kind = 2; M.index = hi; return 0; } }
  let sa = -1e300, fa = 0, sb = -1e300, fb = 0;
  for (let f = 0; f < ha.nf; f++) { const s = faceSep(f, ha, va, na, vb, nvb); if (s > sa) { sa = s; fa = f; if (s > margin) { M.kind = 1; M.index = f; return 0; } } }
  for (let f = 0; f < hb.nf; f++) { const s = faceSep(f, hb, vb, nb, va, nva); if (s > sb) { sb = s; fb = f; if (s > margin) { M.kind = 2; M.index = f; return 0; } } }
  const face = Math.max(sa, sb), grow = margin + Math.max(0, -face) + slop, tol = hk === 3 ? 0 : slop * 0.25; let se = -1e300, ea = -1, eb = -1, ex = 0, ey = 0, ez = 0;
  // edges that can carry the closest feature must touch the other hull's grown box
  let ka = 0, kb = 0; const Ea = ha.edges, Eb = hb.edges;
  const cull = (E, ne, v0, o, out) => { const x0 = X[o] - grow, y0 = X[o + 1] - grow, z0 = X[o + 2] - grow, x1 = X[o + 3] + grow, y1 = X[o + 4] + grow, z1 = X[o + 5] + grow; let k = 0; for (let i = 0; i < ne; i++) { const p = v0 + 3 * E[4 * i], q = v0 + 3 * E[4 * i + 1]; if ((V[p] < x0 && V[q] < x0) || (V[p] > x1 && V[q] > x1) || (V[p + 1] < y0 && V[q + 1] < y0) || (V[p + 1] > y1 && V[q + 1] > y1) || (V[p + 2] < z0 && V[q + 2] < z0) || (V[p + 2] > z1 && V[q + 2] > z1)) continue; out[k++] = i; } return k; };
  ka = cull(Ea, ha.ne, va, ob, eA); kb = cull(Eb, hb.ne, vb, oa, eB);
  const cx = C[3 * ia], cy = C[3 * ia + 1], cz = C[3 * ia + 2];
  for (let i = 0; i < ka; i++) {
    const e = eA[i] * 4, p = va + 3 * Ea[e], q = va + 3 * Ea[e + 1], n0 = na + 3 * Ea[e + 2], n1 = na + 3 * Ea[e + 3], ax = V[p], ay = V[p + 1], az = V[p + 2], ux = V[q] - ax, uy = V[q + 1] - ay, uz = V[q + 2] - az, uu = ux * ux + uy * uy + uz * uz, a0 = N[n0], a1 = N[n0 + 1], a2 = N[n0 + 2], b0 = N[n1], b1 = N[n1 + 1], b2 = N[n1 + 2];
    for (let j = 0; j < kb; j++) {
      const g = eB[j] * 4, m0 = nb + 3 * Eb[g + 2], m1 = nb + 3 * Eb[g + 3], cba = -(N[m0] * ux + N[m0 + 1] * uy + N[m0 + 2] * uz), dba = -(N[m1] * ux + N[m1 + 1] * uy + N[m1 + 2] * uz); if (cba * dba >= 0) continue;
      const r = vb + 3 * Eb[g], t = vb + 3 * Eb[g + 1], wx = V[t] - V[r], wy = V[t + 1] - V[r + 1], wz = V[t + 2] - V[r + 2], adc = a0 * wx + a1 * wy + a2 * wz, bdc = b0 * wx + b1 * wy + b2 * wz; if (adc * bdc >= 0 || cba * bdc <= 0) continue;
      let x = uy * wz - uz * wy, y = uz * wx - ux * wz, z = ux * wy - uy * wx; const l2 = x * x + y * y + z * z; if (l2 < 1e-6 * uu * (wx * wx + wy * wy + wz * wz)) continue; let l = 1 / Math.sqrt(l2); if (x * (ax - cx) + y * (ay - cy) + z * (az - cz) < 0) l = -l; x *= l; y *= l; z *= l;
      const s = x * (V[r] - ax) + y * (V[r + 1] - ay) + z * (V[r + 2] - az); if (s > se) { se = s; ea = eA[i]; eb = eB[j]; ex = x; ey = y; ez = z; if (s > margin) { M.kind = 3; M.index = 0; return 0; } }
    }
  }
  if (ea >= 0 && se > face + tol) { // closest points of the two edges
    const p = va + 3 * Ea[4 * ea], q = va + 3 * Ea[4 * ea + 1], r = vb + 3 * Eb[4 * eb], t = vb + 3 * Eb[4 * eb + 1], d1x = V[q] - V[p], d1y = V[q + 1] - V[p + 1], d1z = V[q + 2] - V[p + 2], d2x = V[t] - V[r], d2y = V[t + 1] - V[r + 1], d2z = V[t + 2] - V[r + 2], rx = V[p] - V[r], ry = V[p + 1] - V[r + 1], rz = V[p + 2] - V[r + 2];
    const a = d1x * d1x + d1y * d1y + d1z * d1z, e = d2x * d2x + d2y * d2y + d2z * d2z, f = d2x * rx + d2y * ry + d2z * rz, c = d1x * rx + d1y * ry + d1z * rz, b = d1x * d2x + d1y * d2y + d1z * d2z, dn = a * e - b * b; let s = Math.min(1, Math.max(0, (b * f - c * e) / dn)), w = Math.min(1, Math.max(0, (b * s + f) / e)); s = Math.min(1, Math.max(0, (b * w - c) / a));
    M.A[0] = V[p] + s * d1x; M.A[1] = V[p + 1] + s * d1y; M.A[2] = V[p + 2] + s * d1z; M.B[0] = V[r] + w * d2x; M.B[1] = V[r + 1] + w * d2y; M.B[2] = V[r + 2] + w * d2z; M.n = 1; M.nx = ex; M.ny = ey; M.nz = ez; M.kind = 3; M.index = 0; return 1;
  }
  const bias = slop * 0.3, onA = hk === 2 ? sa > sb + bias : sa >= sb - bias; M.kind = onA ? 1 : 2; M.index = onA ? fa : fb;
  const hr = onA ? ha : hb, vr = onA ? va : vb, nr = (onA ? na : nb) + 3 * M.index, hc = onA ? hb : ha, vc = onA ? vb : va, nc = onA ? nb : na, nx = N[nr], ny = N[nr + 1], nz = N[nr + 2]; let inc = 0, md = 1e300;
  for (let f = 0; f < hc.nf; f++) { const o = nc + 3 * f, d = nx * N[o] + ny * N[o + 1] + nz * N[o + 2]; if (d < md) { md = d; inc = f; } }
  let P = P0, Q = P1, m = 0; for (let i = hc.faceStart[inc]; i < hc.faceStart[inc + 1]; i++) { const w = vc + 3 * hc.faceVerts[i]; P[m++] = V[w]; P[m++] = V[w + 1]; P[m++] = V[w + 2]; } m /= 3;
  const s0 = hr.faceStart[M.index], s1 = hr.faceStart[M.index + 1];
  for (let i = s0; i < s1 && m; i++) { const a = vr + 3 * hr.faceVerts[i], b = vr + 3 * hr.faceVerts[i + 1 < s1 ? i + 1 : s0], x = V[b] - V[a], y = V[b + 1] - V[a + 1], z = V[b + 2] - V[a + 2]; let px = y * nz - z * ny, py = z * nx - x * nz, pz = x * ny - y * nx; const il = 1 / Math.sqrt(px * px + py * py + pz * pz + 1e-300); px *= il; py *= il; pz *= il; const d = px * V[a] + py * V[a + 1] + pz * V[a + 2]; let k = 0, u = m - 1, su = px * P[3 * u] + py * P[3 * u + 1] + pz * P[3 * u + 2] - d;
    for (let v = 0; v < m; v++) { const sv = px * P[3 * v] + py * P[3 * v + 1] + pz * P[3 * v + 2] - d; if ((su > 0) !== (sv > 0) && k < MAXP - 1) { const t = su / (su - sv); Q[3 * k] = P[3 * u] + t * (P[3 * v] - P[3 * u]); Q[3 * k + 1] = P[3 * u + 1] + t * (P[3 * v + 1] - P[3 * u + 1]); Q[3 * k + 2] = P[3 * u + 2] + t * (P[3 * v + 2] - P[3 * u + 2]); k++; } if (sv <= 0 && k < MAXP) { Q[3 * k] = P[3 * v]; Q[3 * k + 1] = P[3 * v + 1]; Q[3 * k + 2] = P[3 * v + 2]; k++; } u = v; su = sv; }
    const T = P; P = Q; Q = T; m = k; }
  const w = vr + 3 * hr.faceVerts[s0], d = nx * V[w] + ny * V[w + 1] + nz * V[w + 2]; let k = 0; for (let i = 0; i < m; i++) { const s = nx * P[3 * i] + ny * P[3 * i + 1] + nz * P[3 * i + 2] - d; if (s <= margin) { P[3 * k] = P[3 * i]; P[3 * k + 1] = P[3 * i + 1]; P[3 * k + 2] = P[3 * i + 2]; SEP[k++] = s; } }
  // the most anti-parallel face need not contain the deepest vertex (slivers, wedges): then add that vertex, or the pair would sink unnoticed
  let mn = 1e300; for (let i = 0; i < k; i++) if (SEP[i] < mn) mn = SEP[i]; if (mn > (onA ? sa : sb) + 0.25 * slop) { let bs = 1e300, bi = 0; for (let i = vc, e = vc + 3 * hc.nv; i < e; i += 3) { const s = nx * V[i] + ny * V[i + 1] + nz * V[i + 2] - d; if (s < bs) { bs = s; bi = i; } } if (!k && bs > margin) return 0; if (k < MAXP) { P[3 * k] = V[bi]; P[3 * k + 1] = V[bi + 1]; P[3 * k + 2] = V[bi + 2]; SEP[k++] = bs; } }
  if (onA) return emit(P, k, nx, ny, nz, true); return emit(P, k, -nx, -ny, -nz, false);
}

/** Sphere (centre c, radius r) against a hull; normal from hull to sphere. */
export function hullSphere(h, v0, n0, V, N, cx, cy, cz, r, margin) {
  let bs = -1e300, bf = 0, bd = 1e300, qx = 0, qy = 0, qz = 0; M.n = 0;
  for (let f = 0; f < h.nf; f++) { const o = n0 + 3 * f, x = N[o], y = N[o + 1], z = N[o + 2], s0 = h.faceStart[f], s1 = h.faceStart[f + 1], w = v0 + 3 * h.faceVerts[s0], s = x * (cx - V[w]) + y * (cy - V[w + 1]) + z * (cz - V[w + 2]); if (s > bs) { bs = s; bf = f; if (s > r + margin) return 0; }
    if (s <= 0) continue; const px = cx - s * x, py = cy - s * y, pz = cz - s * z; let ins = true, ex = 0, ey = 0, ez = 0, ed = 1e300; // closest point on this face polygon
    for (let i = s0; i < s1; i++) { const a = v0 + 3 * h.faceVerts[i], b = v0 + 3 * h.faceVerts[i + 1 < s1 ? i + 1 : s0], ux = V[b] - V[a], uy = V[b + 1] - V[a + 1], uz = V[b + 2] - V[a + 2], kx = px - V[a], ky = py - V[a + 1], kz = pz - V[a + 2]; if ((uy * z - uz * y) * kx + (uz * x - ux * z) * ky + (ux * y - uy * x) * kz <= 0) continue; ins = false; const t = Math.min(1, Math.max(0, (ux * kx + uy * ky + uz * kz) / (ux * ux + uy * uy + uz * uz))), gx = V[a] + t * ux, gy = V[a + 1] + t * uy, gz = V[a + 2] + t * uz, d = (px - gx) ** 2 + (py - gy) ** 2 + (pz - gz) ** 2; if (d < ed) { ed = d; ex = gx; ey = gy; ez = gz; } }
    if (ins) { ex = px; ey = py; ez = pz; } const d = (cx - ex) ** 2 + (cy - ey) ** 2 + (cz - ez) ** 2; if (d < bd) { bd = d; qx = ex; qy = ey; qz = ez; } }
  let nx, ny, nz; if (bs > 0) { const d = Math.sqrt(bd); if (d > r + margin) return 0; nx = (cx - qx) / d; ny = (cy - qy) / d; nz = (cz - qz) / d; } else { const o = n0 + 3 * bf; nx = N[o]; ny = N[o + 1]; nz = N[o + 2]; qx = cx - bs * nx; qy = cy - bs * ny; qz = cz - bs * nz; }
  M.n = 1; M.nx = nx; M.ny = ny; M.nz = nz; M.A[0] = qx; M.A[1] = qy; M.A[2] = qz; M.B[0] = cx - r * nx; M.B[1] = cy - r * ny; M.B[2] = cz - r * nz; M.kind = 0; return 1;
}
export function sphereSphere(ax, ay, az, ra, bx, by, bz, rb, margin) {
  let x = bx - ax, y = by - ay, z = bz - az; const d = Math.sqrt(x * x + y * y + z * z); M.n = 0; if (d > ra + rb + margin) return 0; if (d > 1e-12) { x /= d; y /= d; z /= d; } else { x = 0; y = 1; z = 0; }
  M.n = 1; M.nx = x; M.ny = y; M.nz = z; M.A[0] = ax + ra * x; M.A[1] = ay + ra * y; M.A[2] = az + ra * z; M.B[0] = bx - rb * x; M.B[1] = by - rb * y; M.B[2] = bz - rb * z; M.kind = 0; return 1;
}
/** Ground = { normal, offset } half-space (solid where n·x < offset) or { height: (x,z) => y }. Normal from ground to body. */
export function groundHull(g, h, v0, V, margin, slop) {
  let k = 0; M.n = 0; M.kind = 0; const e = v0 + 3 * h.nv;
  if (g.height) { let nx = 0, ny = 1, nz = 0, ds = 1e300, dx = 0, dz = 0; for (let i = v0; i < e; i += 3) { const s = V[i + 1] - g.height(V[i], V[i + 2]); if (s < margin * 2) { if (s < ds) { ds = s; dx = V[i]; dz = V[i + 2]; } if (k < MAXP) { P0[3 * k] = V[i]; P0[3 * k + 1] = V[i + 1]; P0[3 * k + 2] = V[i + 2]; SEP[k++] = s; } } } if (!k) return 0;
    const q = g.eps || 0.02, a = (g.height(dx + q, dz) - g.height(dx - q, dz)) / (2 * q), b = (g.height(dx, dz + q) - g.height(dx, dz - q)) / (2 * q), l = 1 / Math.sqrt(1 + a * a + b * b); nx = -a * l; ny = l; nz = -b * l; let m = 0; for (let i = 0; i < k; i++) { const s = SEP[i] * ny; if (s <= margin) { P0[3 * m] = P0[3 * i]; P0[3 * m + 1] = P0[3 * i + 1]; P0[3 * m + 2] = P0[3 * i + 2]; SEP[m++] = s; } } return m ? emit(P0, m, nx, ny, nz, true) : 0; }
  const [nx, ny, nz] = g.normal, d = g.offset; for (let i = v0; i < e; i += 3) { const s = nx * V[i] + ny * V[i + 1] + nz * V[i + 2] - d; if (s <= margin && k < MAXP) { P0[3 * k] = V[i]; P0[3 * k + 1] = V[i + 1]; P0[3 * k + 2] = V[i + 2]; SEP[k++] = s; } } return k ? emit(P0, k, nx, ny, nz, true) : 0;
}
export function groundSphere(g, x, y, z, r, margin) {
  let nx, ny, nz, s; if (g.height) { const q = g.eps || 0.02, a = (g.height(x + q, z) - g.height(x - q, z)) / (2 * q), b = (g.height(x, z + q) - g.height(x, z - q)) / (2 * q), l = 1 / Math.sqrt(1 + a * a + b * b); nx = -a * l; ny = l; nz = -b * l; s = (y - g.height(x, z)) * ny - r; } else { [nx, ny, nz] = g.normal; s = nx * x + ny * y + nz * z - g.offset - r; }
  M.n = 0; if (s > margin) return 0; M.n = 1; M.nx = nx; M.ny = ny; M.nz = nz; M.kind = 0; M.B[0] = x - r * nx; M.B[1] = y - r * ny; M.B[2] = z - r * nz; M.A[0] = M.B[0] - s * nx; M.A[1] = M.B[1] - s * ny; M.A[2] = M.B[2] - s * nz; return 1;
}
