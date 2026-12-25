/**
 * lib/xpbd/model.js: CPU side description of everything the solver simulates.
 * Bodies (cloth, mesh, strands, tetra, lattice) add particles, triangles and constraints; `Solver` turns the result into GPU buffers.
 * SI units: metres, kilograms, seconds, newtons.
 */
export const LAYER = { volume: 0, bend: 10, shear: 20, tether: 30, stretch: 40 }; // solve order inside a substep: low first, the last one is satisfied best
const NONE = 0xffffffff, sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], len = (a) => Math.hypot(a[0], a[1], a[2]);
const inv = (k) => (k === Infinity ? 0 : 1 / k);
/** Signed dihedral angle of the hinge a-b with opposite vertices c, d. Zero when flat. Same convention as the GPU kernel. */
export function dihedral(a, b, c, d) { const e = sub(b, a), n1 = cross(sub(c, a), sub(c, b)), n2 = cross(sub(d, b), sub(d, a)), l1 = len(n1), l2 = len(n2), le = len(e); if (l1 * l2 * le < 1e-30) return 0; return Math.atan2(dot(cross(n1, n2), e) / (l1 * l2 * le), dot(n1, n2) / (l1 * l2)); }

/** Largest bending stiffness (N m) one sweep per sub-step can resolve; stiffer requests behave like this value. Raise it with a larger stride, coarser spacing or smaller sub-step. */
export const resolvedBending = (density, spacing, substep, stride = 1) => (density * spacing ** 4 * stride ** 4) / (6 * substep * substep);

const BODY = { thickness: 0.002, friction: 0.3, damping: 0.05, drag: 1.2, selfThickness: 0, selfFriction: 0.2, dragArea: 0, settle: 0, tangentDrag: 0.02, smooth: 0 };
const MAT = { flags: 0, scale: 1, damping: 0, compress: 1, creep: 0, maxPlastic: 1e9, hardening: 0, yield: 0 };

export class Model {
  constructor() { this.count = 0; this.pos = []; this.rest = []; this.w = []; this.uv = []; this.bodyOf = []; this.tris = []; this.triCount = 0; this.bodies = []; this.materials = []; this.groups = []; this.pins = []; this.tears = []; }

  _body(name, o) { const b = { id: this.bodies.length, name, first: this.count, count: 0, firstIndex: this.triCount * 3, indexCount: 0, materials: {}, params: {} }; for (const k in BODY) b.params[k] = o[k] ?? BODY[k]; if (this.bodies.length >= 16) throw new Error('xpbd: at most 16 bodies'); this.bodies.push(b); return b; }
  /** Register a constraint material; returns its id for `solver.setMaterial`. */
  material(o = {}) { if (this.materials.length >= 48) throw new Error('xpbd: at most 48 materials'); this.materials.push({ ...MAT, ...o }); return this.materials.length - 1; }
  _particles(b, pos, rest, w, uv) { const n = pos.length / 3; this.pos.push(pos); this.rest.push(rest || pos); this.w.push(w); this.uv.push(uv || new Float32Array(n * 2)); this.bodyOf.push([b.id, n]); this.count += n; b.count += n; }
  _tris(b, idx) { this.tris.push(idx); this.triCount += idx.length / 3; b.indexCount += idx.length; }

  /** Pin particles (global indices). Returns the slot of the first one inside the pin target array. */
  pin(indices) { const s = this.pins.length; for (const i of indices) this.pins.push(i); return s; }
  /**
   * Raw distance constraints. `pairs` Uint32Array [a,b,...] of global particle indices, `rest`/`alpha` scalars or arrays (alpha = compliance, m/N).
   * unilateral: only resists |x| > rest (a tether / rope).
   */
  distance(pairs, { rest, alpha = 0, material, layer = LAYER.stretch, unilateral = false, yieldStrain = 0, ref, ...mat } = {}) {
    const m = material ?? this.material({ ...mat, flags: unilateral ? 1 : 0, yield: yieldStrain }); this.groups.push({ type: 'dist', layer, n: pairs.length / 2, v: pairs, rest, alpha, mat: m, ref }); return m;
  }
  /** Raw bending. `quads` [a,b,c,d]: hinge a-b with opposite c,d (dihedral, alpha in 1/(N m)); or d = 0xffffffff: linear three point a-b-c (alpha in m/N). */
  bend(quads, { rest = 0, alpha = 0, yieldAngle = 0, material, layer = LAYER.bend, ref, ...mat } = {}) { const m = material ?? this.material(mat); this.groups.push({ type: 'bend', layer, n: quads.length / 4, v: quads, rest, alpha, yld: yieldAngle, mat: m, ref }); return m; }
  /** Raw tetra volume constraints. `rest` = signed volume. */
  volume(quads, { rest, alpha = 0, material, layer = LAYER.volume, ...mat } = {}) { const m = material ?? this.material(mat); this.groups.push({ type: 'vol', layer, n: quads.length / 4, v: quads, rest, alpha, mat: m }); return m; }

