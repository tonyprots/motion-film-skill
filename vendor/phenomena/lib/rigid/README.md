# lib/rigid: fracture and rigid bodies

Break concrete, glass and masonry into convex pieces, glue the pieces with bonds that know their strength, and simulate the result until it lies still. The solver runs on the CPU (typed arrays, float64, no dependencies). The GPU gets one merged mesh and one transform buffer, so any amount of debris is a single draw call.

Units: metres, seconds, kilograms, pascals. +Y is up. Same input gives the same bits.

## Quick start

```js
import { World, voronoi, box, MeshBuilder, RigidBuffers } from '../../lib/rigid/index.js';

const world = new World();
world.addGround({ friction: 0.75 });

const wall = voronoi(box([5, 3.2, 0.32], [0, 1.6, 0]), { count: 1300, seed: 11, clusters: 140, clusterBond: 9 });
const W = world.addFracture(wall, {
  anchor: (p) => p[1] < 0.2,                                   // the lowest pieces are held by the ground
  bonds: { tension: 1.1e5, shear: 2.2e5, compression: 1.1e6, toughness: 1300 },
});
const ball = world.addSphere(0.42, { position: [0, 1.9, 4.6], velocity: [0, 1.1, -15], density: 7600 });

const mesh = new MeshBuilder();
mesh.addFracture(wall, W.first, { roughness: 0.014, roughScale: 0.085 });
mesh.addSphere(0.42, ball);
const buffers = new RigidBuffers(gpu, mesh.build(), world.np);

// every (sub-)frame
world.advance(dt);
buffers.update(world);                                          // interpolated transforms
const pass = gpu.pass(target, { depth });
buffers.draw(pass, pipeline, { view });                         // binds rigidVerts and rigidXf for you
pass.end();
```

The vertex shader pulls from the two buffers:

```wgsl
#include <view>
#include <rigid>
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<storage, read> rigidVerts: array<RigidVertex>;
@group(0) @binding(2) var<storage, read> rigidXf: array<RigidXf>;
struct VO { @builtin(position) pos: vec4f, @location(0) world: vec3f, @location(1) normal: vec3f, @location(2) rest: vec3f, @location(3) kind: f32 }
@vertex fn vs(@builtin(vertex_index) i: u32) -> VO {
  let v = rigidVerts[i]; let x = rigidXf[v.piece]; var o: VO;
  o.world = rigidPoint(x, v.pos); o.normal = rigidRotate(x.rot, v.normal);
  o.rest = v.rest;                                              // texture coordinate that stays glued to the material
  o.kind = v.kind;                                              // < 0: freshly broken face
  o.pos = view.viewProj * vec4f(o.world, 1.0); return o;
}
```

## Solids (`convex.js`)

A solid is `{ faces: [{ pts, n, d, tag }] }`, convex, points counter-clockwise seen from outside. `tag >= 0` is an exterior face id, `tag < 0` a broken face.

| Function | Result |
| --- | --- |
| `box([x, y, z], center?)` | tags 0 +x, 1 -x, 2 +y, 3 -y, 4 +z, 5 -z |
| `prism(outlineCCW, thickness, center?)` | convex xy outline extruded along z; tags 0 front, 1 back, 2+i sides |
| `cylinder(radius, height, sides?, radiusTop?)` | polygonal cylinder or cone |
| `hullOf(points)` | convex hull |
| `transformSolid(solid, { position, rotation, scale })` | moved copy |
| `clipSolid(solid, n, d, tag, eps?)` | the part with `n.x <= d`, or `null` |
| `massProperties(solid)` | `{ volume, com, inertia: [xx, yy, zz, xy, xz, yz] }` at density 1, about the centre of mass |
| `Hull.fromSolid(solid)` | collision shape: `volume, com, inertia, verts, normals, tags, faceStart, faceVerts, radius, inradius, nv, nf` |

## Fracture (`fracture.js`)

Every function returns a `Fracture`: `pieces [{ solid, hull, position, cluster, part }]`, `bonds [{ a, b, area, centroid, normal, strength, ... }]`, `volume`, `bounds()`, `transform({ position, rotation })`.

