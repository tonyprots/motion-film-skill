# lib/mesh
Geometry toolkit: generate, repair, refine and measure meshes on the CPU; extract isosurfaces and voxelise meshes to signed distance fields on the GPU. No dependencies beyond `core/gpu.js` (GPU classes only). All CPU functions also run in Node.

```js
import { box, tube, catmullClark, GpuMesh, Isosurface, MeshSDF } from '../../lib/mesh/index.js';
```
**Conventions.** A mesh is `{ positions: Float32Array xyz, normals?: Float32Array xyz, uvs?: Float32Array uv, indices: Uint32Array }`; some also carry `quads: Uint32Array`. Front faces are counter-clockwise seen from outside, +Y up. Functions return new meshes unless stated. Angles for creases are in degrees; twists and rotations are in radians or quaternions `[x,y,z,w]`. Volumes follow one rule everywhere: sample `i` sits at the texel centre `min + (i + 0.5) * (max - min) / dims`, so `uv = (p - min) / (max - min)`.

## Quick start
```js
// 1. CPU mesh → GPU → draw
const mesh = displace(icosphere({ radius: 1, detail: 5 }), ([x, y, z]) => 0.2 * fbm3(x * 2, y * 2, z * 2, 4));
const gm = new GpuMesh(gpu, mesh);
const U = gpu.uniforms('Draw', { viewProj: 'mat4x4f' }); U.set({ viewProj });
const r = gpu.raster({ depth: true, cull: 'back', code: U.wgsl + /* wgsl */`
  @group(0) @binding(0) var<uniform> d: Draw;
  @group(0) @binding(1) var<storage, read> positions: array<vec4f>;
  @group(0) @binding(2) var<storage, read> normals: array<vec4f>;
  struct VO { @builtin(position) pos: vec4f, @location(0) n: vec3f };
  @vertex fn vs(@builtin(vertex_index) i: u32) -> VO { var o: VO; o.pos = d.viewProj * vec4f(positions[i].xyz, 1.0); o.n = normals[i].xyz; return o; }
  @fragment fn fs(in: VO) -> @location(0) vec4f { return vec4f(normalize(in.n) * 0.5 + 0.5, 1.0); }` });
const pass = gpu.pass(target, { depth: depthTex }); gm.draw(pass, r, { d: U }); pass.end();

// 2. Animated isosurface from a WGSL function (same shader draws it)
const F = gpu.uniforms('FieldU', { time: 'f32' });
const iso = new Isosurface(gpu, { dims: 128, min: [-1, -1, -1], max: [1, 1, 1], lipschitz: 2.6, field: /* wgsl */`
#include <noise>
${F.wgsl}
@group(1) @binding(0) var<uniform> f: FieldU;
fn isoField(p: vec3f) -> f32 { return length(p) - 0.7 + 0.25 * gnoise(p * 4.0 + f.time); }` });
F.set({ time }); iso.run({ binds: { f: F } });          // every frame, before opening the render pass
const pass2 = gpu.pass(target, { depth: depthTex }); iso.draw(pass2, r, { d: U }); pass2.end(); // indexed, indirect

// 3. Isosurface of a simulation texture (density: inside is above the threshold)
const surf = new Isosurface(gpu, { dims: [64, 128, 64], min, max, iso: 0.5, inside: 'above' });
surf.run({ texture: densityTex });

// 4. Mesh → signed distance texture
const grid = fitGrid(mesh, { resolution: 128 });         // { dims, min, max, cell }
const sdf = await new MeshSDF(gpu, grid).build(gm);      // sdf.texture: r32float 3D, metres, negative inside
```

