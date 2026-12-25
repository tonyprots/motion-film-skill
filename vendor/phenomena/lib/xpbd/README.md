# lib/xpbd
GPU extended position based dynamics with small sub-steps: cloth, threads, tetrahedral soft bodies and thin metal shells in one solver, all coupled through contact. SI units (m, kg, s, N). No dependencies outside `core/`.

```js
import { Model, Solver, Colliders } from '../../lib/xpbd/index.js';

const model = new Model(), colliders = new Colliders();
colliders.plane(0, { friction: 1.6 });
const ball = colliders.sphere([0, 0.3, 0], 0.3);
const n = 256, W = 1.6;
const sheet = model.cloth({ nu: n, nv: n, width: W, height: W, density: 0.12, bendStiffness: 7e-6, shearStiffness: 12,
  thickness: 0.0025, selfThickness: 0.9 * W / (n - 1), friction: 0.3, damping: 0.25, settle: 2, smooth: 0.5,
  place: (u, v) => [(u - 0.5) * W, 0.75 + 0.1 * u, (v - 0.5) * W] });
const solver = new Solver(gpu, model, { colliders, substep: 1 / 6000 });

// effect.update({ dt, time }):
ball.set({ position: [0.2 * Math.sin(time), 0.3, 0] });
solver.advance(dt);              // any dt, any number of times per frame: no interpolation needed for motion blur
```
Draw it by vertex pulling (positions and normals are ready after `advance`):
```wgsl
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<storage, read> pos: array<vec4f>;   // solver.position
@group(0) @binding(2) var<storage, read> nrm: array<vec4f>;   // solver.normal
@group(0) @binding(3) var<storage, read> uvs: array<vec2f>;   // solver.uv
@group(0) @binding(4) var<storage, read> idx: array<u32>;     // solver.index
struct O { @builtin(position) p: vec4f, @location(0) w: vec3f, @location(1) n: vec3f, @location(2) uv: vec2f }
@vertex fn vs(@builtin(vertex_index) i: u32) -> O { let k = idx[i]; var o: O; o.w = pos[k].xyz; o.p = view.viewProj * vec4f(o.w, 1.0); o.n = nrm[k].xyz; o.uv = uvs[k]; return o; }
```
```js
raster.draw(pass, { view, pos: solver.position, nrm: solver.normal, uvs: solver.uv, idx: solver.index }, sheet.indexCount, 1, sheet.firstIndex); // draw(pass, binds, count, instances, first)
```

## API

### Model
Bodies are added to a `Model`, then `new Solver` freezes it. At most 16 bodies and 48 constraint materials. Every body method returns
`{ id, name, first, count, firstIndex, indexCount, materials: { name: id }, params, pinFirst?, pinCount? }` (`first`/`count` are particle indices, `firstIndex`/`indexCount` address `solver.index`).

**Options shared by every body**

| key | default | meaning |
|---|---|---|
| `thickness` | 0.002 | distance kept from colliders (m) |
| `friction` | 0.3 | Coulomb coefficient, multiplied by the collider's |
| `selfThickness` | 0 | contact distance to all other particles, same body and other bodies; 0 = off. Use 0.85 to 0.95 x vertex spacing: smaller leaks, larger fights the mesh |
| `selfFriction` | 0.2 | friction of those contacts |
| `damping` | 0.05 | velocity decay (1/s) |
| `settle` | 0 | extra decay (1/s) acting only below about 2 cm/s; 2 to 20 brings cloth to a real stop |
| `drag` | 1.2 | aerodynamic coefficient of the surface normal, per triangle area; 0 = off |
| `tangentDrag` | 0.02 | skin drag relative to `drag` |
| `dragArea` | auto for strands | drag area per particle for bodies without triangles (m^2) |
| `smooth` | 0 | 0..1 render-only Laplacian smoothing of `position`; open edges are not moved |

**`model.cloth(o)`** grid of `nu` x `nv` vertices. `place(u, v) => [x, y, z]` start pose, u,v in 0..1.

