/**
 * lib/rigid/world.js — deterministic rigid body world for convex fragments (CPU, typed arrays, float64).
 *
 * pieces  convex shapes (hull, sphere) or grounds (plane, heightfield). Piece indices never change: use them for rendering.
 * bodies  rigid clusters of one or more pieces. Bonded pieces ARE one rigid body, so an unbroken wall cannot wobble; when bonds fail the cluster is split.
 *
 * Solver: "TGS Soft" (Catto, "Solver2D", 2024): one collision pass per step, then `substeps` × { integrate, warm start, solve with soft bias, move, relax without bias }, restitution last.
 */
import { BVH } from './bvh.js';
import { Hull, qrot } from './convex.js';
import { M, hullHull, hullSphere, sphereSphere, groundHull, groundSphere } from './collide.js';
import { StressSolver } from './stress.js';

const HULL = 0, SPHERE = 1, GROUND = 2;
export const STATIC = 0, KINEMATIC = 1, DYNAMIC = 2;
const TYPE = { static: STATIC, kinematic: KINEMATIC, dynamic: DYNAMIC };
const PS = 23, CH = 24, CS = CH + 8 * PS; // doubles per point, contact header, contact stride
// header: 0 n(3) 3 t1(3) 6 t2(3) 9 friction 10 restitution 11 rolling 12 local normal(3) 15 rel pos(3) 18 rel quat(4) 22 soft 23 impulse cap per point
// point:  0 rA(3) 3 rB(3) 6 sep 7 mn 8 mt1 9 mt2 10 jn 11 jt1 12 jt2 13 vn0 14 jmax 15 lA(3) 18 lB(3) 21 cur sep
const grow = (a, n) => { const b = new a.constructor(n); b.set(a); return b; };
const qmul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const conj = (q) => [-q[0], -q[1], -q[2], q[3]], rotM = (q) => { const [x, y, z, w] = q; return [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]; };
/** R S Rᵀ for symmetric S = [xx yy zz xy xz yz]; writes into o at k. */
function rotSym(R, S, s, o, k) {
  const a = S[s], b = S[s + 1], c = S[s + 2], d = S[s + 3], e = S[s + 4], f = S[s + 5], [r0, r1, r2, r3, r4, r5, r6, r7, r8] = R;
  const x0 = r0 * a + r1 * d + r2 * e, x1 = r0 * d + r1 * b + r2 * f, x2 = r0 * e + r1 * f + r2 * c, y0 = r3 * a + r4 * d + r5 * e, y1 = r3 * d + r4 * b + r5 * f, y2 = r3 * e + r4 * f + r5 * c, z0 = r6 * a + r7 * d + r8 * e, z1 = r6 * d + r7 * b + r8 * f, z2 = r6 * e + r7 * f + r8 * c;
  o[k] = x0 * r0 + x1 * r1 + x2 * r2; o[k + 1] = y0 * r3 + y1 * r4 + y2 * r5; o[k + 2] = z0 * r6 + z1 * r7 + z2 * r8; o[k + 3] = x0 * r3 + x1 * r4 + x2 * r5; o[k + 4] = x0 * r6 + x1 * r7 + x2 * r8; o[k + 5] = y0 * r6 + y1 * r7 + y2 * r8;
}
function invSym(S) { const [a, b, c, d, e, f] = S, A = b * c - f * f, B = e * f - d * c, C = d * f - b * e, D = a * A + d * B + e * C; return [A / D, (a * c - e * e) / D, (a * b - d * d) / D, B / D, C / D, (d * e - a * f) / D]; }

export class World {
  constructor(o = {}) {
    this.gravity = o.gravity || [0, -9.81, 0]; this.dt = o.dt ?? 1 / 120; this.substeps = o.substeps ?? 4;
    this.contactHertz = o.contactHertz ?? 120; this.contactDamping = o.contactDamping ?? 5; this.pushSpeed = o.pushSpeed ?? 1; this.settleDamping = o.settleDamping ?? 20; this.settleSpeed = o.settleSpeed ?? 0.25; this.jointIterations = o.jointIterations ?? 4; this.warmGain = o.warmGain ?? 1.9;
    this.slop = o.slop ?? 0; /* 0 = auto */ this.friction = o.friction ?? 0.6; this.restitution = o.restitution ?? 0; this.restitutionSpeed = o.restitutionSpeed ?? 0.8;
    this.linearDamping = o.linearDamping ?? 0.01; this.angularDamping = o.angularDamping ?? 0.05; this.maxSpin = o.maxSpin ?? 60; this.maxSpeed = o.maxSpeed ?? 300;
    this.sleep = o.sleep ?? true; this.sleepSpeed = o.sleepSpeed ?? 0.015; this.sleepTime = o.sleepTime ?? 0.5; this.hitSpeed = o.hitSpeed ?? 1;
    this.fracture = o.fracture ?? true;   // impact and stress breaking on/off
    this.time = 0; this.stepCount = 0; this.acc = 0; this.np = 0; this.nb = 0; this.nbond = 0; this.shapes = []; this.grounds = []; this.events = []; this.maxEvents = o.maxEvents ?? 4096; this.stats = {};
    const P = 256, B = 256, C = 1024;
    // pieces
    this.kind = new Uint8Array(P); this.body = new Int32Array(P); this.pMass = new Float64Array(P); this.pRad = new Float64Array(P); this.pFric = new Float64Array(P); this.pRest = new Float64Array(P); this.pRoll = new Float64Array(P); this.pGroup = new Int32Array(P); this.pMask = new Int32Array(P);
    this.pp = new Float64Array(3 * P); this.pq = new Float64Array(4 * P); this.pp0 = new Float64Array(3 * P); this.pq0 = new Float64Array(4 * P); this.lp = new Float64Array(3 * P); this.lq = new Float64Array(4 * P);
    this.box = new Float64Array(6 * P); this.fat = new Float64Array(6 * P); this.vo = new Int32Array(P); this.no = new Int32Array(P); this.moved = new Uint8Array(P); this.freeAt = new Float64Array(P); this.bondHead = []; this.anchored = new Uint8Array(P); this.cracked = new Uint8Array(P); this.cluster = new Int32Array(P);
    this.wv = new Float64Array(4096); this.wn = new Float64Array(4096); this.nv = 0; this.nn = 0;
    // bodies
    this.bType = new Uint8Array(B); this.awake = new Uint8Array(B); this.bp = new Float64Array(3 * B); this.bq = new Float64Array(4 * B); this.bv = new Float64Array(3 * B); this.bw = new Float64Array(3 * B); this.bim = new Float64Array(B); this.bI = new Float64Array(6 * B); this.bIi = new Float64Array(6 * B); this.wIi = new Float64Array(6 * B); this.em = new Float64Array(B); this.dp = new Float64Array(3 * B); this.da = new Float64Array(3 * B); this.bRad = new Float64Array(B); this.sleepT = new Float64Array(B); this.ref = new Float64Array(7 * B); this.island = new Int32Array(B); this.uf = new Int32Array(B); this.bGrav = new Float64Array(B); this.members = [];
    // contacts
    this.cA = new Int32Array(C); this.cB = new Int32Array(C); this.cN = new Uint8Array(C); this.cKind = new Uint8Array(C); this.cIdx = new Int32Array(C); this.cStamp = new Int32Array(C); this.cd = new Float64Array(CS * C); this.nc = 0; this.pairs = new Map(); this.noCollide = new Set();
    this.joints = []; this.islands = new Map(); this.nextIsland = 1; this.tree = new BVH(); this.dirty = true; this.churn = 0; this.q = new Int32Array(8192); this.act = new Int32Array(C); this.bonds = null; this.stress = new StressSolver(this, o.stress || {}); this.impact = { minSpeed: 1, efficiency: 0.5, maxRadius: Infinity, ...(o.impact || {}) };
    this.kin = new Map();
  }

