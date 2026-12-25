/**
 * assembly.js — two rigid-body films of a broken object, computed ahead of time and played back at any speed.
 *   recordShatter()   real physics (lib/rigid): the sherds burst, fall, skid and settle, then the floor shivers and calms down. Played backwards,
 *                     the debris trembles, gathers itself and leaps off the ground.
 *   recordAssembly()  guided physics: every sherd is a rigid body pulled by a damped spring towards a moving goal (cloud, orbit, approach, slot).
 *                     The bodies lag, overshoot, bump and settle; the last step locks them exactly.
 *   flowTimes()       when molten metal reaches each node of the crack network (shortest path over time).
 * No GPU, no rendering. A track stores position + quaternion per sherd and frame; rest pose = (centre, identity).
 */
import { World, hullOf } from '../../lib/rigid/index.js';
import { V, Q, rng as makeRng, clamp, ease, sstep } from '../../core/math.js';

export class Track {
  constructor(n, rate, frames) { this.n = n; this.rate = rate; this.frames = frames; this.data = new Float32Array(n * 8 * frames); this.duration = (frames - 1) / rate; }
  put(f, i, p, q) { this.data.set([p[0], p[1], p[2], 0, q[0], q[1], q[2], q[3]], (f * this.n + i) * 8); }
  /** Pose of every sherd at time t (seconds) into out: vec4 position, vec4 quaternion. */
  sample(t, out) {
    const x = clamp(t * this.rate, 0, this.frames - 1), f = Math.min(this.frames - 2, Math.floor(x)), k = x - f, D = this.data, m = this.n * 8, a = f * m, b = a + m;
    for (let o = 0; o < m; o += 8) { for (let j = 0; j < 3; j++) out[o + j] = D[a + o + j] + (D[b + o + j] - D[a + o + j]) * k; let s = 0, l = 0; for (let j = 4; j < 8; j++) s += D[a + o + j] * D[b + o + j]; s = s < 0 ? -1 : 1; for (let j = 4; j < 8; j++) { out[o + j] = D[a + o + j] * (1 - k) + s * D[b + o + j] * k; l += out[o + j] ** 2; } l = 1 / Math.sqrt(l); for (let j = 4; j < 8; j++) out[o + j] *= l; } return out;
  }
}

/** Forward simulation. burst: outward speed, lift: upward speed, shiver: strength of the floor vibration that follows, all m/s. */
export function recordShatter(sherds, { seed = 1, rate = 240, settle = 2.6, shiver = 0.16, shiverTime = 1.9, burst = 1.1, lift = 1.7, height = 0.66 } = {}) {
  const rnd = makeRng(seed), w = new World({ dt: 1 / rate, substeps: 3, friction: 0.38, restitution: 0.28, contactHertz: 60, sleep: false, linearDamping: 0.05, angularDamping: 0.25, pushSpeed: 0.6 }); w.addGround({ friction: 0.4 });
  const shift = [], ids = sherds.map((s) => { const c = s.center, solid = hullOf(extremes(s.points)), r = Math.hypot(c[0], c[2]) + 0.02, out = [c[0] / r, 0, c[2] / r], h = c[1] / height, k = 0.45 + 0.9 * rnd(), v = [out[0] * burst * k + 0.35 * (rnd() - 0.5), lift * (0.25 + 0.75 * h) * (0.5 + rnd()), out[2] * burst * k + 0.35 * (rnd() - 0.5)], spin = V.mul(rnd.sphere(), 2 + 7 * rnd());
    const id = w.addSolid(solid, { position: [0, 0.004, 0], velocity: v, spin }); shift.push(V.sub(c, w.position(id))); return id; }), frames = Math.round((settle + shiverTime) * rate) + 1, T = new Track(sherds.length, rate, frames);
  for (let f = 0; f < frames; f++) {
    ids.forEach((id, i) => { const q = w.rotation(id); T.put(f, i, V.add(w.position(id), Q.rot(q, shift[i])), q); });
    const t = f / rate - settle; if (t > 0) { const a = shiver * (1 - t / shiverTime) ** 1.6; if (a > 0.004) for (const id of ids) if (rnd() < 0.055 && w.position(id)[1] < 0.06) { const v = w.velocity(id), s = w.spin(id), n = rnd.sphere(); w.setVelocity(id, [v[0] + 0.25 * a * n[0], v[1] + a * (0.4 + rnd()), v[2] + 0.25 * a * n[2]], [s[0] + 9 * a * n[1], s[1] + 4 * a * n[0], s[2] + 9 * a * n[2]]); } } w.step();
  }
  return T;
}
/** A few support points of a cloud: enough for a collision hull. */
function extremes(pts) { const S = new Set(); for (let i = 0; i < 22; i++) { const z = 1 - 2 * (i + 0.5) / 22, a = i * 2.39996, r = Math.sqrt(1 - z * z), d = [r * Math.cos(a), z, r * Math.sin(a)]; let b = 0, m = -1e9; pts.forEach((p, k) => { const x = V.dot(p, d); if (x > m) { m = x; b = k; } }); S.add(b); } return [...S].map((i) => pts[i]); }