  /** Structured constraints on any (nu x nv) lattice of particles: stretch, shear, long tethers, multi-stride bending. Used by cloth(), usable on parts of a mesh. */
  gridConstraints({ nu, nv, index, restAt, wrapU = false, stretch = true, stretchStiffness = Infinity, shearStiffness = 40, bendStiffness = 1e-5, bending = 'isometric', bendStrides = [1], tethers = [4, 16], struts = [], strutStiffness = Infinity, strutYield = 0.01, strutCreep = 0.2, maxStrutPlastic = 0.9, materials = {}, stretchDamping = 0, shearDamping = 0, bendDamping = 0, compress = 1, yieldStrain = 0, stretchCreep = 1, maxStretchPlastic = 0.2, yieldCurvature = 0, bendCreep = 1, maxBendPlastic = 3, hardening = 0, naturalBend = 1 }) {
    const D = (a, b) => { const p = restAt(a), q = restAt(b); return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); }, U = (i) => (wrapU ? ((i % nu) + nu) % nu : i), eu = wrapU ? nu : nu - 1;
    const pairs = (di, dj, flip) => { const p = [], r = []; for (let j = 0; j + dj < nv; j++) for (let i = 0; i < (wrapU ? nu : nu - di); i++) { const a = flip ? index(U(i + di), j) : index(i, j), b = flip ? index(i, j + dj) : index(U(i + di), j + dj); p.push(a, b); r.push(D(a, b)); } return [p, r]; };
    const join = (l) => [Uint32Array.from(l.flatMap ? [].concat(...l.map((x) => x[0])) : []), Float32Array.from([].concat(...l.map((x) => x[1])))];
    if (stretch) { const [p, r] = join([pairs(1, 0), pairs(0, 1)]); materials.stretch = this.distance(p, { rest: r, alpha: inv(stretchStiffness), damping: stretchDamping, compress, yieldStrain, creep: stretchCreep, maxPlastic: maxStretchPlastic });
      if (shearStiffness > 0) { const [p2, r2] = join([pairs(1, 1), pairs(1, 1, true)]); materials.shear = this.distance(p2, { rest: r2, alpha: inv(shearStiffness), layer: LAYER.shear, damping: shearDamping, yieldStrain, creep: stretchCreep, maxPlastic: maxStretchPlastic }); } }
    // Tethers: |x_i - x_{i+s}| can never exceed the material length between them. They carry tension s times further per solve.
    (tethers || []).forEach((s) => { const p = [], r = [];
      for (let j = 0; j < nv; j++) { if (wrapU ? s >= nu / 2 + 1 : s >= nu) break; const L = new Float64Array(nu + s + 1); for (let i = 0; i < nu + s; i++) { if (!wrapU && i >= nu - 1) break; L[i + 1] = L[i] + D(index(U(i), j), index(U(i + 1), j)); } for (let i = 0; i < (wrapU ? nu : nu - s); i++) { p.push(index(i, j), index(U(i + s), j)); r.push(L[i + s] - L[i]); } }
      for (let i = 0; i < nu; i++) { if (s >= nv) break; const L = new Float64Array(nv); for (let j = 0; j + 1 < nv; j++) L[j + 1] = L[j] + D(index(i, j), index(i, j + 1)); for (let j = 0; j + s < nv; j++) { p.push(index(i, j), index(i, j + s)); r.push(L[j + s] - L[j]); } }
      if (p.length) materials['tether' + s] = this.distance(Uint32Array.from(p), { rest: Float32Array.from(r), unilateral: true, layer: LAYER.tether + 9 - Math.min(9, Math.log2(s)), yieldStrain, creep: stretchCreep, maxPlastic: maxStretchPlastic }); });
    // Struts: two-sided chords over s cells (rows, columns, diagonals). They give a thin shell its in-plane stiffness, so it buckles instead of compressing, and yield into sharp creases.
    struts.forEach((s) => { const [p, r] = join([pairs(s, 0), pairs(0, s), pairs(s, s), pairs(s, s, true)]); materials['strut' + s] = this.distance(p, { rest: r, alpha: inv(strutStiffness), layer: LAYER.shear + 5, yieldStrain: strutYield, creep: strutCreep, maxPlastic: maxStrutPlastic }); });
    if (bendStiffness > 0) bendStrides.forEach((s) => { const q = [], r = [], al = [], yl = [], B = bendStiffness / bendStrides.length;
      const line = (i, j, du, dv) => { const a = index(U(i - du * s), j - dv * s), b = index(U(i), j), c = index(U(i + du * s), j + dv * s);
        if (bending === 'isometric') { const h = (D(a, b) + D(b, c)) / (2 * s); q.push(a, b, c, NONE); const pa = restAt(a), pb = restAt(b), pc = restAt(c); r.push(naturalBend * Math.hypot(...[0, 1, 2].map((k) => (pa[k] + pc[k]) / 2 - pb[k]))); al.push((s ** 4 * h * h) / (4 * B)); yl.push(0); }
        else { let ei = i + dv * s, ej = j + du * s; if (!wrapU && ei >= nu) ei = i - dv * s; if (ej >= nv) ej = j - du * s; if ((!wrapU && ei < 0) || ej < 0) return; const e = index(U(ei), ej); if (new Set([a, b, c, e]).size < 4) return;
          q.push(b, e, a, c); r.push(naturalBend * dihedral(restAt(b), restAt(e), restAt(a), restAt(c))); al.push((s * s) / B); yl.push((yieldCurvature * (D(a, b) + D(b, c))) / 2); } };
      for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) { if (wrapU ? nu > 4 * s : i >= s && i + s < nu) line(i, j, 1, 0); if (j >= s && j + s < nv) line(i, j, 0, 1); }
      if (q.length) materials['bend' + s] = this.bend(Uint32Array.from(q), { rest: Float32Array.from(r), alpha: Float32Array.from(al), yieldAngle: Float32Array.from(yl), damping: bendDamping, creep: bendCreep, maxPlastic: maxBendPlastic, hardening }); });
    return materials;
  }

  /** Rectangular (or tubular with wrapU) sheet of nu x nv vertices. See README for every option. */
  cloth(o) {
    const { nu, nv, width = 1, height = 1, density = 0.15, wrapU = false, place = (u, v) => [(u - 0.5) * width, 1, (v - 0.5) * height], restShape, pins } = o, b = this._body(o.name || 'cloth', o), n = nu * nv, base = b.first, pos = new Float32Array(n * 3), rest = new Float32Array(n * 3), uv = new Float32Array(n * 2), w = new Float32Array(n), eu = wrapU ? nu : nu - 1;
    for (let j = 0, k = 0; j < nv; j++) for (let i = 0; i < nu; i++, k++) { const u = i / eu, v = j / (nv - 1); pos.set(place(u, v), k * 3); rest.set(restShape ? restShape(u, v) : wrapU ? place(u, v) : [u * width, 0, v * height], k * 3); uv[k * 2] = u; uv[k * 2 + 1] = v; }
    const idx = new Uint32Array(eu * (nv - 1) * 6); let q = 0; for (let j = 0; j < nv - 1; j++) for (let i = 0; i < eu; i++) { const i1 = (i + 1) % nu, a = j * nu + i, B = j * nu + i1, c = a + nu, d = B + nu; idx.set((i + j) & 1 ? [a, c, B, B, c, d] : [a, c, d, a, d, B], q); q += 6; }
    b.grid = { nu, nv, wrapU }; b.spacing = Math.hypot(rest[3] - rest[0], rest[4] - rest[1], rest[5] - rest[2]);
    if (o.tearStrain > 0) return this._finishMesh(b, pos, rest, idx, uv, { ...o });
    const m = new Float64Array(n), at = (i) => [rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2]]; for (let t = 0; t < idx.length; t += 3) { const A = len(cross(sub(at(idx[t + 1]), at(idx[t])), sub(at(idx[t + 2]), at(idx[t])))) / 2; for (let k = 0; k < 3; k++) m[idx[t + k]] += (A * density) / 3; }
    for (let i = 0; i < n; i++) w[i] = 1 / m[i]; this._particles(b, pos, rest, w, uv); this._tris(b, idx.map((x) => x + base));
    b.materials = this.gridConstraints({ ...o, index: (i, j) => base + j * nu + i, restAt: (i) => at(i - base) });
    if (pins) { const l = []; for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) if (pins(i, j)) l.push(base + j * nu + i); b.pinFirst = this.pin(l); b.pinCount = l.length; }
    return b;
  }
  /** Any triangle mesh as cloth or thin shell. `mesh` = { positions, indices, uvs? } or pass positions/indices directly. */
  mesh(o) { const M = o.mesh || o, b = this._body(o.name || 'mesh', o); return this._finishMesh(b, Float32Array.from(M.positions), Float32Array.from(o.restPositions || M.positions), Uint32Array.from(M.indices), M.uvs && Float32Array.from(M.uvs), o); }
  _finishMesh(b, pos, rest, idx, uv, o) {
    const { density = 0.15, stretchStiffness = Infinity, shearStiffness = stretchStiffness, bendStiffness = 1e-5, naturalBend = 1, tearStrain = 0, yieldStrain = 0, yieldCurvature = 0, pins } = o, n = pos.length / 3, base = b.first, at = (i) => [rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2]], m = new Float64Array(n), area = [];
    for (let t = 0; t < idx.length; t += 3) { const A = len(cross(sub(at(idx[t + 1]), at(idx[t])), sub(at(idx[t + 2]), at(idx[t])))) / 2; area.push(A); for (let k = 0; k < 3; k++) m[idx[t + k]] += (A * density) / 3; }
    const w = Float32Array.from(m, (x) => (x > 0 ? 1 / x : 0)), tri0 = this.triCount; this._particles(b, pos, rest, w, uv); this._tris(b, idx.map((x) => x + base));
    const edges = new Map(), E = []; for (let t = 0; t < idx.length / 3; t++) for (let k = 0; k < 3; k++) { const a = idx[t * 3 + k], c = idx[t * 3 + ((k + 1) % 3)], key = a < c ? a * n + c : c * n + a; const e = edges.get(key), h = { t, a: t * 3 + k, b: t * 3 + ((k + 1) % 3), o: t * 3 + ((k + 2) % 3) }; if (e) e.push(h); else { const l = [h]; edges.set(key, l); E.push(l); } }
    const tear = tearStrain > 0, P = [], R = [], ref = [], q = [], qr = [], qa = [], qy = [], qref = [], c0 = tri0 * 3;
    for (const l of E) { const h = l[0], a = idx[h.a], c = idx[h.b], L = len(sub(at(a), at(c)));
      if (tear) for (const x of l) { P.push(base + idx[x.a], base + idx[x.b]); R.push(L); ref.push(c0 + x.a, c0 + x.b); } else { P.push(base + a, base + c); R.push(L); }
      if (l.length === 2 && bendStiffness > 0) { const g = l[1], same = idx[g.a] === a, ga = same ? g.a : g.b, gb = same ? g.b : g.a, A = area[h.t] + area[g.t]; const o0 = idx[h.o], o1 = idx[g.o]; q.push(base + a, base + c, base + o0, base + o1); qr.push(naturalBend * dihedral(at(a), at(c), at(o0), at(o1))); qa.push(A / (L * L * bendStiffness)); qy.push((yieldCurvature * A) / L); qref.push(c0 + h.a, c0 + h.b, c0 + h.o, c0 + ga, c0 + gb, c0 + g.o); } }
    b.materials.stretch = this.distance(Uint32Array.from(P), { rest: Float32Array.from(R), alpha: inv(stretchStiffness) * (tear ? 2 : 1), damping: o.stretchDamping, compress: o.compress, yieldStrain, creep: o.stretchCreep ?? 1, maxPlastic: o.maxStretchPlastic ?? 0.2, ref: tear ? Uint32Array.from(ref) : undefined });
    if (q.length) b.materials.bend = this.bend(Uint32Array.from(q), { rest: Float32Array.from(qr), alpha: Float32Array.from(qa), yieldAngle: Float32Array.from(qy), damping: o.bendDamping, creep: o.bendCreep ?? 1, maxPlastic: o.maxBendPlastic ?? 3, hardening: o.hardening, ref: tear ? Uint32Array.from(qref) : undefined });
    if (tear) this.tears.push({ body: b, strain: tearStrain, variation: o.tearVariation ?? 0.35, tip: o.tearPropagation ?? 0.6 });
    if (pins) { const l = []; for (let i = 0; i < n; i++) if (b.grid ? pins(i % b.grid.nu, Math.floor(i / b.grid.nu)) : pins(i, at(i))) l.push(base + i); b.pinFirst = this.pin(l); b.pinCount = l.length; } return b;
  }

  /** Hair, threads, ropes: `count` strands of `points` particles. curve(i, s) gives the rest and start position, s in 0..1. */
  strands(o) {
    const { count, points, curve, linearDensity = 1e-4, bendStiffness = 1e-9, twistStiffness = 0, tethers = [4, 16], pinRoot = 1, stretchStiffness = Infinity, radius = 1e-4 } = o, b = this._body(o.name || 'strands', { drag: 1.0, ...o }), n = count * points, pos = new Float32Array(n * 3), w = new Float32Array(n), uv = new Float32Array(n * 2), base = b.first; b.strands = { count, points, radius };
    for (let i = 0, k = 0; i < count; i++) for (let j = 0; j < points; j++, k++) { pos.set(curve(i, j / (points - 1)), k * 3); uv[k * 2] = (i + 0.5) / count; uv[k * 2 + 1] = j / (points - 1); }
    const at = (i) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]], P = [], R = [], q = [], qr = [], qa = [], tq = [], tr = [], ta = [], T = tethers.map(() => [[], []]); let total = 0;
    for (let i = 0; i < count; i++) { const L = [0], o0 = i * points; for (let j = 0; j < points; j++) { const k = o0 + j; if (j) L.push(L[j - 1] + len(sub(at(k), at(k - 1)))); }
      const ds = L[points - 1] / (points - 1); total += ds; for (let j = 0; j < points; j++) { const k = o0 + j; w[k] = 1 / (linearDensity * ds * (j && j < points - 1 ? 1 : 0.5));
        if (j) { P.push(base + k - 1, base + k); R.push(L[j] - L[j - 1]); } tethers.forEach((s, x) => { if (j >= s) { T[x][0].push(base + k - s, base + k); T[x][1].push(L[j] - L[j - s]); } });
        if (bendStiffness > 0 && j && j < points - 1) { const a = at(k - 1), c = at(k + 1), m = at(k); q.push(base + k - 1, base + k, base + k + 1, NONE); qr.push(Math.hypot((a[0] + c[0]) / 2 - m[0], (a[1] + c[1]) / 2 - m[1], (a[2] + c[2]) / 2 - m[2])); qa.push(ds ** 3 / (4 * bendStiffness)); }
        if (twistStiffness > 0 && j >= 1 && j < points - 2) { tq.push(base + k, base + k + 1, base + k - 1, base + k + 2); tr.push(dihedral(at(k), at(k + 1), at(k - 1), at(k + 2))); ta.push(ds / twistStiffness); } } }
    b.params.dragArea = o.dragArea ?? 2 * radius * (total / count); this._particles(b, pos, null, w, uv);
    b.materials.stretch = this.distance(Uint32Array.from(P), { rest: Float32Array.from(R), alpha: inv(stretchStiffness) });
    T.forEach((t, x) => { if (t[0].length) b.materials['tether' + tethers[x]] = this.distance(Uint32Array.from(t[0]), { rest: Float32Array.from(t[1]), unilateral: true, layer: LAYER.tether + 9 - Math.min(9, Math.log2(tethers[x])) }); });
    if (q.length) b.materials.bend = this.bend(Uint32Array.from(q), { rest: Float32Array.from(qr), alpha: Float32Array.from(qa), damping: o.bendDamping });
    if (tq.length) b.materials.twist = this.bend(Uint32Array.from(tq), { rest: Float32Array.from(tr), alpha: Float32Array.from(ta), layer: LAYER.bend + 1 });
    if (pinRoot) { const l = []; for (let i = 0; i < count; i++) for (let j = 0; j < pinRoot; j++) l.push(base + i * points + j); b.pinFirst = this.pin(l); b.pinCount = l.length; } return b;
  }

  /** Volumetric soft body from tetrahedra { positions, tets, indices (surface, optional) }. */
  tetra(o) {
    const { positions, tets, density = 1000, stiffness = 2e3, volumeStiffness = Infinity, pins } = o, b = this._body(o.name || 'soft', { drag: 0, ...o }), pos = Float32Array.from(positions), n = pos.length / 3, base = b.first, at = (i) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]], m = new Float64Array(n), T = Uint32Array.from(tets), vol = new Float32Array(T.length / 4), alphaV = new Float32Array(T.length / 4), faces = new Map(), seen = new Set(), P = [], R = [], al = [];
    for (let t = 0; t < T.length; t += 4) { let [a, c, d, e] = T.slice(t, t + 4); let v = dot(cross(sub(at(c), at(a)), sub(at(d), at(a))), sub(at(e), at(a))) / 6; if (v < 0) { [d, e] = [e, d]; T[t + 2] = d; T[t + 3] = e; v = -v; } vol[t / 4] = v; alphaV[t / 4] = volumeStiffness === Infinity ? 0 : v / volumeStiffness; for (const i of [a, c, d, e]) m[i] += (v * density) / 4;
      for (const f of [[a, d, c], [a, c, e], [a, e, d], [c, d, e]]) { const k = [...f].sort((x, y) => x - y).join(); if (faces.has(k)) faces.delete(k); else faces.set(k, f); }
      const V = [a, c, d, e]; for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) { const x = Math.min(V[i], V[j]), y = Math.max(V[i], V[j]), k = x * n + y; if (!seen.has(k)) { seen.add(k); P.push(base + x, base + y); const l = len(sub(at(x), at(y))); R.push(l); al.push(1 / (stiffness * l)); } } }
    this._particles(b, pos, null, Float32Array.from(m, (x) => (x > 0 ? 1 / x : 0)), o.uvs && Float32Array.from(o.uvs)); this._tris(b, Uint32Array.from(o.indices || Array.from(faces.values()).flat()).map((x) => x + base));
    b.restVolume = vol.reduce((s, x) => s + x, 0); b.tets = T;
    b.materials.stretch = this.distance(Uint32Array.from(P), { rest: Float32Array.from(R), alpha: Float32Array.from(al), damping: o.softDamping, yieldStrain: o.yieldStrain ?? 0, creep: o.stretchCreep ?? 1, maxPlastic: o.maxStretchPlastic ?? 0.5, layer: LAYER.shear }); b.materials.volume = this.volume(T.map((x) => x + base), { rest: vol, alpha: alphaV });
    if (pins) { const l = []; for (let i = 0; i < n; i++) if (pins(i, at(i))) l.push(base + i); b.pinFirst = this.pin(l); b.pinCount = l.length; } return b;
  }
  /** Soft body filling the inside of a JS signed distance function: body-centred lattice, surface snapped onto sdf = 0. */
  lattice({ sdf, min, max, cell, ...o }) {
    const N = min.map((m, i) => Math.ceil((max[i] - m) / cell)), id = new Map(), pos = [], tets = [], K = (i, j, k) => (k * (N[1] + 2) + j) * (N[0] + 2) + i; const P = (i, j, k) => [min[0] + i * cell, min[1] + j * cell, min[2] + k * cell], vert = (i, j, k) => { const key = K(i, j, k); let v = id.get(key); if (v === undefined) { v = pos.length / 3; id.set(key, v); pos.push(...P(i, j, k)); } return v; };
    for (let k = 0; k < N[2]; k++) for (let j = 0; j < N[1]; j++) for (let i = 0; i < N[0]; i++) { if (sdf(P(i + 0.5, j + 0.5, k + 0.5)) > 0) continue; const v = (a, c, d) => vert(i + a, j + c, k + d);
      const c = [v(0, 0, 0), v(1, 0, 0), v(0, 1, 0), v(1, 1, 0), v(0, 0, 1), v(1, 0, 1), v(0, 1, 1), v(1, 1, 1)]; for (const t of (i + j + k) & 1 ? [[1, 0, 3, 5], [2, 0, 6, 3], [4, 0, 5, 6], [7, 3, 6, 5], [0, 3, 5, 6]] : [[0, 1, 2, 4], [3, 1, 7, 2], [5, 1, 4, 7], [6, 2, 7, 4], [1, 2, 4, 7]]) tets.push(...t.map((x) => c[x])); }
    const faces = new Map(); for (let t = 0; t < tets.length; t += 4) for (const f of [[0, 1, 2], [0, 1, 3], [0, 2, 3], [1, 2, 3]]) { const a = f.map((x) => tets[t + x]), k = a.sort((x, y) => x - y).join(); faces.set(k, (faces.get(k) || 0) + 1); }
    const surf = new Set(); for (const [k, c] of faces) if (c === 1) k.split(',').forEach((x) => surf.add(+x));
    // Snap the boundary onto sdf = 0, then relax: boundary vertices slide along the surface, interior ones move to the average of their neighbours.
    const n = pos.length / 3, nb = Array.from({ length: n }, () => new Set()), link = (l, on) => { for (const x of l) for (const y of l) if (x !== y && (on ? surf.has(x) : !surf.has(x))) nb[x].add(y); }; for (const [k, c] of faces) if (c === 1) link(k.split(',').map(Number), true); for (let t = 0; t < tets.length; t += 4) link(tets.slice(t, t + 4), false);
    const snap = (i, it) => { for (let q = 0; q < it; q++) { const p = [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]], e = cell * 0.01, d = sdf(p), g = [0, 1, 2].map((a) => { const r = [...p]; r[a] += e; const h = sdf(r); r[a] -= 2 * e; return (h - sdf(r)) / (2 * e); }), l = Math.hypot(...g) || 1; for (let a = 0; a < 3; a++) pos[i * 3 + a] -= (Math.max(-0.45 * cell, Math.min(0.45 * cell, d)) * g[a]) / l; } };
    for (const i of surf) snap(i, 4); for (let it = 0; it < 12; it++) for (let i = 0; i < n; i++) { const s = [0, 0, 0]; for (const j of nb[i]) for (let a = 0; a < 3; a++) s[a] += pos[j * 3 + a] / nb[i].size; for (let a = 0; a < 3; a++) pos[i * 3 + a] += 0.5 * (s[a] - pos[i * 3 + a]); if (surf.has(i)) snap(i, 2); }
    return this.tetra({ positions: pos, tets, name: 'lattice', ...o });
  }

  /** Colour and pack everything into typed arrays for the solver. */
  build(tearSlots = 3) {
    const cat = (T, l) => { let n = 0; for (const x of l) n += x.length; const o = new T(n); n = 0; for (const x of l) { o.set(x, n); n += x.length; } return o; };
    const N0 = this.count, spare = this.tears.reduce((s, t) => s + t.body.count * tearSlots, 0), N = N0 + spare; if (N > 0xffffff) throw new Error('xpbd: more than 16.7M particles'); const pos = cat(Float32Array, this.pos), rest = cat(Float32Array, this.rest), w = cat(Float32Array, this.w), uv0 = cat(Float32Array, this.uv), idx = cat(Uint32Array, this.tris), info = new Uint32Array(N), X = new Float32Array(N * 4), R = new Float32Array(N * 4), D = new Float32Array(N * 4), uv = new Float32Array(N * 2);
    { let k = 0; for (const [b, n] of this.bodyOf) for (let i = 0; i < n; i++, k++) info[k] = ((b << 24) | k) >>> 0; }
    let at = N0; const tears = this.tears.map((t) => { const r = { ...t, first: t.body.first, count: t.body.count, spare: at }; for (let i = 0; i < t.body.count; i++) for (let k = 0; k < tearSlots; k++) info[at++] = info[t.body.first + i]; t.body.spareFirst = r.spare; t.body.spareCount = t.body.count * tearSlots; return r; });
    for (let i = 0; i < N; i++) { const o = info[i] & 0xffffff; for (let k = 0; k < 3; k++) { X[i * 4 + k] = pos[o * 3 + k]; R[i * 4 + k] = rest[o * 3 + k]; } X[i * 4 + 3] = 1; D[i * 4 + 3] = i < N0 ? w[o] : -1; uv[i * 2] = uv0[o * 2]; uv[i * 2 + 1] = uv0[o * 2 + 1]; }
    const pinW = Float32Array.from(this.pins, (i) => w[i]); for (const i of this.pins) D[i * 4 + 3] = 0;
    const adjOff = new Uint32Array(N0 + 1), adj = new Uint32Array(Math.max(1, idx.length)); for (const v of idx) adjOff[v + 1]++; for (let i = 0; i < N0; i++) adjOff[i + 1] += adjOff[i]; { const c = adjOff.slice(); for (let k = 0; k < idx.length; k++) adj[c[idx[k]]++] = k; }
    const out = { N, N0, X, R, D, uv, info, idx, adjOff, adj, pins: Uint32Array.from(this.pins), pinW, tears, tearSlots, batches: [] };
    for (const type of ['dist', 'bend', 'vol']) { // struct layouts must match kernels.js
      const gs = this.groups.filter((g) => g.type === type && g.n), arity = type === 'dist' ? 2 : 4, words = { dist: 6, bend: 9, vol: 7 }[type], total = gs.reduce((s, g) => s + g.n, 0), buf = new ArrayBuffer(Math.max(1, total) * words * 4), u = new Uint32Array(buf), f = new Float32Array(buf), rw = type === 'dist' ? 2 : 6, refs = tears.length && type !== 'vol' ? new Uint32Array(Math.max(1, total) * rw).fill(NONE) : null; let first = 0;
      const val = (x, i, d = 0) => (x == null ? d : typeof x === 'number' ? x : x[i]);
      for (const layer of [...new Set(gs.map((g) => g.layer))].sort((a, b) => a - b)) { const L = gs.filter((g) => g.layer === layer), mask = new Uint32Array(N0 * 4), cols = L.map((g) => new Uint8Array(g.n)), hist = [];
        L.forEach((g, gi) => { for (let c = 0; c < g.n; c++) { let col = -1; for (let q = 0; q < 4 && col < 0; q++) { let m = 0; for (let k = 0; k < arity; k++) { const v = g.v[c * arity + k]; if (v !== NONE) m |= mask[v * 4 + q]; } if (m !== -1) col = q * 32 + (31 - Math.clz32(~m & (m + 1))); } if (col < 0) throw new Error('xpbd: a vertex has more than 128 constraints in one layer'); for (let k = 0; k < arity; k++) { const v = g.v[c * arity + k]; if (v !== NONE) mask[v * 4 + (col >> 5)] |= 1 << (col & 31); } cols[gi][c] = col; hist[col] = (hist[col] || 0) + 1; } });
        const start = []; for (let c = 0; c < hist.length; c++) { start.push(first); out.batches.push({ type, layer, first, count: hist[c] }); first += hist[c]; }
        L.forEach((g, gi) => { for (let c = 0; c < g.n; c++) { const s = start[cols[gi][c]]++, o = s * words; for (let k = 0; k < arity; k++) u[o + k] = g.v[c * arity + k]; const r = val(g.rest, c);
          if (type === 'dist') { f[o + 2] = r; f[o + 3] = r; f[o + 4] = val(g.alpha, c); u[o + 5] = g.mat; } else if (type === 'bend') { f[o + 4] = r; f[o + 5] = r; f[o + 6] = val(g.alpha, c); f[o + 7] = val(g.yld, c); u[o + 8] = g.mat; } else { f[o + 4] = r; f[o + 5] = val(g.alpha, c); u[o + 6] = g.mat; } if (refs && g.ref) refs.set(g.ref.subarray(c * rw, c * rw + rw), s * rw); } }); }
      out[type] = new Uint8Array(buf); out[type + 'Count'] = total; out[type + 'Ref'] = refs;
    }
    out.batches.sort((a, b) => a.layer - b.layer || a.first - b.first); return out;
  }
}