- `voronoi(container, opts)`. `container` is a convex solid or an array of touching convex solids (use that for concave shapes). Options: `count` (100) or `sites`; `seed` or `rng`; `density(p)` in 0..1, more pieces where it is high; `relax` (5; 1 is clumpy with slivers, larger is more even); `planar: 'x'|'y'|'z'` for cells that go straight through a plate; `anisotropy: [x, y, z]` for splinters; `clusters` number of chunks; `clusterBond` (4) how much stronger bonds are inside a chunk.
- `glass(plate, opts)`. Plate thickness along z. Options: `impact: [x, y]`, `radials` (18), `inner` crushed core radius, `growth` (1.55) ring spacing ratio, `maxShard` (m), `concentric` (0.75) chance of a ring crack, `jitter` (0.5), `seed`.
- `bricks({ size, brick, joint, jitter, seed, skip })`. Running bond in the xy plane, standing on y = 0.
- `solid(s)`: one unbroken piece. `merge(list, { bond, gap, strength })`: join fractures and glue touching faces.
- `cluster(fracture, count, { seed, strength, noise })`, `autoBond(fracture, { gap, strength, filter, minArea })`, `splitSolid(solid, n, d)`, `sampleSites`, `voronoiCells`.

## World (`world.js`)

`new World(options)`. The defaults are what the numbers below were measured with.

| Option | Default | Meaning |
| --- | --- | --- |
| `gravity` | `[0, -9.81, 0]` | |
| `dt`, `substeps` | `1/120`, `4` | fixed step, solver substeps per step |
| `friction`, `restitution`, `restitutionSpeed` | `0.6`, `0`, `0.8` | defaults for pieces; slower impacts never bounce |
| `contactHertz`, `contactDamping`, `pushSpeed` | `120`, `5`, `1` | soft contact; `pushSpeed` (m/s) limits how fast overlaps are pushed apart |
| `warmGain` | `1.9` | energy limit of the warm start, see below; keep it below 2 |
| `slop` | `0` | contact tolerance; 0 picks 2% of the median inradius |
| `linearDamping`, `angularDamping`, `maxSpin`, `maxSpeed` | `0.01`, `0.05`, `60`, `300` | |
| `settleDamping`, `settleSpeed` | `20`, `0.25` | extra damping for pieces with 3 or more neighbours that move slower than `settleSpeed` |
| `jointIterations` | `4` | |
| `sleep`, `sleepSpeed`, `sleepTime` | `true`, `0.015`, `0.5` | |
| `fracture` | `true` | master switch for breaking |
| `impact` | `{ minSpeed: 1, efficiency: 0.5, maxRadius: Infinity }` | share of the impact energy spent on cracks |
| `stress` | `{ enabled: true, iterations: 400, tolerance: 0.02, loadSmoothing: 0.2, maxBreaks: 0.7, every: 1, gravityScale: 1 }` | load analysis of bonded clusters |
| `hitSpeed`, `maxEvents` | `1`, `4096` | which impacts are reported |

Adding things. Each call returns the piece index (never changes); `addFracture` returns `{ first, count }`, `addJoint` the joint.

- `addHull(hull, o)`, `addSolid(solid, o)`, `addSphere(radius, o)`. `o`: `position, rotation, velocity, spin, type: 'dynamic'|'static'|'kinematic', density (2400), friction, restitution, rolling, group, mask`; spheres also take `mass`.
- `addChip(hull, o)`: looks like `hull`, collides as a small sphere. For thousands of crumbs.
- `addGround({ normal, offset })` or `addGround({ height: (x, z) => y, eps })`.
- `addFracture(fracture, o)`. As above plus `anchor(restPosition, index) => bool`, `clearance` (m the collision hulls are shrunk by; 3% of the median inradius when bonded, so fragments do not jam) and `bonds: false | { tension: 1.2e6, shear: 2.4e6, compression: 2e7, toughness: 200, jitter: 0.5 }` (Pa, Pa, Pa, J/m2, relative spread).
- `addJoint({ type: 'ball'|'weld'|'hinge'|'distance', a, b, anchor, anchorB, axis, min, max, breakForce, breakTorque, collide })`. A rope is `type: 'distance', min: 0`.