## API: CPU
**Primitives** (all closed except `plane`, analytic normals; uvs on all but `icosphere`)
| call | defaults |
|---|---|
| `box({ size, bevel, bevelSegments, segments })` | `1, 0, 3, 1`; size/segments number or `[x,y,z]`; bevel is a true rounded edge; has `quads` |
| `sphere({ radius, segments, rings })`, `icosphere({ radius, detail })` | `1, 64, 32`; `1, 3` (20·4^detail triangles) |
| `cylinder({ radius, radiusTop, height, segments, bevel, bevelSegments })`, `cone({...})` | `0.5, radius, 1, 64, 0, 4` |
| `torus({ radius, tube, segments, tubeSegments })` | `0.7, 0.28, 96, 48`, around Y |
| `capsule({ radius, height, segments, rings })` | `0.3, 0.8, 48, 16`; height is the straight part |
| `plane({ width, depth, segments })` | `1, 1, 1`; XZ, faces +Y; has `quads` |
| `lathe({ profile, segments, closed, crease, normals })` | `[[r,y],...]` from bottom to top along the outside (closed solids listed the other way round are reversed for you, repeated points dropped); `64, false, 30` |

**Curves.** Points are `[[x,y,z],...]`; closed curves do not repeat the first point.
- `spline(points, { samples: 128, closed: false, alpha: 0.5 })` centripetal Catmull-Rom, even arc length. `curve(f, { samples, closed })` samples `f(t∈0..1)`. Ready-made `f`: `helix({ radius, height, turns })`, `torusKnot({ p, q, radius, tube })`.
- `frames(points, { closed, up })` → `[{ p, t, n, b, s }]` rotation-minimising; closed curves join without a twist jump.
- `tube(points, { radius: 0.05, segments: 16, closed: false, caps: 'round'|'flat'|'none', capSegments, up })`; `radius` is a number, `(s) => r` with `s` = arc length 0..1, or an array: one value per point when the lengths match, otherwise spread evenly along the arc. Radius 0 at an end closes to a point.
- `sweep(profile2D, points, { scale: 1, twist: 0, closed: false, caps: true, crease: 40, up })`; scale like radius; twist total radians or `(s) => angle`. On a closed curve the total twist must be a multiple of the profile's symmetry angle (72° for a five-pointed star), otherwise the ends do not meet.
- `extrude(outline2D, { depth: 0.2, holes: [], bevel: 0, bevelSegments: 4, crease: 35 })` along Z, centred. Outlines: `star({ points, outer, inner })`, `circle({ radius, segments, center })`. `triangulate(outline, holes)` → `{ points, triangles }`. `signedArea(outline)`.

**Subdivision and cages.** `cage = { positions, faces: number[][] }`.
- `boxCage({ size, segments })`, `extrudeFaces(cage, ids, { distance: 0.5, scale: 1, twist: 0 })` (the new cap keeps the face id), `cageToMesh(cage)`.
- `catmullClark(cageOrMesh, { levels: 2, creases, normals: 'smooth' })`, `loop(mesh, sameOptions)`. `creases`: `[[a, b, sharpness], ...]` in welded indices, or `{ angle: 40, sharpness: 10 }` to detect; fractional sharpness gives soft-tight edges. `normals`: `'smooth'`, `'none'` or a crease angle. `creaseEdges(mesh, angle, sharpness)`. `tessellate(mesh, levels)` splits without smoothing.

**Normals.** `smoothNormals(mesh)` (in place, returns mesh, averages across uv seams), `creaseNormals(mesh, angle = 35)`, `flatNormals(mesh)`, `tangents(mesh)` (in place, needs uvs; `mesh.tangents` xyzw, bitangent = cross(n, t) · w).

**Deformation.** `displace(mesh, (p, n, i) => distance | [dx,dy,dz], { crease })` never opens seams. `noise3(x,y,z)`, `fbm3(x,y,z,oct)`, `ridged3(x,y,z,oct)` are ports of the WGSL `gnoise`, `fbm`, `ridged` (same hash, double precision). `taubinSmooth(mesh, { iterations: 10, lambda: 0.5, mu: -0.53, pinBoundary: true })`, `implicitSmooth(weldedMesh, time, { keepVolume: true })` (time in length²).