| key | default | meaning |
|---|---|---|
| `nu, nv, width, height` | -, -, 1, 1 | resolution, material size |
| `restShape(u, v)` | flat width x height | unstressed shape. With `wrapU: true` the default is `place` |
| `wrapU` | false | tube: column nu joins column 0 |
| `density` | 0.15 | kg/m^2 (silk 0.06-0.12, cotton 0.2, 0.1 mm aluminium 0.27) |
| `stretchStiffness` | Infinity | N/m |
| `shearStiffness` | 40 | N/m, low = drapes on the bias; 0 = none |
| `bendStiffness` | 1e-5 | N m (silk ~5e-6, cotton ~3e-5, 0.1 mm aluminium ~6e-3) |
| `bending` | 'isometric' | linear three point (cloth), or 'dihedral' (shells, curved rest shapes, plasticity) |
| `bendStrides` | [1] | also bend over s cells; needed for stiff sheets, see limits |
| `naturalBend` | 1 | scales rest curvature |
| `tethers` | [4, 16] | one-sided long links that stop stretching. Add 64 at 512^2. The rest shape must be convex; use [] otherwise |
| `struts` | [] | two-sided chords over s cells; [2, 4] makes a shell buckle and crease instead of compressing |
| `strutYield, strutCreep, maxStrutPlastic` | 0.01, 0.2, 0.9 | plasticity of struts |
| `yieldCurvature` | 0 = elastic | 1/m, dihedral only; bends tighter than this stay (0.1 mm aluminium ~60-80) |
| `bendCreep, maxBendPlastic, hardening` | 1, 3, 0 | fraction of excess absorbed per sub-step, limit (rad), yield growth per rad |
| `yieldStrain, stretchCreep, maxStretchPlastic` | 0, 1, 0.2 | in-plane plasticity |
| `compress` | 1 | multiplies stretch compliance in compression (only if `stretchStiffness` is finite) |
| `stretchDamping, shearDamping, bendDamping` | 0 | constraint damping time (s) |
| `pins(i, j) => bool` | - | pinned vertices |
| `tearStrain` | 0 = off | strain that starts a tear. Tethers, struts and strides are then not used |
| `tearVariation, tearPropagation` | 0.35, 0.6 | random spread of the threshold; factor at an existing crack tip (0.2 = runs, 1 = shatters) |

**`model.mesh(o)`** any triangle mesh: `{ mesh: { positions, indices, uvs } }` or the arrays directly, plus `restPositions`, `density`, `stretchStiffness`, `bendStiffness`, yield/creep/damping/tear keys as above, `pins(i, [x, y, z])`. Bending is dihedral.
**`model.gridConstraints({ nu, nv, wrapU, index: (i, j) => particle, restAt: (particle) => [x, y, z], stretch: false, tethers, struts, bendStrides, ... })`** adds the structured constraints to a regular patch of a mesh. `demo/scenes.js` does this for the can wall.

**`model.strands(o)`** `count`, `points`, `curve(i, s) => [x, y, z]` (rest and start), `linearDensity` 1e-4 kg/m, `bendStiffness` 1e-9 N m^2, `twistStiffness` 0 (torsion of the natural curl, N m^2), `radius`, `tethers` [4, 16], `stretchStiffness`, `pinRoot` 1 (2 also fixes the direction). Particle = `body.first + strand * points + j`.

**`model.lattice({ sdf: (p) => d, min, max, cell, ... })`** soft body filling a JS SDF. **`model.tetra({ positions, tets, indices?, uvs? })`** your own tetrahedra. Both: `density` 1000 kg/m^3, `stiffness` 2e3 Pa-like edge stiffness, `volumeStiffness` Infinity, `softDamping`, `yieldStrain`, `pins(i, p)`. Body has `restVolume`.