Running and reading.

- `step()` one fixed step. `advance(dt)` as many as fit, returns `alpha`.
- `events`: `{ type: 'hit', a, b, position, normal, speed, impulse, time }`, `{ type: 'break', a, b, position, normal, area, speed, time }`, `{ type: 'joint', joint, position, time }`. Read them, then call `clearEvents()`; the list stops growing at `maxEvents`. Drive dust, chips and sound from these.
- `position(i)`, `rotation(i)`, `velocity(i, worldPoint?)`, `spin(i)`, `setVelocity(i, v, w)`, `applyImpulse(i, J, worldPoint?)`, `explode(center, { radius, speed, up, breakBonds })`, `moveTo(i, position, rotation)` for kinematic pieces, `setType(i, type)`, `release(i)` breaks all bonds of a piece, `wake(i)`.
- `awakeCount`, `nb` bodies, `np` pieces, `measure()` (energy, momentum, penetration), `hash()` state fingerprint, `stress.utilisation(i)` load over strength of the worst bond.
- `writeTransforms(float32, alpha)`: 8 floats per piece, `pos.xyz, age, quaternion`. `age` is seconds since the piece came loose, -1 while bonded and intact, -2 while bonded with at least one broken bond.

## Mesh and GPU (`mesh.js`, `render.js`)

- `new MeshBuilder()`; `addFracture(fracture, first, { roughness, roughScale, detail, bevel, bevelAll })`; `addSphere(radius, piece, { segments, kind })`; `addMesh({ positions, normals, indices }, piece, { kind })` in piece-local coordinates; `build()`.
- `roughness` (m) displaces broken faces with a noise field of the rest position, so both sides of a crack still fit and crack lines on the surface become irregular. `detail` is the triangle size and sets the vertex count.
- `new RigidBuffers(gpu, mesh, pieces)`; `update(world, alpha?)`; `draw(pass, pipeline, binds, instances?)`; `destroy()`. `update` flushes pending GPU work first, so call it before you open a pass.
- `#include <rigid>`: `RigidVertex { pos, piece, normal, kind, rest, edge }`, `RigidXf { pos, age, rot }`, `rigidRotate(q, v)`, `rigidPoint(xf, p)`. `kind` is the exterior tag or -1; `edge` is the distance in metres to the nearest edge of the face.

## How it works

- **Voronoi by clipping.** Each cell starts as the container and is cut by bisector planes, nearest sites first, until no remaining site can reach it (the idea behind Voro++, Rycroft 2009). Mass, centre and inertia are exact polyhedron integrals.
- **Bonded pieces are one rigid body.** An unbroken wall costs one body and cannot wobble. When bonds fail, the cluster is split into its connected parts, which keep their velocities.
- **Load.** Each bond is a short elastic beam. For every loaded cluster we solve `K u = f` with conjugate gradients (6x6 block Jacobi plus a coarse space of rigid aggregates), then compare tension with bending, shear with torsion, and compression with the strength. Overloaded bonds fail, the load moves on, and the next ones follow: that is the progressive collapse. NVIDIA Blast uses a similar bond-graph stress solver.
- **Impact.** Before contacts are solved, a hit spends part of its kinetic energy on the bonds nearest the contact, `toughness * area` each. A bonded piece can pass on no more force than its material can carry before it crushes.
- **Contacts.** SAT with face and edge axes (Gregorius, GDC 2013), up to 8 points per pair, "TGS Soft" substepping (Catto, Solver2D, 2024), implicit gyroscopic torque (Catto, GDC 2015).
- **Energy-safe warm start.** Replaying last step's impulses after a collision adds energy. Each contact island therefore replays only `min(1, warmGain * a)` of them, where `a` is the fraction that minimises kinetic energy. Up to `2a` cannot add energy.

@@MEASURED@@