**Topology.** `weld(mesh, eps?)` (drops normals/uvs; adds `remap`), `merge(meshes)` (adds `parts`, `partIds` per vertex), `transform(mesh, { translate, rotate, scale, matrix })`, `flip`, `compact`, `clone`, `bounds` → `{ min, max, size, center, diagonal }`, `volume`, `area`, `positionGroups(positions, eps)`, `vertexAdjacency(mesh)` → CSR `{ offsets, neighbors }`.
- `new HalfEdges(weldedMesh)`: `twin[h]`, `vertexEdge[v]`, `next/prev/from/to/face(h)`, `outgoing(v)`, `ring(v)`, `isBoundary(v)`, `edges()`, `boundaryLoops()`.
- `analyze(mesh, eps?)` → `{ vertices, edges, faces, components, euler, genus, boundaryEdges, nonManifoldEdges, misorientedEdges, nonManifoldVertices, degenerate, watertight, outward, volume, area, normalAgreement, minAngle, meanMinAngle }`. Welds first; `eps = -1` tests the raw index buffer. `genus` sums over components.

**Remeshing.** `remesh(mesh, { edgeLength, iterations: 6, featureAngle: 40, project: true })` near-equilateral triangles, sharp edges kept (180 turns that off). `simplify(mesh, { triangles, maxError })` quadric edge collapse. Both return welded meshes with smooth normals; follow with `creaseNormals` for hard edges.

**Queries.** `new TriBVH(mesh)`: `.closest(p, maxDist?)` → `{ point, bary, triangle, distance, region }`, `.raycast(o, d, maxT?)` → `{ t, triangle, bary, point, backface } | null`, `.signedDistance(p)` → closest record, distance negative inside (closed meshes).

**Surface points.** `samplePoints(mesh, count, { rng, seed: 1, density })` → `{ positions, normals, uvs?, triangles, bary }`: area-uniform and stratified, shuffled so that any prefix is a fair sample. `rng` is a generator function returning 0..1, i.e. `{ rng: ctx.rng() }` in an effect. `density(p, n, triangle)` in 0..1 thins by rejection. To follow a deforming mesh: `x = Σ bary[3i+k] * X[indices[3*triangles[i]+k]]`.

**Tetrahedra** → `{ positions, tets, surface, edges, volumes }`; `surface` is an outward triangle index buffer, `edges` unique pairs, `volumes` rest volumes (all positive).
`tetBox({ size, divisions: 4 })`, `tetEllipsoid({ radii: 0.5, cell: 0.15 })`, `tetMesh(closedMesh, { cell })`, `tetSolid(f, { min, max, cell })` for any `f(p) < 0`. `tetVolume(P,a,b,c,d)`. `embed(points, tetMesh)` → `{ tet, weights }` binds a render mesh: `x = Σ weights[4i+j] * X[tets[4*tet[i]+j]]`.

**Differential geometry** (welded meshes). `cotanLaplacian(mesh)` → CSR `{ n, offsets, cols, weights, diag, mass }`, `(Lu)_i = Σ w_ij (u_i − u_j)`. `curvature(mesh)` → `{ mean, gaussian, normal }`, mean > 0 on convex outward surfaces. `diffuse(L, values, t)` solves `(M + tL) x = M b`.

## API: GPU
**`new GpuMesh(gpu, mesh, { attribute })`** → storage buffers `positions: array<vec4f>` (w = `attribute[i]` or 1), `normals: array<vec4f>`, `indices: array<u32>`, optional `uvs: array<vec2f>`; `vertexCount`, `indexCount`, `triangleCount`, `bounds`, `binds`, `destroy()`. The CPU mesh stays referenced as `source`.
- `draw(pass, raster, binds, instances?)`: indexed, `vertex_index` is the vertex id, read `positions[vertex_index]`.
- `drawPulled(pass, raster, binds, instances?)`: not indexed, read `positions[indices[vertex_index]]`; `vertex_index % 3` is the corner (barycentrics, wireframe).
- `update({ positions, normals?, attribute? })`: new vertex data from the CPU, same topology. Call it outside a render pass (it submits pending work first). Without normals it calls `computeNormals()`.
- `computeNormals()`: records a GPU pass that rebuilds `normals` from the current `positions` buffer, angle weighted. Use it after your own compute shader has written `positions` (cloth, soft bodies, waves). uv seams stay smooth, hard edges stay hard.
- `binds` you pass are merged with the mesh's own `positions`, `normals`, `indices`; declare only the ones you use.