**Low level**: `model.pin(indices) -> slot`, `model.distance(pairs, { rest, alpha, unilateral, layer, yieldStrain, creep, damping })`, `model.bend(quads, { rest, alpha, yieldAngle })`, `model.volume(quads, { rest, alpha })`. Global particle indices as `Uint32Array`; alpha = compliance; each returns a material id. `LAYER` = solve order. Helpers: `dihedral(a, b, c, d)`, `resolvedBending(density, spacing, substep, stride)`.

### Colliders
```js
const c = new Colliders();
c.plane(y, o); c.sphere(pos, r, o); c.box(pos, [hx, hy, hz], { radius, ...o }); c.capsule(pos, r, halfLength, o); c.cylinder(pos, r, halfHeight, { radius, ...o }); c.torus(pos, major, minor, o); // axis = local Y
const h = c.add({ sdf: 'return length(p) - s.x + 0.01 * sin(20.0 * p.y + time);', size: [0.2], position: [0, 1, 0], rotation: [0, 0, 0, 1], friction: 1, offset: 0 });
h.set({ position, rotation, size, friction, offset, enabled });   // reached at the end of the next advance(), interpolated per sub-step, imparts velocity by friction
h.set({ position, teleport: true });                              // jump without velocity
c.extra('@group(1) @binding(0) var sdfTex: texture_3d<f32>;', { sdfTex: tex }); // module scope WGSL + bindings for sdf bodies
```
`sdf` is the body of `fn(p: vec3f, s: vec4f, time: f32) -> f32`: p in local space, negative inside. Add all colliders before creating the solver.

### Solver
`new Solver(gpu, model, { colliders, substep: 1/6000, gravity: [0,-9.81,0], wind: [0,0,0], airDensity: 1.2, maxSpeed: 60, contactRelax: 0.4, rehash: 8, tearEvery: 6, smoothing: 2, chunk: 24, hooks })`

WGSL hooks (`#include <noise>` is available): `hooks: { wind: 'return S.wind * gnoise(p + time);', force: 'return vec3f(0.0);', wgsl: 'helper functions, @group(1) bindings', binds: {} }`. Signatures: `wind(p, time) -> vec3f` air velocity, `force(p, v, time) -> vec3f` acceleration.

| member | |
|---|---|
| `advance(dt)` | runs whole sub-steps, carries the rest; returns the count. Submits its own command buffers; `await gpu.sync()` now and then in pre-rolls |
| `position, normal, uv, index, indexCount` | GPU buffers: vec4f (w = 1 used, 0 spare), vec4f (w = vertex area), vec2f, u32 |
| `set({ gravity, wind, airDensity, maxSpeed, contactRelax })` | live |
| `setBody(body, { friction, damping, ... })`, `setMaterial(id, { scale, damping, creep, yield, ... })` | live; `scale` multiplies compliance |
| `setPins(xyz, firstSlot)` | targets for the end of the next `advance`, interpolated. Slots: `body.pinFirst`. GPU writers: fill `solver.pinTarget` (vec4f, w = 1) |
| `releasePins(first, count, on = false)` | let go, or grab again with `on = true` |
| `await readMesh(body?)` | CPU `{ positions, normals, uvs, indices }` for a path tracer |
| `await measure()` | speeds, kinetic energy, strain percentiles, tetra volume, `torn`, `bad` (NaN count) |
| `bodies, time, substeps, memory, dispose()` | `memory` in bytes |