const rotY = (a) => [0, Math.sin(a / 2), 0, Math.cos(a / 2)], wrapPi = (a) => a - Math.PI * 2 * Math.round(a / (Math.PI * 2));
/** Goal of one particle or sherd: hangs in a slow whirl, spirals in, hovers in front of its slot, slides home along the wall normal. */
export function goalPose(g, t, whirl) {
  const u = clamp((t - (g.lock - g.travel)) / g.travel), k = ease.inOut(clamp(u / 0.86)), slot = sstep(0.8, 1, u), hold = 1 - k, turn = hold * g.swing + whirl(t) * g.speed * (1 - ease.inOut(clamp(u / 0.8)));
  const r = g.r0 + (g.r - g.r0) * k + g.gap * k * (1 - slot) * 4 * (0.35 + 0.65 * (1 - k * 0.9)), a = g.a + turn, y = g.y0 + (g.y - g.y0) * k + hold * 0.012 * Math.sin(t * 1.3 + g.phase) - (1 - slot) * k * g.gap * g.ny * 0.6;
  return { p: [r * Math.sin(a), y, r * Math.cos(a)], a: turn, spin: hold ** 0.8 * (g.tumble + 0.35 * t * g.speed) + g.error * (1 - sstep(0.93, 1.0, u)) * k };
}

/**
 * schedule: { first, span, last (index of the final sherd), travel, spread, whirl(t) -> radians }. locked: predicate of sherds that are home from the start.
 * Returns { track, lock[] (seconds at which each sherd is seated), goals }.
 */
export function recordAssembly(sherds, { seed = 1, rate = 240, duration = 8, first = 1.7, span = 3.2, travel = 2.3, spread = 1, last = -1, lastGap = 0.35, whirl = (t) => t * 0.5, locked = () => false, height = 0.66 } = {}) {
  const rnd = makeRng(seed), n = sherds.length, order = sherds.map((s, i) => [s.center[1] / height + 0.34 * (rnd() - 0.5) + (i === last ? 9 : 0), i]).sort((a, b) => a[0] - b[0]).map((x) => x[1]), lock = new Array(n);
  order.forEach((i, k) => (lock[i] = i === last ? first + span + lastGap : first + span * (k / (n - 1)) ** 0.92)); sherds.forEach((s, i) => { if (locked(i)) lock[i] = -1e3; });
  const G = sherds.map((s, i) => { const c = s.center, r = Math.hypot(c[0], c[2]), e = rnd(), big = Math.sqrt(s.area) / 0.07; return { lock: lock[i], travel: travel * (0.85 + 0.35 * rnd()), a: Math.atan2(c[0], c[2]), r, y: c[1], ny: s.normal[1], r0: spread * (0.13 + r * 1.35 + 0.42 * rnd() ** 1.5), y0: 0.07 + c[1] * (1 + 0.42 * spread) + spread * 0.26 * (rnd() - 0.3), swing: (i === last ? 0.9 : 1.2 + 1.8 * rnd()), speed: 0.75 + 0.5 * rnd(), gap: 0.03 + 0.02 * rnd(), phase: 6.28 * rnd(), tumble: (i === last ? 1.3 : (rnd() < 0.5 ? -1 : 1) * (0.7 + 2.0 * rnd()) / Math.max(0.7, big)), axis: rnd.sphere(), error: e < 0.14 ? 0.3 * (rnd() < 0.5 ? -1 : 1) : 0.05 * (rnd() - 0.5), n: s.normal }; });
  const pose = (i, t) => { const g = G[i], o = goalPose(g, t, whirl); const align = g.error && t > g.lock - g.travel * 0.5 ? g.n : null; const tilt = align ? Q.mul(Q.axis(g.axis, Math.max(0, 1 - sstep(g.lock - g.travel * 0.5, g.lock - g.travel * 0.12, t)) * o.spin), Q.axis(g.n, g.error * (1 - sstep(g.lock - 0.32, g.lock - 0.05, t)))) : Q.axis(g.axis, o.spin); return { p: o.p, q: Q.mul(rotY(o.a), tilt) }; };
  const x = G.map((g, i) => pose(i, 0).p), v = G.map(() => [0, 0, 0]), q = G.map((g, i) => pose(i, 0).q), w = G.map(() => [0, 0, 0]), h = 1 / rate, frames = Math.round(duration * rate) + 1, T = new Track(n, rate, frames), seated = lock.map((t) => t < 0), push = G.map(() => [0, 0, 0]);
  const beside = sherds.map((s, i) => sherds.flatMap((o, j) => (j !== i && V.dist(o.center, s.center) < 0.75 * (o.radius + s.radius) ? [j] : [])));
  for (let f = 0; f < frames; f++) {
    const t = f * h; for (let i = 0; i < n; i++) T.put(f, i, x[i], q[i]);
    if (f % 2 === 0) { for (const p of push) p.fill(0); for (let i = 0; i < n; i++) { if (t > lock[i] - 0.45) continue; for (let j = 0; j < i; j++) { if (t > lock[j] - 0.45) continue; const d = V.sub(x[i], x[j]), l = V.len(d), m = 0.62 * (sherds[i].radius + sherds[j].radius); if (l < m && l > 1e-6) { const k = 14 * (m - l) / l; for (let c = 0; c < 3; c++) { push[i][c] += k * d[c]; push[j][c] -= k * d[c]; } } } } }
    for (let i = 0; i < n; i++) {
      const g = pose(i, t), near = sstep(lock[i] - 0.5, lock[i], t), om = 8 + 34 * near, ze = 0.62 + 0.18 * near, a = V.sub(V.mul(V.sub(g.p, x[i]), om * om), V.mul(v[i], 2 * ze * om));
      let dq = Q.mul(g.q, [-q[i][0], -q[i][1], -q[i][2], q[i][3]]); if (dq[3] < 0) dq = dq.map((k) => -k); const s = Math.hypot(dq[0], dq[1], dq[2]), an = s > 1e-9 ? 2 * Math.atan2(s, dq[3]) / s : 2, al = V.sub(V.mul([dq[0], dq[1], dq[2]], an * om * om), V.mul(w[i], 2 * ze * om));
      v[i] = V.mad(V.mad(v[i], a, h), push[i], h * (1 - near)); w[i] = V.mad(w[i], al, h); x[i] = V.mad(x[i], v[i], h); const wl = V.len(w[i]); if (wl > 1e-9) { const r = Q.mul(Q.axis(w[i], wl * h), q[i]), l = Math.hypot(...r); q[i] = r.map((k) => k / l); }
      if (!seated[i] && t >= lock[i]) { seated[i] = true; for (const j of beside[i]) if (seated[j]) { v[j] = V.mad(v[j], G[i].n, -0.02); w[j] = V.mad(w[j], G[i].axis, 0.12); } } // the knock travels into the neighbours
      if (t > lock[i] + 0.22) { const k = 0.06; x[i] = V.lerp(x[i], sherds[i].center, k); if (q[i][3] < 0) q[i] = q[i].map((c) => -c); q[i] = V.norm([q[i][0] * (1 - k), q[i][1] * (1 - k), q[i][2] * (1 - k), q[i][3]]); }
    }
  }
  return { track: T, lock, goals: G, order };
}