**`new Isosurface(gpu, options)`**
| option | default | |
|---|---|---|
| `dims` | 128 | samples per axis, number or `[x,y,z]` |
| `min`, `max` | ∓1 | world box |
| `field` | none | WGSL with `fn isoField(p: vec3f) -> f32` (world space). May `#include` chunks and declare bindings in **`@group(1)`**. Do not define names starting with `iso_`, or `isoU`/`IsoU`. If it also defines `fn isoAttribute(p: vec3f, n: vec3f) -> f32`, the value is stored in `positions.w` (temperature, material, …). For a sharp material border store a signed quantity and threshold it in the fragment shader; an already thresholded mask shows the triangles |
| `iso`, `inside` | 0, `'below'` | threshold; `'above'` for densities |
| `capped` | true | close the surface at the box faces |
| `lipschitz` | 0 (off) | upper bound of the field's gradient length; skips empty 4³ blocks in the bake. Too small a value makes holes |
| `exactNormals`, `refine`, `normalEps` | true, 2, 0.5 | field mode: normals from `isoField` around each vertex (`normalEps` in cells), root-finding steps per vertex |
| `channel` | `'r'` | texture mode component |
| `maxVertices`, `maxTriangles` | from dims, 2× vertices | capacity; overflow is truncated, never out of bounds |

Methods: `run({ binds, texture, iso })` records everything (call outside a render pass; a `texture` must have exactly `dims` texels), `setBox(min, max)` moves or resizes the box from the next `run()` on (move by whole cells to keep the triangulation still), `draw(pass, raster, binds)`, `drawPulled(...)`, `soup()` after `run()` fills `soupPositions`/`soupNormals` (`array<vec4f>`, 3 per triangle), `await counts()` → `{ vertices, triangles, neededVertices, neededTriangles, activeBlocks, overflow }`, `await readback()` → CPU mesh, `destroy()`.
Resources: `positions` (w = `isoAttribute` or 1), `normals` (w = gradient length), `indices`, `args`, `field` (r32float Tex, field mode), `cell`, `min`, `max`, `dims`. `args` byte offsets are in `ISO_ARGS`: `drawIndexed`, `draw`, `dispatchVertices` and `dispatchTriangles` (for `@workgroup_size(64)`), `counts` (word 24 vertices, 25 triangles). Copy `args` to another buffer before an indirect dispatch that also binds it.

Combine volumes in a field: a mesh SDF, a simulation texture or both can be sampled inside `isoField`, at any resolution. This is also how to extract a coarse simulation on a finer grid.
```js
const melt = new Isosurface(gpu, { dims: 160, min, max, field: /* wgsl */`
#include <sdf>
@group(1) @binding(0) var solid: texture_3d<f32>;
@group(1) @binding(1) var smp: sampler;
const LO = vec3f(${grid.min.map((x) => x.toFixed(6))}); const HI = vec3f(${grid.max.map((x) => x.toFixed(6))});
fn solidDistance(p: vec3f) -> f32 {                        // outside the grid: distance to the box plus the value on its face
  let q = clamp(p, LO, HI); return textureSampleLevel(solid, smp, (q - LO) / (HI - LO), 0.0).r + distance(p, q); }
fn isoField(p: vec3f) -> f32 { return smin(solidDistance(p), length(p - vec3f(0.0, 0.8, 0.0)) - 0.3, 0.15); }
fn isoAttribute(p: vec3f, n: vec3f) -> f32 { return smoothstep(0.0, 0.05, solidDistance(p)); }` });
melt.run({ binds: { solid: sdf.texture, smp: gpu.samplers.linear } });
```