## How it works
One Gauss-Seidel sweep per very small sub-step, lambda reset every sub-step: `dl = -C / (sum w |grad C|^2 + alpha / h^2)`, `x += w grad C dl`, `v = (x - x_prev) / h` (Macklin, Mueller, Chentanez 2016, *XPBD*; Macklin et al. 2019, *Small Steps in Physics Simulation*).
- **Colouring**: greedy per layer; no two constraints in a batch share a particle, so batches run in parallel without atomics. Order: volume, bending, shear, struts, tethers, stretch, contacts.
- **Tethers**: a material line of length L can never be longer than L in space, so `|x_i - x_(i+s)| <= L` is exact for a convex sheet. Applied at every vertex, they carry tension s times further per sweep. Related: Mueller 2008 *Hierarchical PBD*; Kim et al. 2012 *Long Range Attachments*.
- **Bending**: three point curvature (quadratic bending in the spirit of Bergou et al. 2006) or signed dihedral angle (Bridson et al. 2003; Grinspun et al. 2003 for the stiffness scaling), with rest angle update beyond yield.
- **Precision**: position is split into a base and a displacement, so 1/6000 s steps do not drown in f32 rounding.
- **Self collision**: hashed grid, sorted list of up to 24 candidates per particle every `rehash` sub-steps, damped Jacobi. Sorting makes it reproducible.
- **Tearing**: an independent set of over-strained vertices splits along the plane normal to the most stretched edge; constraints are re-derived from triangle corners, which keeps the colouring valid.
- **Air**: implicit quadratic drag on the lumped triangle area vector, unconditionally stable.

Art-directed, not physical: damping, `settle`, `smooth`, struts, per sub-step creep rates.

## Measured
Radeon RX 9070 XT shared with other running jobs, so times are noisy upper bounds. `node tools/render.mjs lib/xpbd/test still --shot <name> --t 0 --w 64 --h 36 --verbose`

| 1/60 s of simulation at 100 sub-steps, contacts on | ms | MB |
|---|---|---|
| cloth 128^2 / 256^2 / 512^2 | 19 / 34 / 203 | 9 / 38 / 151 |
| strands 1000 x 100, self collision | 36 | 37 |
| strands 5000 x 100, no self collision | 105 | 123 |

| test | result |
|---|---|
| `hang`: 1 m sheet, 256^2, h = 1/6000 | p99 strain 3.1 % without tethers, 0.05 % with [4, 16] (max 0.4 %) |
| `drape`: demo silk at 384^2 | self-intersecting triangles of 293 400: 0 to 2 while falling, 0 at rest (control without self collision: 100 200). Vertex penetration of colliders 0. p99 strain 1.2 to 1.6 %, max 7 to 10 % on a few edges. RMS speed 0.03 mm/s after 8 s |
| `pendulum` | period 2.01107 s, theory 2.01108 s |
| `cantilever`, resolved stiffness | tip 3.91 mm (isometric), 3.93 mm (dihedral), thin beam theory 3.37 mm |
| `plastic` | a 200 mm strip buckled to 150 mm springs back only to 152 mm |
| `soft` | volume error 0.17 % during impact, below 0.01 % otherwise |
| determinism | `can` and `silk` demo frames rendered twice are byte-identical |

Demo at 1920x1080 cinematic (16 sub-frames, simulation included): about 0.15 to 0.65 s per frame (the can, at 600 sub-steps per frame, rose to 1.1 s while the GPU was heavily shared). Preview quality of `silk` at 1280x720: 20 ms per frame. Turn down first: grid size, then `substep`.

## Limits
- One sweep per sub-step cannot represent any stiffness: above `resolvedBending(density, spacing, substep, stride)` a sheet simply stays softer than asked. In the `cantilever` test a request 9x over the limit sagged 5x too far, and stride 4 alone still sagged 2.6 to 3.7x too far. Tune stiff shells by eye.
- Contact is vertex based. Collider features thinner than the vertex spacing can poke through triangles, and self collision relies on `selfThickness` close to the spacing. Relative speeds above about `selfThickness / substep` can tunnel.
- `selfThickness` larger than about 1/1.6 of the spacing ignores direct neighbours by rest distance, so a single quad can still fold flat.
- A tearing body allocates 4x particles; each original vertex can split 3 times. Cracks follow mesh edges.
- `twistStiffness` is a torsion angle on four points, not a material frame: a perfectly straight thread has no twist response.
- `density`, topology, colliders and hooks are fixed at construction.
- Bind group use: up to 10 storage buffers in one stage (the tear kernel). Devices limited to 8 need fewer.
