/**
 * rope-rod.js — the centreline of a thick rope as a position-based rod (CPU, a few hundred nodes): inextensible, bending-resistant,
 * self-colliding with friction. Starts as a loose overhand knot whose two ends are drawn apart until the tension limit is reached.
 * No scene or GPU knowledge. Output per node: position and a twist-free (parallel transported) normal.
 */
const sub = (P, a, b, o) => { o[0] = P[a] - P[b]; o[1] = P[a + 1] - P[b + 1]; o[2] = P[a + 2] - P[b + 2]; return Math.hypot(o[0], o[1], o[2]); };

/** Open trefoil (Shastri's polynomial knot) with its arms bent outwards into straight tails, as a dense polyline. */
export function overhand({ size = 1, tail = 3 } = {}) {
  const T = 2.06, pts = [], at = (t) => [0.62 * (t ** 3 - 3 * t) * size, 0.42 * (t ** 4 - 4 * t * t + 2) * size, -0.14 * (t ** 5 - 10 * t) * size];
  for (let i = 0; i <= 400; i++) pts.push(at(-T + (2 * T * i) / 400));
  const arm = (p, q, s) => { let d = [p[0] - q[0], p[1] - q[1], p[2] - q[2]], c = p.slice(); const out = []; for (let i = 0; i < tail * 100; i++) { const l = Math.hypot(...d); d = [d[0] / l + 0.03 * s, d[1] / l - 0.02 * Math.sign(c[1]) * Math.min(1, Math.abs(c[1])), (d[2] / l) * 0.97]; const m = Math.hypot(...d); c = c.map((x, k) => x + (d[k] / m) * 0.01); out.push(c); } return out; };
  return [...arm(pts[0], pts[1], -1).reverse(), ...pts, ...arm(pts[400], pts[399], 1)];
}