**`fitGrid(meshOrBounds, { resolution: 128, padding: 4 })`** → `{ dims, min, max, cell }`, cubic cells, padding in cells.
**`new MeshSDF(gpu, { dims, min, max, signed: true })`**: `run(mesh, { triangles })` records a rebuild; `await build(mesh, { triangles, keepScratch: false })` does the same in short submissions and frees scratch memory. `mesh` is a `GpuMesh`, or any `{ positions, indices }` buffers in the same layout plus `triangles`. Results: `texture` (r32float 3D, world units, negative inside), `ids` (nearest triangle per voxel, `array<u32>`, needs scratch), `await readback()`, `releaseScratch()`, `destroy()`.
```wgsl
let d = textureSampleLevel(sdf, linearSampler, (p - lo) / (hi - lo), 0.0).r;   // bind sdf.texture and gpu.samplers.linear
```
**`new GpuScan(gpu, count)`**: `run(src, dst)` exclusive prefix sum over `array<vec4u>`; `total` holds the sum. **`triangleDistance`**: WGSL string with `closestTri(p,a,b,c)` and `triDist(p,a,b,c)`. `TRI_TABLE`, `EDGE_BASE`, `mcTableData()`: the marching-cubes table.

## How it works
- **Marching cubes** (Lorensen & Cline 1987). The 256-case table is derived in `tables.js`: on an ambiguous face the two inside corners are always separated, a rule that depends only on that face, so neighbouring cells always agree (compare Montani, Scateni & Scopigno 1994). Polygons are triangulated without diagonals inside a cube face, which keeps the shared-vertex mesh 2-manifold.
- **Extraction.** Bake the field to r32float, count edges and triangles per 4³ block, prefix-sum the counts, then dispatch two indirect passes over the active blocks only: vertices (each sample owns its +x, +y, +z edges) and indices. Buffer order does not depend on scheduling.
- **Mesh to SDF.** Every triangle writes its exact distance to samples within two cells (large triangles are cut into 8×8-column tiles through a prefix sum, so low-poly meshes stay parallel); jump flooding (Rong & Tan 2006, with extra unit passes) spreads triangle ids, and distance is always measured to the stored triangle. Sign comes from signed crossings accumulated along each axis, i.e. winding numbers, so overlapping solids read as a union (inside the overlap the distance is still measured to the nearest triangle, buried ones included); ties on edges and vertices are broken symbolically, and two of the three axes must agree.
- **CPU.** Double-reflection frames (Wang et al. 2008); Loop (1987) and Catmull & Clark (1978) with semi-sharp creases (DeRose et al. 1998); remeshing after Botsch & Kobbelt (2004); quadric simplification (Garland & Heckbert 1997); angle-weighted normals (Thürmer & Wüthrich 1998) and pseudonormal signs (Bærentzen & Aanæs 2005); cotangent operators (Meyer et al. 2003), implicit fairing (Desbrun et al. 1999), Taubin (1995); tetrahedra after isosurface stuffing (Labelle & Shewchuk 2007), simplified, so its published angle bounds do not carry over.

## Checked numerically
`node lib/mesh/test/cpu.mjs` (CPU) and `node tools/render.mjs lib/mesh/test still --w 64 --h 36 --q subframes=1 --t 0` (GPU; also executes the quick start and the `melt` snippet as printed).

| check | result |
|---|---|
| all solids: closed, 2-manifold, outward, Euler characteristic | pass (spheres 2, tori 0, plate with three holes −4) |
| volumes against closed forms | within the faceting error, e.g. box 6.00000, detail-5 icosphere −0.05 % |
| isosurface of white noise, 48³ (every ambiguous case) | 315,120 triangles, 0 boundary / non-manifold / misoriented edges |
| isosurface vertex error, sphere 64³ and torus 128³ | 3e-4 and 9e-4 cells (field mode, `refine: 2`) |
| SDF against analytic box / exact BVH, 20,000 random samples | 0 wrong signs; within two cells of the surface < 3e-5 cells; farther away at most 0.05 cells, mean < 5e-5 |
| curvature: sphere R = 2, torus | mean error 1e-5; torus mean 9e-4, Gaussian 6e-3; Gauss-Bonnet 2.00000 |
| GPU `computeNormals` against `smoothNormals` | max difference 2.4e-7 |
| `samplePoints`, 20,000 on a sphere | share in a 25 % cap 0.2502 |
| remesh 20k-triangle blob | mean smallest angle 53° (60° ideal), volume −0.16 % |
| tetrahedra | all positive; smallest dihedral 20° (torus) to 45° (box) |