/** Arrival time of the metal at every crack node: it enters where `source(node, index)` says so, waits for both sherds, and runs at `speed` m/s. */
export function flowTimes({ nodes, chains, links }, lock, { speed = 0.35, wait = 0.06, source = () => true, sourceDelay = 0.45, jitter = 0.35 } = {}) {
  const n = nodes.length, adj = Array.from({ length: n }, () => []), ready = nodes.map((k) => Math.max(...k.sherds.map((s) => lock[s])) + wait), add = (a, b, d) => { adj[a].push([b, d]); adj[b].push([a, d]); };
  for (const c of chains) for (let i = c.first + 1; i < c.first + c.count; i++) add(i, i - 1, nodes[i].d - nodes[i - 1].d); for (const [a, b, d] of links) add(a, b, d);
  const T = new Float32Array(n).fill(1e6), heap = [], up = (i) => { while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } }, push = (t, i) => { heap.push([t, i]); up(heap.length - 1); }, pop = () => { const r = heap[0], l = heap.pop(); if (heap.length) { heap[0] = l; let i = 0; for (;;) { let c = 2 * i + 1; if (c >= heap.length) break; if (c + 1 < heap.length && heap[c + 1][0] < heap[c][0]) c++; if (heap[i][0] <= heap[c][0]) break; [heap[i], heap[c]] = [heap[c], heap[i]]; i = c; } } return r; };
  chains.forEach((c, k) => { let b = c.first; for (let i = c.first; i < c.first + c.count; i++) if (ready[i] < ready[b]) b = i; if (source(nodes[b], k)) push(ready[b] + sourceDelay * (0.6 + 0.8 * ((k * 0.618) % 1)), b); });
  while (heap.length) { const [t, i] = pop(); if (t >= T[i]) continue; T[i] = t; for (const [j, d] of adj[i]) { const e = Math.max(t + d / (speed * (1 + jitter * Math.sin(i * 0.07) * 0.8)), ready[j]); if (e < T[j]) push(e, j); } }
  for (let i = 0; i < n; i++) if (T[i] > 1e5) T[i] = ready[i] + 0.6; return T;
}