export class RopeRod {
  /** @param {object} o { nodes, radius: contact radius, path: polyline [[x,y,z],...], bend: 0..1 bending stiffness, friction: 0..1, iterations } */
  constructor({ nodes = 220, radius = 0.24, path = overhand(), bend = 0.25, friction = 0.35, iterations = 40 }) {
    let L = 0; const acc = [0]; for (let i = 1; i < path.length; i++) acc.push((L += Math.hypot(...path[i].map((x, k) => x - path[i - 1][k]))));
    Object.assign(this, { n: nodes, radius, bend, friction, iterations, seg: L / (nodes - 1), length: L, tension: 0, speed: 0 });
    this.P = new Float64Array(nodes * 3); this.V = new Float64Array(nodes * 3); this.Q = new Float64Array(nodes * 3); this.frame = new Float32Array(nodes * 8); this.old = new Float64Array(nodes * 3);
    for (let i = 0, j = 0; i < nodes; i++) { const s = Math.min(i * this.seg, L - 1e-9); while (acc[j + 1] < s) j++; const f = (s - acc[j]) / (acc[j + 1] - acc[j]); for (let k = 0; k < 3; k++) this.P[i * 3 + k] = path[j][k] + (path[j + 1][k] - path[j][k]) * f; }
    this.old.set(this.P); this.gap = Math.ceil((2.6 * radius) / this.seg);
  }
  /** One step. pull: speed at which each end is drawn outwards; eases to zero as the rope becomes taut. */
  step(dt, { pull = 0, drag = 3, gravity = 0 } = {}) {
    const { n, P, V, Q, seg, radius } = this, k = Math.exp(-drag * dt), d = [0, 0, 0], e = n - 1; this.old.set(P);
    this.speed += (pull * Math.max(0, 1 - this.tension / 0.02) - this.speed) * Math.min(1, dt * 4);
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) { const a = i * 3 + c; V[a] *= k; if (c === 1) V[a] -= gravity * dt; Q[a] = P[a] + V[a] * dt; }
    const grip = (m, s) => { for (const i of m) { Q[i * 3] = P[i * 3] + s * this.speed * dt; const h = Math.exp(-1.2 * dt); Q[i * 3 + 1] = P[i * 3 + 1] * h; Q[i * 3 + 2] = P[i * 3 + 2] * h; } };
    const W = (i) => (i < 2 || i > e - 2 ? 0 : 1); grip([0, 1], -1); grip([e, e - 1], 1);
    const pairs = []; const reach = 2 * radius * 1.35; for (let i = 0; i < n; i++) for (let j = i + this.gap; j < n; j++) { const l = sub(Q, i * 3, j * 3, d); if (l < reach) pairs.push(i, j); else j += Math.max(0, Math.floor((l - reach) / seg) - 1); }
    for (let it = 0; it < this.iterations; it++) {
      for (let i = 1; i < e; i++) { const a = i * 3; if (!W(i)) continue; for (let c = 0; c < 3; c++) { const m = (Q[a - 3 + c] + Q[a + 3 + c]) * 0.5 - Q[a + c]; Q[a + c] += m * this.bend * 0.5; if (W(i - 1)) Q[a - 3 + c] -= m * this.bend * 0.25; if (W(i + 1)) Q[a + 3 + c] -= m * this.bend * 0.25; } }
      for (let p = 0; p < pairs.length; p += 2) { const i = pairs[p] * 3, j = pairs[p + 1] * 3, l = sub(Q, i, j, d), o = 2 * radius - l; if (o > 0) for (let c = 0; c < 3; c++) { const x = (d[c] / l) * o * 0.35; if (W(pairs[p])) Q[i + c] += x; if (W(pairs[p + 1])) Q[j + c] -= x; } }
      const link = (i) => { const a = i * 3, b = a + 3, wa = W(i), wb = W(i + 1); if (wa + wb === 0) return; const l = sub(Q, b, a, d), g = (l - seg) / l / (wa + wb); for (let c = 0; c < 3; c++) { Q[a + c] += d[c] * g * wa; Q[b + c] -= d[c] * g * wb; } };
      if (it & 1) for (let i = 0; i < e; i++) link(i); else for (let i = e - 1; i >= 0; i--) link(i);
    }
    // Coulomb-like friction: contacting nodes lose part of their relative sliding
    for (let p = 0; p < pairs.length; p += 2) { const i = pairs[p] * 3, j = pairs[p + 1] * 3, l = sub(Q, i, j, d); if (l > 2.04 * radius) continue; const r = [0, 1, 2].map((c) => Q[i + c] - P[i + c] - Q[j + c] + P[j + c]), nr = (r[0] * d[0] + r[1] * d[1] + r[2] * d[2]) / (l * l); for (let c = 0; c < 3; c++) { const x = (r[c] - nr * d[c]) * this.friction * 0.08; if (W(pairs[p])) Q[i + c] -= x; if (W(pairs[p + 1])) Q[j + c] += x; } }
    let len = 0; for (let i = 0; i < e; i++) len += sub(Q, i * 3 + 3, i * 3, d); this.tension += (Math.max(0, len / this.length - 1) - this.tension) * 0.2;
    for (let a = 0; a < n * 3; a++) { V[a] = (Q[a] - P[a]) / dt; P[a] = Q[a]; }
  }
  /** Interpolated nodes for rendering: [x, y, z, 0, nx, ny, nz, 0] per node. */
  pack(alpha = 1) {
    const { n, P, old, frame: F } = this, d = [0, 0, 0], X = (i, c) => old[i * 3 + c] + (P[i * 3 + c] - old[i * 3 + c]) * alpha; let N = [0, 1, 0]; // transported from the left end
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1), t = [0, 1, 2].map((c) => X(b, c) - X(a, c)), l = Math.hypot(...t), dn = (t[0] * N[0] + t[1] * N[1] + t[2] * N[2]) / (l * l); N = N.map((x, c) => x - t[c] * dn); const m = Math.hypot(...N); N = N.map((x) => x / m);
      F.set([X(i, 0), X(i, 1), X(i, 2), 0, ...N, 0], i * 8);
    }
    return F;
  }
  /** Up to four nodes per node (-1 = none): the closest points of other parts of the rope within `range` contact radii. */
  contacts(range = 3.4) {
    const { n, P } = this, C = (this.near ||= new Float32Array(n * 4)), d = [0, 0, 0], reach = range * this.radius, gap = Math.ceil((5 * this.radius) / this.seg); C.fill(-1);
    for (let i = 0; i < n; i++) { const hits = []; let a = 1e9, b = 1e9; for (let j = 0; j <= n; j++) { const l = j === n || Math.abs(i - j) < gap ? 1e9 : sub(P, i * 3, j * 3, d); if (b < reach && b <= a && b < l) hits.push([b, j - 1]); a = b; b = l; } hits.sort((x, y) => x[0] - y[0]).slice(0, 4).forEach((h, k) => { C[i * 4 + k] = h[1]; }); }
    return C;
  }
}