  /* ---------------------------------------------------------------- creation */
  _piece(shape, kind) {
    const i = this.np++; if (i >= this.kind.length) { const n = i * 2; for (const k of ['kind', 'body', 'pMass', 'pRad', 'pFric', 'pRest', 'pRoll', 'pGroup', 'pMask', 'vo', 'no', 'moved', 'freeAt', 'anchored', 'cracked', 'cluster']) this[k] = grow(this[k], n); for (const k of ['pp', 'pp0', 'lp']) this[k] = grow(this[k], 3 * n); for (const k of ['pq', 'pq0', 'lq']) this[k] = grow(this[k], 4 * n); for (const k of ['box', 'fat']) this[k] = grow(this[k], 6 * n); }
    this.shapes.push(shape); this.kind[i] = kind; this.bondHead.push(null); this.freeAt[i] = -1; this.moved[i] = 1; this.dirty = true;
    if (kind === HULL) { const a = 3 * shape.nv, b = 3 * shape.nf; if (this.nv + a > this.wv.length) this.wv = grow(this.wv, 2 * (this.nv + a)); if (this.nn + b > this.wn.length) this.wn = grow(this.wn, 2 * (this.nn + b)); this.vo[i] = this.nv; this.no[i] = this.nn; this.nv += a; this.nn += b; }
    return i;
  }
  _mat(i, o) { this.pFric[i] = o.friction ?? this.friction; this.pRest[i] = o.restitution ?? this.restitution; this.pRoll[i] = o.rolling ?? 0.02; this.pGroup[i] = o.group ?? 1; this.pMask[i] = o.mask ?? -1; }
  _place(i, p, q) { this.pp.set(p, 3 * i); this.pq.set(q, 4 * i); this.pp0.set(p, 3 * i); this.pq0.set(q, 4 * i); }
  /** Build a body from pieces that already have world transforms. */
  _body(list, type, v = [0, 0, 0], w = [0, 0, 0], reuse = -1) {
    const b = reuse >= 0 ? reuse : this.nb++; if (b >= this.bType.length) { const n = b * 2; for (const k of ['bType', 'awake', 'bim', 'em', 'bRad', 'sleepT', 'island', 'uf', 'bGrav']) this[k] = grow(this[k], n); for (const k of ['bp', 'bv', 'bw', 'dp', 'da']) this[k] = grow(this[k], 3 * n); this.bq = grow(this.bq, 4 * n); this.ref = grow(this.ref, 7 * n); for (const k of ['bI', 'bIi', 'wIi']) this[k] = grow(this[k], 6 * n); }
    if (reuse < 0) this.bGrav[b] = 1; this.members[b] = list; this.bType[b] = type; this.awake[b] = type === STATIC ? 0 : 1; this.sleepT[b] = 0; this.island[b] = 0;
    let m = 0; const c = [0, 0, 0]; for (const i of list) { const k = this.pMass[i]; m += k; for (let a = 0; a < 3; a++) c[a] += k * this.pp[3 * i + a]; } for (let a = 0; a < 3; a++) c[a] /= m || 1; const f = list[0], q = Array.from(this.pq.subarray(4 * f, 4 * f + 4)), qi = conj(q);
    if (!(m > 0)) for (let a = 0; a < 3; a++) c[a] = this.pp[3 * f + a]; const I = [0, 0, 0, 0, 0, 0], t = [0, 0, 0, 0, 0, 0]; let R = 0;
    for (const i of list) { const d = qrot(qi, [this.pp[3 * i] - c[0], this.pp[3 * i + 1] - c[1], this.pp[3 * i + 2] - c[2]]), lq = qmul(qi, this.pq.subarray(4 * i, 4 * i + 4)); this.lp.set(d, 3 * i); this.lq.set(lq, 4 * i); this.body[i] = b; const k = this.pMass[i], S = this.shapes[i]; R = Math.max(R, Math.hypot(...d) + this.pRad[i]);
      if (k > 0) { rotSym(rotM(lq), S.inertia, 0, t, 0); const den = k / S.volume, dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2]; for (let a = 0; a < 3; a++) I[a] += den * t[a] + k * (dd - d[a] * d[a]); I[3] += den * t[3] - k * d[0] * d[1]; I[4] += den * t[4] - k * d[0] * d[2]; I[5] += den * t[5] - k * d[1] * d[2]; } }
    this.bp.set(c, 3 * b); this.bq.set(q, 4 * b); this.bRad[b] = R; this.bI.set(I, 6 * b); const dyn = type === DYNAMIC; this.bim[b] = dyn ? 1 / m : 0; this.bIi.set(dyn ? invSym(I) : [0, 0, 0, 0, 0, 0], 6 * b); this.bv.set(v, 3 * b); this.bw.set(w, 3 * b); this._inertia(b); return b;
  }
  _inertia(b) { const q = this.bq, o = 4 * b; rotSym(rotM([q[o], q[o + 1], q[o + 2], q[o + 3]]), this.bIi, 6 * b, this.wIi, 6 * b); }
  /** Any convex Hull. opts: position, rotation, velocity, spin, type 'dynamic'|'static'|'kinematic', density, friction, restitution, rolling, group, mask. Returns the piece index. */
  addHull(hull, o = {}) { const i = this._piece(hull, HULL); this._mat(i, o); this.pRad[i] = hull.radius; this.pMass[i] = hull.volume * (o.density ?? 2400); this._place(i, o.position || [0, 0, 0], o.rotation || [0, 0, 0, 1]); this._body([i], TYPE[o.type || 'dynamic'], o.velocity, o.spin); this._update(this.body[i]); this._fatten(i); return i; }
  /** A convex solid from convex.js; position is that of the solid's own origin. */
  addSolid(solid, o = {}) { const h = Hull.fromSolid(solid), q = o.rotation || [0, 0, 0, 1], c = qrot(q, h.com), p = o.position || [0, 0, 0]; return this.addHull(h, { ...o, position: [p[0] + c[0], p[1] + c[1], p[2] + c[2]] }); }
  addSphere(radius, o = {}) { const V = 4 / 3 * Math.PI * radius ** 3, I = 0.4 * V * radius * radius, i = this._piece({ radius, volume: V, inertia: [I, I, I, 0, 0, 0] }, SPHERE); this._mat(i, o); this.pRad[i] = radius; this.pMass[i] = o.mass ?? V * (o.density ?? 2400); this._place(i, o.position || [0, 0, 0], o.rotation || [0, 0, 0, 1]); this._body([i], TYPE[o.type || 'dynamic'], o.velocity, o.spin); this._update(this.body[i]); this._fatten(i); return i; }
  /** Convex rubble chip that collides as a sphere of `radius` (cheap) but has the mass and inertia of `hull`. */
  addChip(hull, o = {}) { const r = o.radius ?? hull.inradius * 1.15, i = this._piece({ radius: r, volume: hull.volume, inertia: hull.inertia }, SPHERE); this._mat(i, { rolling: 0.35, ...o }); this.pRad[i] = r; this.pMass[i] = hull.volume * (o.density ?? 2400); this._place(i, o.position || [0, 0, 0], o.rotation || [0, 0, 0, 1]); this._body([i], DYNAMIC, o.velocity, o.spin); this._update(this.body[i]); this._fatten(i); return i; }
  /** Infinite static ground: { normal, offset } plane or { height: (x,z) => y, eps }. */
  addGround(o = {}) { const g = { normal: o.normal || [0, 1, 0], offset: o.offset ?? 0, height: o.height, eps: o.eps }, i = this._piece(g, GROUND); this._mat(i, o); this.pMass[i] = 0; this._place(i, [0, 0, 0], [0, 0, 0, 1]); this._body([i], STATIC); this.grounds.push(i); return i; }
  /**
   * Add a Fracture as one bonded cluster (or as loose pieces with bonds: false).
   * opts: position, rotation, velocity, spin, density, friction, restitution, group, mask, type, clearance (m, shrinks the collision hulls so fragments do not jam), anchor(restPos, index) => bool (those pieces are fixed to the world),
   *       bonds: false | { tension, shear, compression (Pa), toughness (J/m2) }. Returns { first, count }; piece i of the fracture is piece first + i of the world.
   */
  addFracture(f, o = {}) {
    const first = this.np, q = o.rotation || [0, 0, 0, 1], T = o.position || [0, 0, 0], den = o.density ?? 2400, list = [];
    const bonded = o.bonds !== false && f.bonds.length > 0, clear = o.clearance ?? (bonded ? 0.03 * f.pieces.map((p) => p.hull.inradius).sort((a, b) => a - b)[f.pieces.length >> 1] : 0);
    f.pieces.forEach((p) => { const H = clear ? p.hull.shrunk(clear) : p.hull, i = this._piece(H, HULL), c = qrot(q, p.position); this._mat(i, o); this.pRad[i] = H.radius; this.pMass[i] = H.volume * den; this.cluster[i] = p.cluster; this._place(i, [c[0] + T[0], c[1] + T[1], c[2] + T[2]], q); this.anchored[i] = o.anchor?.(p.position, i - first) ? 1 : 0; list.push(i); });
    const v = o.velocity || [0, 0, 0], w = o.spin || [0, 0, 0], type = TYPE[o.type || 'dynamic'];
    if (!bonded) for (const i of list) this._body([i], this.anchored[i] ? STATIC : type, v, w);
    else { this.stress.addBonds(f, first, q, T, o.bonds || {}); const all = this._body(list, type, v, w); this.freeAt.fill(-1, first, this.np); this._split(all, true); }
    for (const i of list) { this._updatePiece(i); this._fatten(i); } return { first, count: list.length };
  }
  /**
   * Joint between two pieces. type: 'ball' | 'weld' | 'hinge' | 'distance'. anchor: world point (anchorB for distance joints, default = anchor). axis: hinge axis (world).
   * min/max: distance limits (default: current length; rope = { min: 0 }). breakForce (N), breakTorque (N m). collide: let the two bodies touch (default false).
   */
  addJoint(o) {
    const { a, b, type = 'ball' } = o, A = this.body[a], B = this.body[b], pa = o.anchor, pb = o.anchorB || o.anchor, L = (p, x) => qrot(conj(this.pq.subarray(4 * p, 4 * p + 4)), [x[0] - this.pp[3 * p], x[1] - this.pp[3 * p + 1], x[2] - this.pp[3 * p + 2]]);
    const len = Math.hypot(pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]), j = { type, a, b, la: L(a, pa), lb: L(b, pb), rel: qmul(conj(this.pq.subarray(4 * a, 4 * a + 4)), this.pq.subarray(4 * b, 4 * b + 4)), axis: o.axis ? qrot(conj(this.pq.subarray(4 * a, 4 * a + 4)), o.axis) : null, min: o.min ?? len, max: o.max ?? len, breakForce: o.breakForce ?? Infinity, breakTorque: o.breakTorque ?? Infinity, J: [0, 0, 0], T: [0, 0, 0], live: true, force: 0, torque: 0 };
    if (!o.collide) this.noCollide.add(Math.min(a, b) * 4194304 + Math.max(a, b)); this.joints.push(j); this.wake(a); this.wake(b); return j;
  }

  /* ---------------------------------------------------------------- access */
  position(i) { return Array.from(this.pp.subarray(3 * i, 3 * i + 3)); }
  rotation(i) { return Array.from(this.pq.subarray(4 * i, 4 * i + 4)); }
  /** Velocity of the world point p (default: piece centre) as carried by piece i. */
  velocity(i, p) { const b = this.body[i], x = p || this.position(i), r = [x[0] - this.bp[3 * b], x[1] - this.bp[3 * b + 1], x[2] - this.bp[3 * b + 2]], w = this.bw, v = this.bv, o = 3 * b; return [v[o] + w[o + 1] * r[2] - w[o + 2] * r[1], v[o + 1] + w[o + 2] * r[0] - w[o] * r[2], v[o + 2] + w[o] * r[1] - w[o + 1] * r[0]]; }
  spin(i) { const b = this.body[i]; return Array.from(this.bw.subarray(3 * b, 3 * b + 3)); }
  setVelocity(i, v, w) { const b = this.body[i]; if (v) this.bv.set(v, 3 * b); if (w) this.bw.set(w, 3 * b); this.wake(i); }
  /** Impulse J (N s) at world point p. */
  applyImpulse(i, J, p) { const b = this.body[i]; if (this.bType[b] !== DYNAMIC) return; this.wake(i); const o = 3 * b, m = this.bim[b], x = p || this.bp.subarray(o, o + 3), r = [x[0] - this.bp[o], x[1] - this.bp[o + 1], x[2] - this.bp[o + 2]], t = [r[1] * J[2] - r[2] * J[1], r[2] * J[0] - r[0] * J[2], r[0] * J[1] - r[1] * J[0]], I = this.wIi, k = 6 * b; for (let a = 0; a < 3; a++) this.bv[o + a] += m * J[a]; this.bw[o] += I[k] * t[0] + I[k + 3] * t[1] + I[k + 4] * t[2]; this.bw[o + 1] += I[k + 3] * t[0] + I[k + 1] * t[1] + I[k + 5] * t[2]; this.bw[o + 2] += I[k + 4] * t[0] + I[k + 5] * t[1] + I[k + 2] * t[2]; }
  /** Radial blast: velocity change dv = strength (m/s) · falloff, optionally breaking bonds inside the radius. */
  explode(center, { radius = 2, speed = 8, up = 0.2, breakBonds = true } = {}) {
    if (breakBonds) { const S = new Set(); for (let i = 0; i < this.np; i++) if (this.bondHead[i] && Math.hypot(this.pp[3 * i] - center[0], this.pp[3 * i + 1] - center[1], this.pp[3 * i + 2] - center[2]) < radius) for (const k of this.bondHead[i]) if (this.stress.live[k]) { this.stress.breakBond(k, 0); S.add(this.body[i]); } for (const b of [...S].sort((x, y) => x - y)) this._split(b); }
    const done = new Set(); for (let i = 0; i < this.np; i++) { const b = this.body[i]; if (this.bType[b] !== DYNAMIC || done.has(b)) continue; done.add(b); const o = 3 * b, d = [this.bp[o] - center[0], this.bp[o + 1] - center[1], this.bp[o + 2] - center[2]], l = Math.hypot(...d); if (l > radius) continue; const k = speed * (1 - l / radius) / (l || 1) / this.bim[b]; this.applyImpulse(i, [d[0] * k, d[1] * k + up * k * l, d[2] * k], this.position(i)); }
  }
  /** Move a kinematic (or anchored static) body: it reaches the pose at the end of the next step and pushes with the matching velocity. */
  moveTo(i, position, rotation) { const b = this.body[i]; if (this.bType[b] === STATIC) this.bType[b] = KINEMATIC; this.kin.set(b, { i, p: position, q: rotation || this.rotation(i) }); this.wake(i); }
  setType(i, type) { const b = this.body[i]; this._body(this.members[b], TYPE[type], [0, 0, 0], [0, 0, 0], b); this.wake(i); }
  /** Break every bond of piece i (or the listed bonds). */
  release(i) { const b = this.body[i]; if (!this.bondHead[i]) return; for (const k of this.bondHead[i]) if (this.stress.live[k]) this.stress.breakBond(k, 0); this._split(b); }
  wake(i) { this._wakeBody(this.body[i]); }
  _wakeBody(b) { if (this.bType[b] === STATIC) return; this.sleepT[b] = 0; if (this.awake[b]) return; const L = this.islands.get(this.island[b]); if (L) { this.islands.delete(this.island[b]); for (const k of L) { if (this.bType[k] !== STATIC) this.awake[k] = 1; this.sleepT[k] = 0; this.island[k] = 0; } } this.awake[b] = 1; }
  get awakeCount() { let n = 0; for (let b = 0; b < this.nb; b++) if (this.awake[b] && this.bType[b] === DYNAMIC) n++; return n; }
  /** Diagnostics: kinetic + potential energy, momentum, deepest penetration. */
  measure() { let ke = 0, pe = 0; const p = [0, 0, 0], L = [0, 0, 0], g = this.gravity, t = [0, 0, 0, 0, 0, 0]; for (let b = 0; b < this.nb; b++) { if (this.bType[b] !== DYNAMIC) continue; const m = 1 / this.bim[b], o = 3 * b, v = this.bv.subarray(o, o + 3), w = this.bw.subarray(o, o + 3), x = this.bp.subarray(o, o + 3); rotSym(rotM(this.bq.subarray(4 * b, 4 * b + 4)), this.bI, 6 * b, t, 0); const h = [t[0] * w[0] + t[3] * w[1] + t[4] * w[2], t[3] * w[0] + t[1] * w[1] + t[5] * w[2], t[4] * w[0] + t[5] * w[1] + t[2] * w[2]]; ke += 0.5 * m * (v[0] ** 2 + v[1] ** 2 + v[2] ** 2) + 0.5 * (h[0] * w[0] + h[1] * w[1] + h[2] * w[2]); pe -= m * (g[0] * x[0] + g[1] * x[1] + g[2] * x[2]); for (let a = 0; a < 3; a++) { p[a] += m * v[a]; L[a] += h[a] + m * (x[(a + 1) % 3] * v[(a + 2) % 3] - x[(a + 2) % 3] * v[(a + 1) % 3]); } }
    let pen = 0; for (let c = 0; c < this.nc; c++) for (let k = 0; k < this.cN[c]; k++) pen = Math.max(pen, -this.cd[c * CS + CH + k * PS + 21]); return { kinetic: ke, potential: pe, momentum: p, angular: L, penetration: pen, awake: this.awakeCount, bodies: this.nb, contacts: this.nc }; }

  /* ---------------------------------------------------------------- transforms */
  _updatePiece(i) {
    const S = this.shapes[i], k = this.kind[i], b = 3 * this.body[i], q = this.bq, o = b / 3 * 4, x = q[o], y = q[o + 1], z = q[o + 2], w = q[o + 3], X = this.box, u = 6 * i, l = 3 * i, m = 4 * i; if (k === GROUND) return;
    const a = this.lp[l], c = this.lp[l + 1], d = this.lp[l + 2], tx = 2 * (y * d - z * c), ty = 2 * (z * a - x * d), tz = 2 * (x * c - y * a), px = this.bp[b] + a + w * tx + y * tz - z * ty, py = this.bp[b + 1] + c + w * ty + z * tx - x * tz, pz = this.bp[b + 2] + d + w * tz + x * ty - y * tx; this.pp[l] = px; this.pp[l + 1] = py; this.pp[l + 2] = pz;
    const e = this.lq[m], f = this.lq[m + 1], g = this.lq[m + 2], h = this.lq[m + 3], qx = w * e + x * h + y * g - z * f, qy = w * f - x * g + y * h + z * e, qz = w * g + x * f - y * e + z * h, qw = w * h - x * e - y * f - z * g; this.pq[m] = qx; this.pq[m + 1] = qy; this.pq[m + 2] = qz; this.pq[m + 3] = qw;
    if (k === SPHERE) { const r = S.radius; X[u] = px - r; X[u + 1] = py - r; X[u + 2] = pz - r; X[u + 3] = px + r; X[u + 4] = py + r; X[u + 5] = pz + r; return; }
    const r0 = 1 - 2 * (qy * qy + qz * qz), r1 = 2 * (qx * qy - qz * qw), r2 = 2 * (qx * qz + qy * qw), r3 = 2 * (qx * qy + qz * qw), r4 = 1 - 2 * (qx * qx + qz * qz), r5 = 2 * (qy * qz - qx * qw), r6 = 2 * (qx * qz - qy * qw), r7 = 2 * (qy * qz + qx * qw), r8 = 1 - 2 * (qx * qx + qy * qy);
    const V = S.verts, N = S.normals, W = this.wv, Q = this.wn; let ax = 1e300, ay = 1e300, az = 1e300, bx = -1e300, by = -1e300, bz = -1e300;
    for (let s = 0, t = this.vo[i], n = V.length; s < n; s += 3, t += 3) { const A = V[s], B = V[s + 1], C = V[s + 2], vx = px + r0 * A + r1 * B + r2 * C, vy = py + r3 * A + r4 * B + r5 * C, vz = pz + r6 * A + r7 * B + r8 * C; W[t] = vx; W[t + 1] = vy; W[t + 2] = vz; if (vx < ax) ax = vx; if (vx > bx) bx = vx; if (vy < ay) ay = vy; if (vy > by) by = vy; if (vz < az) az = vz; if (vz > bz) bz = vz; }
    for (let s = 0, t = this.no[i], n = N.length; s < n; s += 3, t += 3) { const A = N[s], B = N[s + 1], C = N[s + 2]; Q[t] = r0 * A + r1 * B + r2 * C; Q[t + 1] = r3 * A + r4 * B + r5 * C; Q[t + 2] = r6 * A + r7 * B + r8 * C; }
    X[u] = ax; X[u + 1] = ay; X[u + 2] = az; X[u + 3] = bx; X[u + 4] = by; X[u + 5] = bz;
  }
  _update(b) { const L = this.members[b]; for (let k = 0; k < L.length; k++) this._updatePiece(L[k]); }
  _fatten(i) { if (this.kind[i] === GROUND) return; const b = 3 * this.body[i], s = this.dt * 3, m = 0.06 * this.pRad[i] + 6 * this._slop(), o = 6 * i; for (let a = 0; a < 3; a++) { const v = this.bv[b + a] * s; this.fat[o + a] = this.box[o + a] - m + Math.min(0, v); this.fat[o + 3 + a] = this.box[o + 3 + a] + m + Math.max(0, v); } this.moved[i] = 1; }
  _slop() { if (this.slop) return this.slop; if (this._sn !== this.np) { this._sn = this.np; const r = []; for (let i = 0; i < this.np; i++) if (this.kind[i] === HULL) r.push(this.shapes[i].inradius); if (!r.length) for (let i = 0; i < this.np; i++) if (this.kind[i] === SPHERE) r.push(this.pRad[i]); r.sort((a, b) => a - b); this._s = r.length ? Math.min(0.005, Math.max(1e-5, 0.02 * r[r.length >> 1])) : 0.002; } return this._s; }

  /* ---------------------------------------------------------------- broad phase */
  _broad() {
    const np = this.np, F = this.fat, X = this.box, h = this.dt; let nm = 0; const mv = (this._mv ||= []); mv.length = 0;
    for (let i = 0; i < np; i++) { if (this.kind[i] === GROUND) { if (this.moved[i]) mv.push(i); continue; } const b = this.body[i]; if (this.awake[b] && !this.moved[i]) { const o = 6 * i, q = 3 * b, vx = this.bv[q] * h, vy = this.bv[q + 1] * h, vz = this.bv[q + 2] * h; if (X[o] + Math.min(0, vx) < F[o] || X[o + 1] + Math.min(0, vy) < F[o + 1] || X[o + 2] + Math.min(0, vz) < F[o + 2] || X[o + 3] + Math.max(0, vx) > F[o + 3] || X[o + 4] + Math.max(0, vy) > F[o + 4] || X[o + 5] + Math.max(0, vz) > F[o + 5]) this._fatten(i); } if (this.moved[i]) mv.push(i); }
    nm = mv.length; if (!nm) return; this.churn += nm;
    if (this.dirty || this.churn > np * 0.7) { const ids = new Int32Array(np); let n = 0; for (let i = 0; i < np; i++) if (this.kind[i] !== GROUND) ids[n++] = i; this.tree.build(ids, n, F); this.dirty = false; this.churn = 0; } else this.tree.refit(F);
    const q = this.q; for (let k = 0; k < nm; k++) { const i = mv[k]; if (this.kind[i] === GROUND) { for (let j = 0; j < np; j++) this._groundPair(i, j); continue; }
      const n = this.tree.query(i, F, q); q.subarray(0, n).sort(); for (let t = 0; t < n; t++) { const j = q[t]; if (this.moved[j] && j < i) continue; this._pair(i, j); } for (const g of this.grounds) this._groundPair(g, i); }
    for (let k = 0; k < nm; k++) this.moved[mv[k]] = 0;
  }
  _groundPair(g, i) { if (this.kind[i] === GROUND) return; const G = this.shapes[g], o = 6 * i, F = this.fat; if (!G.height) { const n = G.normal, s = n[0] * (n[0] > 0 ? F[o] : F[o + 3]) + n[1] * (n[1] > 0 ? F[o + 1] : F[o + 4]) + n[2] * (n[2] > 0 ? F[o + 2] : F[o + 5]) - G.offset; if (s > 0) return; } this._pair(g, i); }
  _pair(i, j) {
    const A = this.body[i], B = this.body[j]; if (A === B || (this.bType[A] !== DYNAMIC && this.bType[B] !== DYNAMIC) || !(this.pGroup[i] & this.pMask[j]) || !(this.pGroup[j] & this.pMask[i])) return; const a = Math.min(i, j), b = Math.max(i, j), key = a * 4194304 + b; if (this.pairs.has(key) || (this.noCollide.size && this.noCollide.has(key))) return;
    const c = this.nc++; if (c >= this.cA.length) { const n = c * 2; for (const k of ['cA', 'cB', 'cN', 'cKind', 'cIdx', 'cStamp', 'act']) this[k] = grow(this[k], n); this.cd = grow(this.cd, n * CS); }
    this.pairs.set(key, c); this.cA[c] = a; this.cB[c] = b; this.cN[c] = 0; this.cKind[c] = 0; this.cIdx[c] = 0; this.cStamp[c] = -1; this.cd[c * CS + 21] = 9; this.cd[c * CS + 18] = 9;
  }
  _dropContact(c) { this.pairs.delete(this.cA[c] * 4194304 + this.cB[c]); const l = --this.nc; if (l === c) return; this.cA[c] = this.cA[l]; this.cB[c] = this.cB[l]; this.cN[c] = this.cN[l]; this.cKind[c] = this.cKind[l]; this.cIdx[c] = this.cIdx[l]; this.cStamp[c] = this.cStamp[l]; this.cd.copyWithin(c * CS, l * CS, l * CS + CS); this.pairs.set(this.cA[c] * 4194304 + this.cB[c], c); }

  /* ---------------------------------------------------------------- narrow phase */
  _narrow() {
    const D = this.cd, F = this.fat, stamp = this.stepCount, slop = this._slop(), pp = this.pp, pq = this.pq, h = this.dt; let full = 0;
    for (let c = 0; c < this.nc; c++) {
      if (this.cStamp[c] === stamp) continue; const a = this.cA[c], b = this.cB[c], A = this.body[a], B = this.body[b]; if (!this.awake[A] && !this.awake[B]) continue; this.cStamp[c] = stamp;
      const oa = 6 * a, ob = 6 * b, gnd = this.kind[a] === GROUND || this.kind[b] === GROUND;
      if (A === B || (!gnd && (F[oa] > F[ob + 3] || F[oa + 3] < F[ob] || F[oa + 1] > F[ob + 4] || F[oa + 4] < F[ob + 1] || F[oa + 2] > F[ob + 5] || F[oa + 5] < F[ob + 2]))) { if (this.cN[c]) { this._touchLost(A, B); } this._dropContact(c); c--; continue; }
      const o = c * CS, x = pq[4 * a], y = pq[4 * a + 1], z = pq[4 * a + 2], w = pq[4 * a + 3], dx = pp[3 * b] - pp[3 * a], dy = pp[3 * b + 1] - pp[3 * a + 1], dz = pp[3 * b + 2] - pp[3 * a + 2];
      // relative pose of B in A's frame
      let tx = 2 * (dy * z - dz * y), ty = 2 * (dz * x - dx * z), tz = 2 * (dx * y - dy * x); const rx = dx + w * tx + (ty * z - tz * y), ry = dy + w * ty + (tz * x - tx * z), rz = dz + w * tz + (tx * y - ty * x);
      const e = pq[4 * b], f = pq[4 * b + 1], g = pq[4 * b + 2], k = pq[4 * b + 3], sx = w * e - x * k - y * g + z * f, sy = w * f + x * g - y * k - z * e, sz = w * g - x * f + y * e - z * k, sw = w * k + x * e + y * f + z * g;
      const va = 3 * A, vb = 3 * B, spd = Math.hypot(this.bv[vb] - this.bv[va], this.bv[vb + 1] - this.bv[va + 1], this.bv[vb + 2] - this.bv[va + 2]) + Math.hypot(this.bw[va], this.bw[va + 1], this.bw[va + 2]) * (gnd && this.kind[a] === GROUND ? 0 : this.bRad[A]) + Math.hypot(this.bw[vb], this.bw[vb + 1], this.bw[vb + 2]) * (this.kind[b] === GROUND ? 0 : this.bRad[B]);
      const rm = gnd ? this.pRad[a] + this.pRad[b] : Math.min(this.pRad[a], this.pRad[b]), margin = 4 * slop + Math.min(spd * h, rm), tol = 0.1 * slop, qt = tol / (this.pRad[b] + 1e-9);
      if (Math.abs(rx - D[o + 15]) < tol && Math.abs(ry - D[o + 16]) < tol && Math.abs(rz - D[o + 17]) < tol && Math.abs(sx - D[o + 18]) < qt && Math.abs(sy - D[o + 19]) < qt && Math.abs(sz - D[o + 20]) < qt && Math.abs(sw - D[o + 21]) < qt && this.cN[c]) continue; // unchanged: keep manifold
      full++; const n = this._collide(a, b, margin, slop, c), had = this.cN[c]; D[o + 15] = rx; D[o + 16] = ry; D[o + 17] = rz; D[o + 18] = sx; D[o + 19] = sy; D[o + 20] = sz; D[o + 21] = sw; this.cKind[c] = M.kind; this.cIdx[c] = M.index;
      if (!n) { if (had) this._touchLost(A, B); this.cN[c] = 0; continue; }
      const old = OLD; for (let i = 0; i < had; i++) { const p = o + CH + i * PS; old[i * 6] = D[p + 15]; old[i * 6 + 1] = D[p + 16]; old[i * 6 + 2] = D[p + 17]; old[i * 6 + 3] = D[p + 10]; old[i * 6 + 4] = D[p + 11]; old[i * 6 + 5] = D[p + 12]; }
      const t1x = D[o + 3], t1y = D[o + 4], t1z = D[o + 5], t2x = D[o + 6], t2y = D[o + 7], t2z = D[o + 8], nx = M.nx, ny = M.ny, nz = M.nz; this._frame(o, nx, ny, nz); tx = 2 * (ny * z - nz * y); ty = 2 * (nz * x - nx * z); tz = 2 * (nx * y - ny * x); D[o + 12] = nx + w * tx + (ty * z - tz * y); D[o + 13] = ny + w * ty + (tz * x - tx * z); D[o + 14] = nz + w * tz + (tx * y - ty * x);
      const mr = (0.12 * rm) ** 2; let takenMask = 0;
      for (let i = 0; i < n; i++) { const p = o + CH + i * PS; this._local(a, M.A[3 * i], M.A[3 * i + 1], M.A[3 * i + 2], p + 15); this._local(b, M.B[3 * i], M.B[3 * i + 1], M.B[3 * i + 2], p + 18); let bi = -1, bd = mr; for (let j = 0; j < had; j++) { if (takenMask & (1 << j)) continue; const d = (old[6 * j] - D[p + 15]) ** 2 + (old[6 * j + 1] - D[p + 16]) ** 2 + (old[6 * j + 2] - D[p + 17]) ** 2; if (d < bd) { bd = d; bi = j; } }
        if (bi >= 0) { takenMask |= 1 << bi; const j1 = old[6 * bi + 4], j2 = old[6 * bi + 5], jx = t1x * j1 + t2x * j2, jy = t1y * j1 + t2y * j2, jz = t1z * j1 + t2z * j2; D[p + 10] = old[6 * bi + 3]; D[p + 11] = jx * D[o + 3] + jy * D[o + 4] + jz * D[o + 5]; D[p + 12] = jx * D[o + 6] + jy * D[o + 7] + jz * D[o + 8]; } else { D[p + 10] = D[p + 11] = D[p + 12] = 0; } }
      this.cN[c] = n;
    }
    this.stats.sat = (this.stats.sat || 0) + full;
  }
  _touchLost(A, B) { if (this.bType[A] === DYNAMIC && !this.awake[A]) this._wakeBody(A); if (this.bType[B] === DYNAMIC && !this.awake[B]) this._wakeBody(B); }
  _frame(o, nx, ny, nz) { const D = this.cd; let x, y, z; if (Math.abs(nx) < 0.57) { x = 0; y = nz; z = -ny; } else { x = -nz; y = 0; z = nx; } const l = 1 / Math.sqrt(x * x + y * y + z * z); x *= l; y *= l; z *= l; D[o] = nx; D[o + 1] = ny; D[o + 2] = nz; D[o + 3] = x; D[o + 4] = y; D[o + 5] = z; D[o + 6] = ny * z - nz * y; D[o + 7] = nz * x - nx * z; D[o + 8] = nx * y - ny * x; }
  _local(i, px, py, pz, o) { const q = this.pq, k = 4 * i, x = q[k], y = q[k + 1], z = q[k + 2], w = q[k + 3], a = px - this.pp[3 * i], b = py - this.pp[3 * i + 1], c = pz - this.pp[3 * i + 2], tx = 2 * (b * z - c * y), ty = 2 * (c * x - a * z), tz = 2 * (a * y - b * x), D = this.cd; D[o] = a + w * tx + (ty * z - tz * y); D[o + 1] = b + w * ty + (tz * x - tx * z); D[o + 2] = c + w * tz + (tx * y - ty * x); }
  _collide(a, b, margin, slop, c) {
    const ka = this.kind[a], kb = this.kind[b], P = this.pp; let n, flip = false;
    if (ka === HULL && kb === HULL) return hullHull(this.shapes[a], this.vo[a], this.no[a], a, this.shapes[b], this.vo[b], this.no[b], b, this.wv, this.wn, this.box, P, margin, slop, this.cKind[c], this.cIdx[c]);
    if (ka === GROUND || kb === GROUND) { const g = ka === GROUND ? a : b, i = ka === GROUND ? b : a; flip = g === b; n = this.kind[i] === HULL ? groundHull(this.shapes[g], this.shapes[i], this.vo[i], this.wv, margin, slop) : groundSphere(this.shapes[g], P[3 * i], P[3 * i + 1], P[3 * i + 2], this.pRad[i], margin); }
    else if (ka === SPHERE && kb === SPHERE) n = sphereSphere(P[3 * a], P[3 * a + 1], P[3 * a + 2], this.pRad[a], P[3 * b], P[3 * b + 1], P[3 * b + 2], this.pRad[b], margin);
    else { const s = ka === SPHERE ? a : b, h = ka === SPHERE ? b : a; flip = s === a; n = hullSphere(this.shapes[h], this.vo[h], this.no[h], this.wv, this.wn, P[3 * s], P[3 * s + 1], P[3 * s + 2], this.pRad[s], margin); }
    if (flip && n) { M.nx = -M.nx; M.ny = -M.ny; M.nz = -M.nz; for (let i = 0; i < 3 * n; i++) { const t = M.A[i]; M.A[i] = M.B[i]; M.B[i] = t; } } return n;
  }

  /* ---------------------------------------------------------------- impact fracture */
  /** A hit first spends kinetic energy on bonds around the struck piece, before the contact is solved. Returns true when something split. */
  _impacts() {
    const D = this.cd, S = this.stress, o = this.impact, h = this.dt, split = new Set(), hits = [];
    for (let c = 0; c < this.nc; c++) { const n = this.cN[c]; if (!n || this.cStamp[c] !== this.stepCount) continue; const a = this.cA[c], b = this.cB[c], ha = S.count(a), hb = S.count(b); if (!ha && !hb) continue; const A = this.body[a], B = this.body[b], q = c * CS; this._world(c);
      let v = 0, k = -1; for (let i = 0; i < n; i++) { const p = q + CH + i * PS, u = this._vn(A, B, q, p); if (-u > v && D[p + 6] < -u * h * 1.05 + this._slop()) { v = -u; k = p; } } if (v < o.minSpeed || k < 0) continue; const km = this._kn(A, q, k, 0) + this._kn(B, q, k, 3); if (!(km > 0)) continue; hits.push({ a: ha ? a : -1, b: hb ? b : -1, A, B, q, k, v, m: 1 / km, x: [this.bp[3 * A] + D[k], this.bp[3 * A + 1] + D[k + 1], this.bp[3 * A + 2] + D[k + 2]] }); }
    if (!hits.length) return false; hits.sort((x, y) => y.m * y.v * y.v - x.m * x.v * x.v || x.q - y.q);
    for (const t of hits) { const v = -this._vn(t.A, t.B, t.q, t.k); if (v < o.minSpeed) continue; const E = 0.5 * t.m * v * v * o.efficiency; let used = 0; if (t.a >= 0) { const e = S.crack(t.a, t.x, E * (t.b >= 0 ? 0.5 : 1), o.maxRadius, v); if (e) { used += e; split.add(t.A); } } if (t.b >= 0) { const e = S.crack(t.b, t.x, E * (t.a >= 0 ? 0.5 : 1), o.maxRadius, v); if (e) { used += e; split.add(t.B); } }
      if (used > 0) { const v2 = Math.sqrt(Math.max(0, v * v - 2 * used / t.m)), j = t.m * (v - v2); this._push(t.A, t.q, t.k, -j, 0); this._push(t.B, t.q, t.k, j, 3); } }
    if (!split.size) return false; for (const b of [...split].sort((x, y) => x - y)) this._split(b); return true;
  }
  _vn(A, B, q, p) { const D = this.cd, v = this.bv, w = this.bw, a = 3 * A, b = 3 * B, ax = D[p], ay = D[p + 1], az = D[p + 2], bx = D[p + 3], by = D[p + 4], bz = D[p + 5]; return D[q] * (v[b] + w[b + 1] * bz - w[b + 2] * by - v[a] - w[a + 1] * az + w[a + 2] * ay) + D[q + 1] * (v[b + 1] + w[b + 2] * bx - w[b] * bz - v[a + 1] - w[a + 2] * ax + w[a] * az) + D[q + 2] * (v[b + 2] + w[b] * by - w[b + 1] * bx - v[a + 2] - w[a] * ay + w[a + 1] * ax); }
  _kn(b, d, p, s, e = 0) { const D = this.cd, I = this.wIi, k = 6 * b, m = this.bim[b]; if (!m) return 0; const rx = D[p + s], ry = D[p + s + 1], rz = D[p + s + 2], nx = D[d + e], ny = D[d + e + 1], nz = D[d + e + 2], x = ry * nz - rz * ny, y = rz * nx - rx * nz, z = rx * ny - ry * nx; return m + x * (I[k] * x + I[k + 3] * y + I[k + 4] * z) + y * (I[k + 3] * x + I[k + 1] * y + I[k + 5] * z) + z * (I[k + 4] * x + I[k + 5] * y + I[k + 2] * z); }
  _push(b, q, p, j, s) { const m = this.bim[b]; if (!m) return; const D = this.cd, I = this.wIi, k = 6 * b, o = 3 * b, jx = D[q] * j, jy = D[q + 1] * j, jz = D[q + 2] * j, rx = D[p + s], ry = D[p + s + 1], rz = D[p + s + 2], x = ry * jz - rz * jy, y = rz * jx - rx * jz, z = rx * jy - ry * jx; this.bv[o] += m * jx; this.bv[o + 1] += m * jy; this.bv[o + 2] += m * jz; this.bw[o] += I[k] * x + I[k + 3] * y + I[k + 4] * z; this.bw[o + 1] += I[k + 3] * x + I[k + 1] * y + I[k + 5] * z; this.bw[o + 2] += I[k + 4] * x + I[k + 5] * y + I[k + 2] * z; }
  /** World-space normal frame, anchors and separation of contact c from its local manifold. */
  _world(c) {
    const D = this.cd, o = c * CS, a = this.cA[c], b = this.cB[c], A = 3 * this.body[a], B = 3 * this.body[b], P = this.pp, Q = this.pq, ka = 4 * a, kb = 4 * b, x = Q[ka], y = Q[ka + 1], z = Q[ka + 2], w = Q[ka + 3], e = Q[kb], f = Q[kb + 1], g = Q[kb + 2], h = Q[kb + 3];
    let u = D[o + 12], v = D[o + 13], s = D[o + 14], tx = 2 * (y * s - z * v), ty = 2 * (z * u - x * s), tz = 2 * (x * v - y * u); const nx = u + w * tx + y * tz - z * ty, ny = v + w * ty + z * tx - x * tz, nz = s + w * tz + x * ty - y * tx, t1x = D[o + 3], t1y = D[o + 4], t1z = D[o + 5], t2x = D[o + 6], t2y = D[o + 7], t2z = D[o + 8], ch = Math.abs(nx - D[o]) + Math.abs(ny - D[o + 1]) + Math.abs(nz - D[o + 2]) > 1e-9; if (ch) this._frame(o, nx, ny, nz);
    for (let i = 0, p = o + CH; i < this.cN[c]; i++, p += PS) { u = D[p + 15]; v = D[p + 16]; s = D[p + 17]; tx = 2 * (y * s - z * v); ty = 2 * (z * u - x * s); tz = 2 * (x * v - y * u); const ax = P[3 * a] + u + w * tx + y * tz - z * ty, ay = P[3 * a + 1] + v + w * ty + z * tx - x * tz, az = P[3 * a + 2] + s + w * tz + x * ty - y * tx; u = D[p + 18]; v = D[p + 19]; s = D[p + 20]; tx = 2 * (f * s - g * v); ty = 2 * (g * u - e * s); tz = 2 * (e * v - f * u); const bx = P[3 * b] + u + h * tx + f * tz - g * ty, by = P[3 * b + 1] + v + h * ty + g * tx - e * tz, bz = P[3 * b + 2] + s + h * tz + e * ty - f * tx;
      D[p + 6] = D[p + 21] = (bx - ax) * nx + (by - ay) * ny + (bz - az) * nz; const mx = (ax + bx) / 2, my = (ay + by) / 2, mz = (az + bz) / 2; D[p] = mx - this.bp[A]; D[p + 1] = my - this.bp[A + 1]; D[p + 2] = mz - this.bp[A + 2]; D[p + 3] = mx - this.bp[B]; D[p + 4] = my - this.bp[B + 1]; D[p + 5] = mz - this.bp[B + 2];
      if (ch) { const j1 = D[p + 11], j2 = D[p + 12], jx = t1x * j1 + t2x * j2, jy = t1y * j1 + t2y * j2, jz = t1z * j1 + t2z * j2; D[p + 11] = jx * D[o + 3] + jy * D[o + 4] + jz * D[o + 5]; D[p + 12] = jx * D[o + 6] + jy * D[o + 7] + jz * D[o + 8]; } }
  }
  /** Re-cluster body b after bonds broke. */
  _split(b, initial) {
    const L = this.members[b]; if (L.length < 2) return; const S = this.stress, seen = (this._seen ||= new Map()); seen.clear(); const comps = [];
    for (const i of L) { if (seen.has(i)) continue; const q = [i], c = comps.length; seen.set(i, c); for (let k = 0; k < q.length; k++) { const H = this.bondHead[q[k]]; if (H) for (const e of H) if (S.live[e]) { const j = S.a[e] === q[k] ? S.b[e] : S.a[e]; if (!seen.has(j)) { seen.set(j, c); q.push(j); } } } comps.push(q); }
    const anch = comps.map((c) => c.some((i) => this.anchored[i])), type0 = this.bType[b]; if (comps.length === 1 && !initial) { S.touch(b); return; }
    let keep = 0; comps.forEach((c, i) => { if (anch[i] !== anch[keep] ? anch[i] : c.length > comps[keep].length) keep = i; }); const x = Array.from(this.bp.subarray(3 * b, 3 * b + 3)), v = Array.from(this.bv.subarray(3 * b, 3 * b + 3)), w = Array.from(this.bw.subarray(3 * b, 3 * b + 3)), fixed = type0 === KINEMATIC ? KINEMATIC : STATIC, grav = this.bGrav[b];
    this._wakeBody(b); for (let c = 0; c < this.nc; c++) if (this.cN[c]) { const A = this.body[this.cA[c]], B = this.body[this.cB[c]]; if (A === b) this._wakeBody(B); else if (B === b) this._wakeBody(A); }
    const order = [keep, ...comps.keys()].filter((c, i) => i === 0 || c !== keep);
    for (const c of order) { const list = comps[c].sort((p, q) => p - q), t = anch[c] ? fixed : type0 === DYNAMIC || !initial ? DYNAMIC : type0, n = this._body(list, t, [0, 0, 0], [0, 0, 0], c === keep ? b : -1); this.bGrav[n] = grav; if (t !== STATIC) { const d = [this.bp[3 * n] - x[0], this.bp[3 * n + 1] - x[1], this.bp[3 * n + 2] - x[2]]; this.bv.set([v[0] + w[1] * d[2] - w[2] * d[1], v[1] + w[2] * d[0] - w[0] * d[2], v[2] + w[0] * d[1] - w[1] * d[0]], 3 * n); this.bw.set(w, 3 * n); }
      S.touch(n); if (c !== keep || t === DYNAMIC) for (const i of list) { this.moved[i] = 1; if (this.freeAt[i] < 0 && !initial && (!anch[c]) && (type0 !== DYNAMIC || list.length < 2)) this.freeAt[i] = this.time; } }
  }

  /* ---------------------------------------------------------------- step */
  /** Advance by any dt with fixed internal steps; returns the interpolation fraction for writeTransforms(). Events accumulate until clearEvents(). */
  advance(dt) { this.acc += dt; let n = Math.floor(this.acc / this.dt + 1e-6); this.acc = Math.max(0, this.acc - n * this.dt); while (n-- > 0) this.step(); return this.alpha; }
  get alpha() { return Math.min(1, this.acc / this.dt); }
  clearEvents() { this.events.length = 0; }
  _event(e) { if (this.events.length < this.maxEvents) this.events.push(e); }
  step() {
    const T = this.stats = { sat: 0 }, now = () => performance.now(); let t0 = now(), t1; const lap = (k) => { t1 = now(); T[k] = (T[k] || 0) + t1 - t0; t0 = t1; };
    this.pp0.set(this.pp); this.pq0.set(this.pq); this.stepCount++; const h = this.dt;
    for (const [b, k] of this.kin) { const i = k.i, qb = qmul(k.q, conj(this.lq.subarray(4 * i, 4 * i + 4))), off = qrot(qb, Array.from(this.lp.subarray(3 * i, 3 * i + 3))), tp = [k.p[0] - off[0], k.p[1] - off[1], k.p[2] - off[2]], d = qmul(qb, conj(this.bq.subarray(4 * b, 4 * b + 4))), s = d[3] < 0 ? -2 / h : 2 / h; for (let a = 0; a < 3; a++) { this.bv[3 * b + a] = (tp[a] - this.bp[3 * b + a]) / h; this.bw[3 * b + a] = d[a] * s; } k.tp = tp; k.tq = qb; }
    this._broad(); lap('broad'); this._narrow(); lap('narrow');
    if (this.fracture && this.stress.n) { for (let it = 0; it < 4 && this._impacts(); it++) { this._broad(); this._narrow(); } lap('impact'); }
    this._wakeTouch(); this._solve(h); lap('solve');
    for (const [b, k] of this.kin) { this.bp.set(k.tp, 3 * b); this.bq.set(k.tq, 4 * b); this._update(b); this.bv.fill(0, 3 * b, 3 * b + 3); this.bw.fill(0, 3 * b, 3 * b + 3); } this.kin.clear();
    this._sleepStep(h); lap('sleep'); if (this.fracture && this.stress.n) { this.stress.step(); lap('stress'); }
    this.time += h;
  }
  _wakeTouch() {
    const lim = Math.max(4 * this.sleepSpeed, 0.15); let again = true, guard = 0;
    while (again && guard++ < 4) { again = false; for (let c = 0; c < this.nc; c++) { if (!this.cN[c]) continue; const A = this.body[this.cA[c]], B = this.body[this.cB[c]], aa = this.awake[A], ab = this.awake[B]; if (aa === ab) continue; const s = aa ? B : A, m = aa ? A : B; if (this.bType[s] !== DYNAMIC) continue; const o = 3 * m, v = Math.hypot(this.bv[o], this.bv[o + 1], this.bv[o + 2]) + Math.hypot(this.bw[o], this.bw[o + 1], this.bw[o + 2]) * this.bRad[m]; let J = 0; for (let i = 0, p = c * CS + CH + 10; i < this.cN[c]; i++, p += PS) J += this.cd[p]; if (v > lim || J * this.bim[s] * this.substeps / this.dt > 20) { this._wakeBody(s); again = true; } } if (again) { this._narrow(); } }
    for (const j of this.joints) if (j.live) { const A = this.body[j.a], B = this.body[j.b]; if (this.awake[A] !== this.awake[B]) { if (this.bType[A] === DYNAMIC && !this.awake[A]) this._wakeBody(A); if (this.bType[B] === DYNAMIC && !this.awake[B]) this._wakeBody(B); } }
  }
  _solve(H) {
    const D = this.cd, nsub = this.substeps, h = H / nsub, ih = 1 / h, nb = this.nb, v = this.bv, w = this.bw, dp = this.dp, da = this.da, em = this.em, wI = this.wIi, slop = this._slop();
    const aw = (this._aw ||= []); aw.length = 0; for (let b = 0; b < nb; b++) { const on = this.awake[b] && this.bType[b] === DYNAMIC; em[b] = on ? this.bim[b] : 0; if (this.awake[b]) aw.push(b); if (on) this._inertia(b); }
    dp.fill(0, 0, 3 * nb); da.fill(0, 0, 3 * nb);
    const soft = (hz, z) => { const om = 2 * Math.PI * hz, a1 = 2 * z + h * om, a2 = h * om * a1, a3 = 1 / (1 + a2); return [om / a1, a2 * a3, a3]; }, hz = Math.min(this.contactHertz, 0.25 * ih), [br, ms, is] = soft(hz, this.contactDamping), [brS, msS, isS] = soft(Math.min(2 * this.contactHertz, 0.25 * ih), this.contactDamping), jsf = soft(Math.min(120, 0.25 * ih), 5);
    // active contacts: dynamic–dynamic first, contacts with the static world last (they get the final word, so nothing sinks)
    let na = 0; const act = this.act; for (let pass = 0; pass < 2; pass++) for (let c = 0; c < this.nc; c++) { if (!this.cN[c]) continue; const A = this.body[this.cA[c]], B = this.body[this.cB[c]], ma = em[A], mb = em[B]; if (ma === 0 && mb === 0) continue; if ((ma === 0 || mb === 0) !== (pass === 1)) continue; act[na++] = c; }
    const tc = (this._tc = this._tc && this._tc.length >= nb ? this._tc : new Int32Array(nb + 300)); tc.fill(0, 0, nb);
    for (let k = 0; k < na; k++) { const c = act[k], o = c * CS, a = this.cA[c], b = this.cB[c], A = this.body[a], B = this.body[b]; tc[A]++; tc[B]++; this._world(c); D[o + 9] = Math.sqrt(this.pFric[a] * this.pFric[b]); D[o + 10] = Math.max(this.pRest[a], this.pRest[b]); D[o + 11] = this.kind[a] === SPHERE || this.kind[b] === SPHERE ? Math.max(this.kind[a] === SPHERE ? this.pRoll[a] * this.pRad[a] : 0, this.kind[b] === SPHERE ? this.pRoll[b] * this.pRad[b] : 0) : 0; D[o + 22] = em[A] === 0 || em[B] === 0 ? 1 : 0; let cap = 1e300; if (this.fracture && this.stress.n) { const S = this.stress; if (S.count(a)) cap = S.crush[a]; if (S.count(b)) cap = Math.min(cap, S.crush[b]); if (cap < 1e300) cap *= h / this.cN[c]; } D[o + 23] = cap;
      for (let i = 0, p = o + CH; i < this.cN[c]; i++, p += PS) { let kn = 0, k1 = 0, k2 = 0; if (em[A]) { kn += this._kn(A, o, p, 0); k1 += this._kn(A, o, p, 0, 3); k2 += this._kn(A, o, p, 0, 6); } if (em[B]) { kn += this._kn(B, o, p, 3); k1 += this._kn(B, o, p, 3, 3); k2 += this._kn(B, o, p, 3, 6); } D[p + 7] = 1 / kn; D[p + 8] = 1 / k1; D[p + 9] = 1 / k2; D[p + 13] = this._vn(A, B, o, p); D[p + 14] = 0; } }
    const J = this.joints.filter((j) => j.live && (em[this.body[j.a]] || em[this.body[j.b]])); for (const j of J) this._jointPrep(j);
    const pass = (bias) => {
      const push = this.pushSpeed, rest = 0.1 * slop;
      for (let k = 0; k < na; k++) {
        const c = act[k], o = c * CS, A = this.body[this.cA[c]], B = this.body[this.cB[c]], a = 3 * A, b = 3 * B, ma = em[A], mb = em[B], ia = 6 * A, ib = 6 * B, n = this.cN[c], nx = D[o], ny = D[o + 1], nz = D[o + 2], t1x = D[o + 3], t1y = D[o + 4], t1z = D[o + 5], t2x = D[o + 6], t2y = D[o + 7], t2z = D[o + 8], mu = D[o + 9], cap = D[o + 23], st = D[o + 22] === 1, bR = st ? brS : br, mS = st ? msS : ms, iS = st ? isS : is;
        const a0 = ma ? wI[ia] : 0, a1 = ma ? wI[ia + 1] : 0, a2 = ma ? wI[ia + 2] : 0, a3 = ma ? wI[ia + 3] : 0, a4 = ma ? wI[ia + 4] : 0, a5 = ma ? wI[ia + 5] : 0, b0 = mb ? wI[ib] : 0, b1 = mb ? wI[ib + 1] : 0, b2 = mb ? wI[ib + 2] : 0, b3 = mb ? wI[ib + 3] : 0, b4 = mb ? wI[ib + 4] : 0, b5 = mb ? wI[ib + 5] : 0;
        let vax = v[a], vay = v[a + 1], vaz = v[a + 2], wax = w[a], way = w[a + 1], waz = w[a + 2], vbx = v[b], vby = v[b + 1], vbz = v[b + 2], wbx = w[b], wby = w[b + 1], wbz = w[b + 2];
        const dx = dp[b] - dp[a], dy = dp[b + 1] - dp[a + 1], dz = dp[b + 2] - dp[a + 2], qax = da[a], qay = da[a + 1], qaz = da[a + 2], qbx = da[b], qby = da[b + 1], qbz = da[b + 2];
        for (let i = 0, p = o + CH; i < n; i++, p += PS) {
          const rax = D[p], ray = D[p + 1], raz = D[p + 2], rbx = D[p + 3], rby = D[p + 4], rbz = D[p + 5];
          // normal
          const s = D[p + 6] + rest + nx * (dx + qby * rbz - qbz * rby - qay * raz + qaz * ray) + ny * (dy + qbz * rbx - qbx * rbz - qaz * rax + qax * raz) + nz * (dz + qbx * rby - qby * rbx - qax * ray + qay * rax); let bi = 0, m1 = 1, i1 = 0; if (s > 0) bi = s * ih; else if (bias) { bi = Math.max(bR * s, -push); m1 = mS; i1 = iS; }
          let rx = vbx + wby * rbz - wbz * rby - vax - way * raz + waz * ray, ry = vby + wbz * rbx - wbx * rbz - vay - waz * rax + wax * raz, rz = vbz + wbx * rby - wby * rbx - vaz - wax * ray + way * rax;
          const j0 = D[p + 10], j1 = Math.min(cap, Math.max(0, j0 - D[p + 7] * m1 * (rx * nx + ry * ny + rz * nz + bi) - i1 * j0)), dj = j1 - j0; D[p + 10] = j1; if (j1 > D[p + 14]) D[p + 14] = j1; let jx = nx * dj, jy = ny * dj, jz = nz * dj;
          rx += 0; let tx = ray * jz - raz * jy, ty = raz * jx - rax * jz, tz = rax * jy - ray * jx; vax -= ma * jx; vay -= ma * jy; vaz -= ma * jz; wax -= a0 * tx + a3 * ty + a4 * tz; way -= a3 * tx + a1 * ty + a5 * tz; waz -= a4 * tx + a5 * ty + a2 * tz; tx = rby * jz - rbz * jy; ty = rbz * jx - rbx * jz; tz = rbx * jy - rby * jx; vbx += mb * jx; vby += mb * jy; vbz += mb * jz; wbx += b0 * tx + b3 * ty + b4 * tz; wby += b3 * tx + b1 * ty + b5 * tz; wbz += b4 * tx + b5 * ty + b2 * tz;
          // friction (circular cone)
          rx = vbx + wby * rbz - wbz * rby - vax - way * raz + waz * ray; ry = vby + wbz * rbx - wbx * rbz - vay - waz * rax + wax * raz; rz = vbz + wbx * rby - wby * rbx - vaz - wax * ray + way * rax;
          const o1 = D[p + 11], o2 = D[p + 12]; let f1 = o1 - D[p + 8] * (rx * t1x + ry * t1y + rz * t1z), f2 = o2 - D[p + 9] * (rx * t2x + ry * t2y + rz * t2z); const lim = mu * j1, l2 = f1 * f1 + f2 * f2; if (l2 > lim * lim) { const q = lim / Math.sqrt(l2); f1 *= q; f2 *= q; } D[p + 11] = f1; D[p + 12] = f2; const e1 = f1 - o1, e2 = f2 - o2; jx = t1x * e1 + t2x * e2; jy = t1y * e1 + t2y * e2; jz = t1z * e1 + t2z * e2;
          tx = ray * jz - raz * jy; ty = raz * jx - rax * jz; tz = rax * jy - ray * jx; vax -= ma * jx; vay -= ma * jy; vaz -= ma * jz; wax -= a0 * tx + a3 * ty + a4 * tz; way -= a3 * tx + a1 * ty + a5 * tz; waz -= a4 * tx + a5 * ty + a2 * tz; tx = rby * jz - rbz * jy; ty = rbz * jx - rbx * jz; tz = rbx * jy - rby * jx; vbx += mb * jx; vby += mb * jy; vbz += mb * jz; wbx += b0 * tx + b3 * ty + b4 * tz; wby += b3 * tx + b1 * ty + b5 * tz; wbz += b4 * tx + b5 * ty + b2 * tz;
        }
        if (D[o + 11] > 0) { const x = wbx - wax, y = wby - way, z = wbz - waz, l = Math.sqrt(x * x + y * y + z * z), k0 = Math.max(a0, a1, a2) + Math.max(b0, b1, b2); if (l > 1e-9 && k0 > 0) { const j = Math.min(l / k0, D[o + 11] * D[o + CH + 10]) / l, jx = -x * j, jy = -y * j, jz = -z * j; wax -= a0 * jx + a3 * jy + a4 * jz; way -= a3 * jx + a1 * jy + a5 * jz; waz -= a4 * jx + a5 * jy + a2 * jz; wbx += b0 * jx + b3 * jy + b4 * jz; wby += b3 * jx + b1 * jy + b5 * jz; wbz += b4 * jx + b5 * jy + b2 * jz; } }
        if (ma) { v[a] = vax; v[a + 1] = vay; v[a + 2] = vaz; w[a] = wax; w[a + 1] = way; w[a + 2] = waz; } if (mb) { v[b] = vbx; v[b + 1] = vby; v[b + 2] = vbz; w[b] = wbx; w[b + 1] = wby; w[b + 2] = wbz; }
      }
    };
    const P = (o, p, jx, jy, jz, A, B) => { const a = 3 * A, b = 3 * B, ma = em[A], mb = em[B]; if (ma) { const k = 6 * A, rx = D[p], ry = D[p + 1], rz = D[p + 2], x = ry * jz - rz * jy, y = rz * jx - rx * jz, z = rx * jy - ry * jx; v[a] -= ma * jx; v[a + 1] -= ma * jy; v[a + 2] -= ma * jz; w[a] -= wI[k] * x + wI[k + 3] * y + wI[k + 4] * z; w[a + 1] -= wI[k + 3] * x + wI[k + 1] * y + wI[k + 5] * z; w[a + 2] -= wI[k + 4] * x + wI[k + 5] * y + wI[k + 2] * z; } if (mb) { const k = 6 * B, rx = D[p + 3], ry = D[p + 4], rz = D[p + 5], x = ry * jz - rz * jy, y = rz * jx - rx * jz, z = rx * jy - ry * jx; v[b] += mb * jx; v[b + 1] += mb * jy; v[b + 2] += mb * jz; w[b] += wI[k] * x + wI[k + 3] * y + wI[k + 4] * z; w[b + 1] += wI[k + 3] * x + wI[k + 1] * y + wI[k + 5] * z; w[b + 2] += wI[k + 4] * x + wI[k + 5] * y + wI[k + 2] * z; } };
    // Energy-safe warm start. Replaying last substep's impulses after a collision would create energy, so each island replays the fraction min(1, warmGain·a*),
    // where a* = -P·v / (P·M⁻¹P) minimises kinetic energy along the warm-start direction. Any fraction up to 2a* cannot add energy; a resting pile gets 1.
    const U = this.uf, W = (this._wi = this._wi && this._wi.length >= 6 * nb ? this._wi : new Float64Array(6 * nb + 600)), ib = (this._ib = this._ib && this._ib.length >= 3 * nb ? this._ib : new Float64Array(3 * nb + 300)), root = (x) => { while (U[x] !== x) { U[x] = U[U[x]]; x = U[x]; } return x; };
    for (let b = 0; b < nb; b++) U[b] = b; for (let k = 0; k < na; k++) { const A = this.body[this.cA[act[k]]], B = this.body[this.cB[act[k]]]; if (em[A] && em[B]) { const a = root(A), b = root(B); if (a < b) U[b] = a; else if (b < a) U[a] = b; } }
    const warm = () => {
      W.fill(0, 0, 6 * nb); ib.fill(0, 0, 3 * nb);
      for (let k = 0; k < na; k++) { const c = act[k], o = c * CS, A = 6 * this.body[this.cA[c]], B = 6 * this.body[this.cB[c]]; for (let i = 0, p = o + CH, n = this.cN[c]; i < n; i++, p += PS) { const j = D[p + 10], j1 = D[p + 11], j2 = D[p + 12]; if (j === 0 && j1 === 0 && j2 === 0) continue; const x = D[o] * j + D[o + 3] * j1 + D[o + 6] * j2, y = D[o + 1] * j + D[o + 4] * j1 + D[o + 7] * j2, z = D[o + 2] * j + D[o + 5] * j1 + D[o + 8] * j2, ax = D[p], ay = D[p + 1], az = D[p + 2], bx = D[p + 3], by = D[p + 4], bz = D[p + 5];
        W[A] -= x; W[A + 1] -= y; W[A + 2] -= z; W[A + 3] -= ay * z - az * y; W[A + 4] -= az * x - ax * z; W[A + 5] -= ax * y - ay * x; W[B] += x; W[B + 1] += y; W[B + 2] += z; W[B + 3] += by * z - bz * y; W[B + 4] += bz * x - bx * z; W[B + 5] += bx * y - by * x; } }
      for (let q = 0; q < aw.length; q++) { const b = aw[q], m = em[b]; if (!m) continue; const u = 6 * b, o = 3 * b, r = 3 * root(b), lx = W[u + 3], ly = W[u + 4], lz = W[u + 5], ox = wI[u] * lx + wI[u + 3] * ly + wI[u + 4] * lz, oy = wI[u + 3] * lx + wI[u + 1] * ly + wI[u + 5] * lz, oz = wI[u + 4] * lx + wI[u + 5] * ly + wI[u + 2] * lz; ib[r] += W[u] * v[o] + W[u + 1] * v[o + 1] + W[u + 2] * v[o + 2] + lx * w[o] + ly * w[o + 1] + lz * w[o + 2]; ib[r + 1] += m * (W[u] * W[u] + W[u + 1] * W[u + 1] + W[u + 2] * W[u + 2]) + lx * ox + ly * oy + lz * oz; W[u + 3] = ox; W[u + 4] = oy; W[u + 5] = oz; }
      for (let q = 0; q < aw.length; q++) { const b = aw[q], m = em[b]; if (!m) continue; const u = 6 * b, o = 3 * b, r = 3 * root(b), a = ib[r + 1] > 0 ? Math.min(1, Math.max(0, -this.warmGain * ib[r] / ib[r + 1])) : 1; v[o] += a * m * W[u]; v[o + 1] += a * m * W[u + 1]; v[o + 2] += a * m * W[u + 2]; w[o] += a * W[u + 3]; w[o + 1] += a * W[u + 4]; w[o + 2] += a * W[u + 5]; }
      for (let k = 0; k < na; k++) { const c = act[k], A = this.body[this.cA[c]], r = 3 * root(em[A] ? A : this.body[this.cB[c]]), a = ib[r + 1] > 0 ? Math.min(1, Math.max(0, -this.warmGain * ib[r] / ib[r + 1])) : 1; if (a < 1) for (let i = 0, p = c * CS + CH, n = this.cN[c]; i < n; i++, p += PS) { D[p + 10] *= a; D[p + 11] *= a; D[p + 12] *= a; } }
    };
    const g = this.gravity, ld = 1 / (1 + h * this.linearDamping), ad = 1 / (1 + h * this.angularDamping);
    // a slow fragment held by three or more neighbours loses its last rattle a little faster, so big piles can fall asleep
    const sd = 1 / (1 + h * this.settleDamping), sv = this.settleSpeed;
    for (let k = 0; k < aw.length; k++) { const b = aw[k], o = 3 * b; if (em[b] && tc[b] > 2 && Math.hypot(v[o], v[o + 1], v[o + 2]) + this.bRad[b] * Math.hypot(w[o], w[o + 1], w[o + 2]) < sv) tc[b] = -1; }
    for (let s = 0; s < nsub; s++) {
      for (let k = 0; k < aw.length; k++) { const b = aw[k]; if (!em[b]) continue; const o = 3 * b, G = this.bGrav[b]; v[o] = (v[o] + h * g[0] * G) * ld; v[o + 1] = (v[o + 1] + h * g[1] * G) * ld; v[o + 2] = (v[o + 2] + h * g[2] * G) * ld; w[o] *= ad; w[o + 1] *= ad; w[o + 2] *= ad; if (tc[b] < 0) { v[o] *= sd; v[o + 1] *= sd; v[o + 2] *= sd; w[o] *= sd; w[o + 1] *= sd; w[o + 2] *= sd; } if (w[o] * w[o] + w[o + 1] * w[o + 1] + w[o + 2] * w[o + 2] > 1) this._gyro(b, h); }
      warm();
      for (const j of J) { this._jointFrame(j); this._jointWarm(j); } for (let i = 0; i < this.jointIterations; i++) for (const j of J) this._jointSolve(j, h, jsf, true); pass(true); this._move(aw, h); for (const j of J) { this._jointFrame(j); this._jointSolve(j, h, jsf, false); } pass(false);
    }
    // restitution and hit events
    for (let k = 0; k < na; k++) { const c = act[k], o = c * CS, A = this.body[this.cA[c]], B = this.body[this.cB[c]], e = D[o + 10]; let hv = 0, hp = 0, hj = 0;
      for (let i = 0, p = o + CH; i < this.cN[c]; i++, p += PS) { const v0 = D[p + 13]; if (D[p + 14] <= 0) continue; if (-v0 > hv) { hv = -v0; hp = p; } hj += D[p + 14]; if (e > 0 && v0 < -this.restitutionSpeed) { const vn = this._vn(A, B, o, p), j0 = D[p + 10], j1 = Math.max(0, j0 - D[p + 7] * (vn + e * v0)), dj = j1 - j0; D[p + 10] = j1; if (j1 > D[p + 14]) D[p + 14] = j1; P(o, p, D[o] * dj, D[o + 1] * dj, D[o + 2] * dj, A, B); } }
      if (hv > this.hitSpeed) this._event({ type: 'hit', a: this.cA[c], b: this.cB[c], position: [this.bp[3 * A] + D[hp] - dp[3 * A], this.bp[3 * A + 1] + D[hp + 1] - dp[3 * A + 1], this.bp[3 * A + 2] + D[hp + 2] - dp[3 * A + 2]], normal: [D[o], D[o + 1], D[o + 2]], speed: hv, impulse: hj, time: this.time }); }
    for (let k = 0; k < aw.length; k++) this._update(aw[k]);
    for (const j of J) { j.force = Math.hypot(...j.J) * ih; j.torque = Math.hypot(...j.T) * ih; if (j.force > j.breakForce || j.torque > j.breakTorque) { j.live = false; this.noCollide.delete(Math.min(j.a, j.b) * 4194304 + Math.max(j.a, j.b)); this.moved[j.a] = this.moved[j.b] = 1; this._event({ type: 'joint', joint: j, position: j.wa.map((x) => x), time: this.time }); } }
    this.stats.contacts = na;
  }
  _gyro(b, h) { // one Newton step of the implicit gyroscopic torque in the body frame (Catto, GDC 2015)
    const q = this.bq, o = 4 * b, Q = [q[o], q[o + 1], q[o + 2], q[o + 3]], i = 3 * b, I = this.bI, k = 6 * b, W = this.bw, [x, y, z] = qrot([-Q[0], -Q[1], -Q[2], Q[3]], [W[i], W[i + 1], W[i + 2]]), a = I[k], c = I[k + 1], d = I[k + 2], e = I[k + 3], f = I[k + 4], g = I[k + 5], lx = a * x + e * y + f * z, ly = e * x + c * y + g * z, lz = f * x + g * y + d * z;
    const fx = h * (y * lz - z * ly), fy = h * (z * lx - x * lz), fz = h * (x * ly - y * lx); // J = I + h ([w]x I - [Iw]x)
    const j0 = a + h * (y * f - z * e), j1 = e + h * (y * g - z * c + lz), j2 = f + h * (y * d - z * g - ly), j3 = e + h * (z * a - x * f - lz), j4 = c + h * (z * e - x * g), j5 = g + h * (z * f - x * d + lx), j6 = f + h * (x * e - y * a + ly), j7 = g + h * (x * c - y * e - lx), j8 = d + h * (x * g - y * f);
    const c0 = j4 * j8 - j5 * j7, c1 = j5 * j6 - j3 * j8, c2 = j3 * j7 - j4 * j6, D = 1 / (j0 * c0 + j1 * c1 + j2 * c2), sx = D * (c0 * fx + (j2 * j7 - j1 * j8) * fy + (j1 * j5 - j2 * j4) * fz), sy = D * (c1 * fx + (j0 * j8 - j2 * j6) * fy + (j2 * j3 - j0 * j5) * fz), sz = D * (c2 * fx + (j1 * j6 - j0 * j7) * fy + (j0 * j4 - j1 * j3) * fz), r = qrot(Q, [x - sx, y - sy, z - sz]); W[i] = r[0]; W[i + 1] = r[1]; W[i + 2] = r[2];
  }
  _move(aw, h) {
    const v = this.bv, w = this.bw, p = this.bp, q = this.bq, dp = this.dp, da = this.da, ms = this.maxSpin, mv = this.maxSpeed;
    for (let k = 0; k < aw.length; k++) { const b = aw[k], o = 3 * b, u = 4 * b; let s = Math.sqrt(w[o] * w[o] + w[o + 1] * w[o + 1] + w[o + 2] * w[o + 2]); if (s > ms) { s = ms / s; w[o] *= s; w[o + 1] *= s; w[o + 2] *= s; } s = Math.sqrt(v[o] * v[o] + v[o + 1] * v[o + 1] + v[o + 2] * v[o + 2]); if (s > mv) { s = mv / s; v[o] *= s; v[o + 1] *= s; v[o + 2] *= s; }
      const dx = v[o] * h, dy = v[o + 1] * h, dz = v[o + 2] * h, ax = w[o] * h, ay = w[o + 1] * h, az = w[o + 2] * h; p[o] += dx; p[o + 1] += dy; p[o + 2] += dz; dp[o] += dx; dp[o + 1] += dy; dp[o + 2] += dz; da[o] += ax; da[o + 1] += ay; da[o + 2] += az;
      const x = q[u], y = q[u + 1], z = q[u + 2], e = q[u + 3], hx = ax / 2, hy = ay / 2, hz = az / 2; let nx = x + hx * e + hy * z - hz * y, ny = y - hx * z + hy * e + hz * x, nz = z + hx * y - hy * x + hz * e, nw = e - hx * x - hy * y - hz * z; const l = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw); q[u] = nx * l; q[u + 1] = ny * l; q[u + 2] = nz * l; q[u + 3] = nw * l; }
  }

  /* ---------------------------------------------------------------- joints */
  _jointPrep(j) { const A = this.body[j.a], B = this.body[j.b], q = (i, l) => { const r = qrot(this.pq.subarray(4 * i, 4 * i + 4), l); return [r[0] + this.pp[3 * i], r[1] + this.pp[3 * i + 1], r[2] + this.pp[3 * i + 2]]; }, a = q(j.a, j.la), b = q(j.b, j.lb), s = (x, k) => [x[0] - this.bp[3 * k], x[1] - this.bp[3 * k + 1], x[2] - this.bp[3 * k + 2]]; j.A = A; j.B = B; j.wa = a; j.ra = s(a, A); j.rb = s(b, B); j.ba = qrot(conj(this.bq.subarray(4 * A, 4 * A + 4)), j.ra); j.bb = qrot(conj(this.bq.subarray(4 * B, 4 * B + 4)), j.rb);
    if (j.type === 'weld' || j.type === 'hinge') { const d = qmul(this.pq.subarray(4 * j.b, 4 * j.b + 4), conj(qmul(this.pq.subarray(4 * j.a, 4 * j.a + 4), j.rel))), k = d[3] < 0 ? -2 : 2; j.e0 = [d[0] * k, d[1] * k, d[2] * k]; if (j.type === 'hinge') { j.ax = qrot(this.pq.subarray(4 * j.a, 4 * j.a + 4), j.axis); const bx = qrot(this.pq.subarray(4 * j.b, 4 * j.b + 4), qrot(conj(j.rel), j.axis)); j.e0 = [bx[2] * j.ax[1] - bx[1] * j.ax[2], bx[0] * j.ax[2] - bx[2] * j.ax[0], bx[1] * j.ax[0] - bx[0] * j.ax[1]]; } } }
  _jimp(j, J, T) { for (const [b, r, s] of [[j.A, j.ra, -1], [j.B, j.rb, 1]]) { const m = this.em[b]; if (!m) continue; const o = 3 * b, k = 6 * b, I = this.wIi, x = s * (r[1] * J[2] - r[2] * J[1] + T[0]), y = s * (r[2] * J[0] - r[0] * J[2] + T[1]), z = s * (r[0] * J[1] - r[1] * J[0] + T[2]); this.bv[o] += s * m * J[0]; this.bv[o + 1] += s * m * J[1]; this.bv[o + 2] += s * m * J[2]; this.bw[o] += I[k] * x + I[k + 3] * y + I[k + 4] * z; this.bw[o + 1] += I[k + 3] * x + I[k + 1] * y + I[k + 5] * z; this.bw[o + 2] += I[k + 4] * x + I[k + 5] * y + I[k + 2] * z; } }
  /** Per substep: lever arms and inertia follow the bodies, so fast chains do not stretch. */
  _jointFrame(j) { const { A, B } = j; j.ra = qrot(this.bq.subarray(4 * A, 4 * A + 4), j.ba); j.rb = qrot(this.bq.subarray(4 * B, 4 * B + 4), j.bb); if (this.em[A]) this._inertia(A); if (this.em[B]) this._inertia(B); }
  _jointWarm(j) { this._jimp(j, j.J, j.T); }
  _jointSolve(j, h, [br, ms, is], bias) {
    const { A, B, ra, rb } = j, v = this.bv, w = this.bw, a = 3 * A, b = 3 * B, X = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]], sub = (o) => [this.da[o], this.da[o + 1], this.da[o + 2]], I = this.wIi, m = this.em[A] + this.em[B], sI = [0, 0, 0, 0, 0, 0]; for (let k = 0; k < 6; k++) sI[k] = (this.em[A] ? I[6 * A + k] : 0) + (this.em[B] ? I[6 * B + k] : 0);
    const solve = (K, r) => { const S = invSym(K); return [S[0] * r[0] + S[3] * r[1] + S[4] * r[2], S[3] * r[0] + S[1] * r[1] + S[5] * r[2], S[4] * r[0] + S[5] * r[1] + S[2] * r[2]]; }, bk = bias ? br : 0, mk = bias ? ms : 1, ik = bias ? is : 0;
    if (j.type === 'weld' || j.type === 'hinge') { const qa = sub(a), qb = sub(b); let r = [0, 1, 2].map((k) => w[b + k] - w[a + k] + bk * (j.e0[k] + qb[k] - qa[k])); if (j.type === 'hinge') { const n = j.ax, d = r[0] * n[0] + r[1] * n[1] + r[2] * n[2]; r = r.map((x, k) => x - d * n[k]); } let T = solve(sI, r); if (j.type === 'hinge') { const n = j.ax, d = T[0] * n[0] + T[1] * n[1] + T[2] * n[2]; T = T.map((x, k) => x - d * n[k]); } T = T.map((x, k) => -mk * x - ik * j.T[k]); for (let k = 0; k < 3; k++) j.T[k] += T[k]; this._jimp(j, [0, 0, 0], T); }
    const c = [0, 1, 2].map((k) => this.bp[b + k] + rb[k] - this.bp[a + k] - ra[k]), wa = X([w[a], w[a + 1], w[a + 2]], ra), wb = X([w[b], w[b + 1], w[b + 2]], rb), rv = [0, 1, 2].map((k) => v[b + k] + wb[k] - v[a + k] - wa[k]);
    const K = [m, m, m, 0, 0, 0]; for (const [q, r] of [[A, ra], [B, rb]]) if (this.em[q]) { const k = 6 * q, [x, y, z] = r, a0 = I[k], a1 = I[k + 1], a2 = I[k + 2], a3 = I[k + 3], a4 = I[k + 4], a5 = I[k + 5]; K[0] += z * z * a1 - 2 * y * z * a5 + y * y * a2; K[1] += z * z * a0 - 2 * x * z * a4 + x * x * a2; K[2] += y * y * a0 - 2 * x * y * a3 + x * x * a1; K[3] += -z * z * a3 + y * z * a4 + x * z * a5 - x * y * a2; K[4] += y * z * a3 - y * y * a4 - x * z * a1 + x * y * a5; K[5] += -y * z * a0 + x * z * a3 + x * y * a4 - x * x * a5; }
    if (j.type === 'distance') { const l = Math.hypot(...c) || 1e-9, n = c.map((x) => x / l), km = 1 / (n[0] * (K[0] * n[0] + 2 * K[3] * n[1] + 2 * K[4] * n[2]) + n[1] * (K[1] * n[1] + 2 * K[5] * n[2]) + n[2] * n[2] * K[2]), vn = rv[0] * n[0] + rv[1] * n[1] + rv[2] * n[2], j0 = j.J[0] * n[0] + j.J[1] * n[1] + j.J[2] * n[2], rigid = j.min === j.max, low = l < j.min, C = low || rigid ? l - j.min : l - j.max; let d = !low && !rigid && C < 0 ? -km * (vn + C / h) : -mk * km * (vn + bk * C) - ik * j0; if (!rigid) d = (low ? Math.max(0, j0 + d) : Math.min(0, j0 + d)) - j0; const J = n.map((x) => x * d); j.J = n.map((x) => x * (j0 + d)); this._jimp(j, J, [0, 0, 0]); return; }
    const s = solve(K, rv.map((x, k) => x + bk * c[k])).map((x, k) => -mk * x - ik * j.J[k]); for (let k = 0; k < 3; k++) j.J[k] += s[k]; this._jimp(j, s, [0, 0, 0]);
  }

  /* ---------------------------------------------------------------- sleeping */
  _sleepStep(h) {
    if (!this.sleep) return; const nb = this.nb, lim = this.sleepSpeed * this.sleepTime, U = this.uf, find = (x) => { while (U[x] !== x) { U[x] = U[U[x]]; x = U[x]; } return x; }; for (let b = 0; b < nb; b++) U[b] = b;
    const join = (A, B) => { if (this.bType[A] !== DYNAMIC || this.bType[B] !== DYNAMIC || !this.awake[A] || !this.awake[B]) return; const a = find(A), b = find(B); if (a !== b) { if (a < b) U[b] = a; else U[a] = b; } };
    for (let c = 0; c < this.nc; c++) if (this.cN[c]) join(this.body[this.cA[c]], this.body[this.cB[c]]); for (const j of this.joints) if (j.live) join(this.body[j.a], this.body[j.b]);
    const mn = (this._mn ||= new Map()); mn.clear(); for (let b = 0; b < nb; b++) { if (!this.awake[b] || this.bType[b] !== DYNAMIC) continue; // a body is at rest when it has stayed within sleepSpeed*sleepTime of a reference pose for sleepTime (robust against micro-vibration)
      const o = 3 * b, q = 4 * b, u = 7 * b, X = this.bp, Q = this.bq, R = this.ref, sg = R[u + 3] * Q[q] + R[u + 4] * Q[q + 1] + R[u + 5] * Q[q + 2] + R[u + 6] * Q[q + 3] < 0 ? -1 : 1, s = Math.hypot(X[o] - R[u], X[o + 1] - R[u + 1], X[o + 2] - R[u + 2]) + 2 * this.bRad[b] * Math.hypot(Q[q] - sg * R[u + 3], Q[q + 1] - sg * R[u + 4], Q[q + 2] - sg * R[u + 5], Q[q + 3] - sg * R[u + 6]); if (s > lim || this.sleepT[b] === 0) { this.sleepT[b] = s > lim ? 0 : h; for (let k = 0; k < 3; k++) R[u + k] = X[o + k]; for (let k = 0; k < 4; k++) R[u + 3 + k] = Q[q + k]; if (s > lim) this.sleepT[b] = h * 0.5; } else this.sleepT[b] += h; const r = find(b), m = mn.get(r); if (m === undefined || this.sleepT[b] < m) mn.set(r, this.sleepT[b]); }
    let lists = null; for (let b = 0; b < nb; b++) { if (!this.awake[b] || this.bType[b] !== DYNAMIC) continue; const r = find(b); if (mn.get(r) < this.sleepTime) continue; lists ||= new Map(); let L = lists.get(r); if (!L) { L = { id: this.nextIsland++, l: [] }; lists.set(r, L); this.islands.set(L.id, L.l); } L.l.push(b); }
    if (lists) for (const L of lists.values()) for (const b of L.l) { this.awake[b] = 0; this.island[b] = L.id; this.bv.fill(0, 3 * b, 3 * b + 3); this.bw.fill(0, 3 * b, 3 * b + 3); }
  }

  /* ---------------------------------------------------------------- output */
  /** Interpolated transforms, 8 floats per piece: pos.xyz, age (seconds since the piece came loose; -1 = bonded, intact; -2 = bonded, at least one bond broken) | quat.xyzw. */
  writeTransforms(out, alpha = this.alpha) {
    const n = this.np, p = this.pp, q = this.pq, p0 = this.pp0, q0 = this.pq0, t = this.time - this.dt * (1 - alpha);
    for (let i = 0; i < n; i++) { const o = 8 * i, a = 3 * i, b = 4 * i; for (let k = 0; k < 3; k++) out[o + k] = p0[a + k] + (p[a + k] - p0[a + k]) * alpha; out[o + 3] = this.freeAt[i] < 0 ? -1 - this.cracked[i] : Math.max(0, t - this.freeAt[i]); const s = q0[b] * q[b] + q0[b + 1] * q[b + 1] + q0[b + 2] * q[b + 2] + q0[b + 3] * q[b + 3] < 0 ? -1 : 1; let x = q0[b] + (s * q[b] - q0[b]) * alpha, y = q0[b + 1] + (s * q[b + 1] - q0[b + 1]) * alpha, z = q0[b + 2] + (s * q[b + 2] - q0[b + 2]) * alpha, w = q0[b + 3] + (s * q[b + 3] - q0[b + 3]) * alpha; const l = 1 / Math.sqrt(x * x + y * y + z * z + w * w); out[o + 4] = x * l; out[o + 5] = y * l; out[o + 6] = z * l; out[o + 7] = w * l; }
    return out;
  }
  /** FNV hash of all transforms: equal hashes = identical simulations. */
  hash() { let h = 2166136261; const u = new Uint32Array(this.pp.buffer, 0, 6 * this.np), r = new Uint32Array(this.pq.buffer, 0, 8 * this.np); for (const x of u) h = Math.imul(h ^ x, 16777619); for (const x of r) h = Math.imul(h ^ x, 16777619); return (h >>> 0).toString(16); }
}
const OLD = new Float64Array(48);
