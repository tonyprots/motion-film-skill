/**
 * passage.js: a light ball that falls through a pair of linked portals. Depends on nothing but the Similarity class of portals.js.
 * Entering A it leaves B enlarged by k, with k times the speed; air drag pulls it back to a terminal speed that grows with sqrt(size).
 * While the ball sits across a portal both halves exist, so `spheres()` returns up to three clipped spheres.
 */
export class FallingBall {
  /** A = entrance portal, B = exit portal (makePortal objects, A.front.X maps A to B). */
  constructor({ A, B, position, velocity = [0, 0, 0], radius, gravity = 9.81, terminal = 6.5, restitution = 0.3 }) { Object.assign(this, { A, B, X: A.front.X, Xi: A.front.X.inverse(), p: [...position], v: [...velocity], r: radius, r0: radius, g: gravity, vt: terminal, e: restitution, passes: 0, plugged: false }); }
  /** Height at which the ball touches the inner edges of a square aperture; 0 when it fits through. */
  get seat() { const h = Math.min(...this.A.half); return this.r > h ? Math.sqrt(this.r ** 2 - h * h) : 0; }
  step(h) {
    const vt = this.vt * Math.sqrt(this.r / this.r0), s = Math.hypot(...this.v), a = this.v.map((x) => -this.g * s * x / (vt * vt)); a[1] -= this.g;
    for (let i = 0; i < 3; i++) { this.v[i] += a[i] * h; this.p[i] += this.v[i] * h; }
    const y = this.p[1] - this.A.center[1], seat = this.seat;
    if (seat) { // too big: lands on the frame, centres itself in the aperture and settles
      for (const i of [0, 2]) { const x = this.p[i] - this.A.center[i]; this.v[i] -= (60 * x + 9 * this.v[i]) * h * (y < seat * 1.3 ? 1 : 0); }
      if (y < seat) { this.p[1] = this.A.center[1] + seat; if (this.v[1] < 0) this.v[1] *= -this.e; if (Math.abs(this.v[1]) < 0.12) this.v[1] = 0; this.plugged = true; }
    } else if (y < 0) { this.p = this.X.point(this.p); this.v = this.X.vector(this.v); this.r *= this.X.k; this.passes++; }
  }
  /** [{ sphere: [x,y,z,r], clip: [nx,ny,nz,d], velocity }]: keep the part with dot(n, x) >= d. `lead` seconds of extrapolation smooths slow motion. */
  spheres(lead = 0) {
    const half = (P) => [...P.n, P.n[0] * P.center[0] + P.n[1] * P.center[1] + P.n[2] * P.center[2]], p = this.p.map((x, i) => x + this.v[i] * lead), r = this.r, a = half(this.A), b = half(this.B), d = (c) => p[0] * c[0] + p[1] * c[1] + p[2] * c[2] - c[3];
    const out = [{ sphere: [...p, r], clip: d(a) < r * 1.05 ? a : d(b) < r * 1.05 ? b : [0, 0, 0, -1], velocity: this.v }];
    if (d(a) < r * 1.05 && Math.abs(p[0] - this.A.center[0]) < this.A.half[0] + r) out.push({ sphere: [...this.X.point(p), r * this.X.k], clip: b, velocity: this.X.vector(this.v) });
    if (d(b) < r * 1.05 && Math.abs(p[0] - this.B.center[0]) < this.B.half[0] + r) out.push({ sphere: [...this.Xi.point(p), r / this.X.k], clip: a, velocity: this.Xi.vector(this.v) });
    return out;
  }
}