## Performance
Radeon RX 9070 XT, Chrome, other jobs sharing the GPU, so treat these as approximate.

| samples | noise field with `lipschitz` + extraction | extraction from a texture | triangles | mesh to SDF, 14,400 triangles |
|---|---|---|---|---|
| 64³ | 0.3 ms | 0.3 ms | 29 k | 4 ms |
| 128³ | 0.7 ms | 0.3 ms | 118 k | 6 ms |
| 192³ | 1.4 ms | 0.4 ms | 267 k | 15 ms |
| 256³ | 2.0 ms | 0.5 ms | 474 k | 48 ms |

Memory at 256³ (computed): `Isosurface` about 200 MB, `MeshSDF` 64 MB plus 192 MB scratch. CPU: remeshing 20k to 8k triangles 1.2 s, simplifying 20k to 2k 0.8 s, `tetMesh` with 19k tets 0.6 s.
Low-poly meshes do not cost more: a 12-triangle box at 256³ takes about as long as the 14,400-triangle knot. Use `build()` rather than `run()` above 128³: its longest slice measured 17 ms at 256³ with 12 to 327,680 triangles.
Demo, cinematic 1080p with 16 sub-frames: field 590-1060 ms per frame (256×192×256 samples re-extracted every sub-frame), gallery 300 ms, topology 230 ms; `demo2` 290-530 ms (up to 3.8 s seen while other jobs held the GPU).

## Files
| file | content | needs |
|---|---|---|
| `topology.js`, `normals.js` | bookkeeping, validation, normals, tangents | nothing |
| `primitives.js`, `curves.js`, `subdivide.js`, `deform.js` | generators and modifiers | the two above |
| `bvh.js`, `sample.js`, `remesh.js`, `tet.js`, `laplacian.js` | queries, surface points, remeshing, tetrahedra, operators | the above |
| `tables.js`, `gpumesh.js`, `isosurface.js`, `meshsdf.js` | GPU half | a `Gpu` |
| `demo/` | shots `field`, `gallery`, `topology` | |
| `demo2/` | shots `creep`, `macro`: mesh → SDF → field with `isoAttribute` → isosurface, plus `samplePoints` instancing; uses only the API above and `lib/env` | |
| `test/` | checks | |

## Limits
- Marching cubes rounds off sharp edges by about a cell; features thinner than a cell vanish. Triangles can be slivers: use gradient normals (the default) for shading and `remesh` before simulation.
- `capped` closes the box with a one-cell bevel. Without it the mesh is open at the box.
- `lipschitz` must be a true bound over the whole box. In skipped blocks `field` holds one constant, so do not read distances from it far from the surface.
- r32float volumes need the `float32-filterable` feature (requested by `core/gpu.js`); there is no fallback here.
- `MeshSDF` expects closed meshes; with holes the majority vote helps (a sphere with a missing polar cap had no wrong sign away from the hole) but is not guaranteed. Distances beyond two cells are jump-flood approximations. One thin wall between samples has no inside.
- `remesh` projects onto the facets of its input, so subdivide a coarse input first. `remesh`, `simplify`, `weld` and subdivision drop uvs. `triangulate` is roughly cubic in outline size: keep outlines to a few hundred points.
- `extrude` bevels and tight `tube` bends can self-intersect when the bevel or radius exceeds the local feature size; this is not detected.
- `dispatchVertices` / `dispatchTriangles` and `soup()` are limited to 65,535 workgroups, i.e. 4.19 million elements.
- `tangents` is not MikkTSpace; do not mix it with maps baked elsewhere.
