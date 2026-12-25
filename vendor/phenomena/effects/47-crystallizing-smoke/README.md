# 47 Smoke Crystallizing into Solid
A curl of smoke rises, rolls into a scroll and freezes: a white front climbs through the gas, leaving solid glass that slowly clears until the smoke that made it can be seen hanging inside. The sculpture is not modelled. Its geometry is the simulated density at the moment the front passed, its facets are a simplification of that surface, and the haze inside the glass is the frozen density itself.

**Run it**: `npm run dev`, then open `/effects/47-crystallizing-smoke/`. **Render it**: `node tools/render.mjs 47 video`.

Shots: `hero` (smoke to glass, 5.4 s), `macro` (the front crossing the scroll, 4.6 s), `light` (a warm light climbs behind the finished piece, 4 s).

## How it works
1. **Smoke.** `lib/fluid3d` solves the incompressible Euler equations with buoyancy on a 1.7 x 1.45 x 0.64 m grid (cells of 5.7 mm in cinematic quality). A thin slot emits a sheet of smoke. Moving vortices, shed alternately left and right, pull the gas towards `v = sum of U (r/R) exp(1/2 - r^2/2R^2)` with a relaxation force, and the sheet winds itself into scrolls.
2. **Front.** `freeze.js` solves an arrival time `T` with `|grad T| = 1/s` on the same grid, by repeated relaxation over 26 neighbours. The speed `s` depends on density and on a grain noise, and is zero in clear air, so the front follows the smoke. Each cell stores the density and velocity it had when the front arrived; gas behind the front is removed. The simulation runs once to find the frozen field, then rewinds and plays again for the camera, so the geometry is known before it appears.
3. **Solid.** `solid.js` blurs the frozen density slightly, extracts it with naive surface nets, keeps the large connected parts and reduces the mesh to 7000 triangles by quadric edge collapse (Garland and Heckbert 1997). Flat shading of large triangles gives the facets. At time `t` the solid is { inside the mesh } ∩ { T < t }; the ray tracer finds the second boundary by marching `T` inside the mesh.
4. **Crystals.** `crystals.js` grows quartz-like points (hexagonal prism plus rhombohedral caps, an intersection of six slabs) from the surface, clustered by Voronoi grain and aligned with the flow.
5. **Glass.** Every pixel follows one deterministic path through solid, crystals and air: Fresnel, Snell refraction, total internal reflection above a reflectance of 0.6, up to 18 segments. Overlapping bodies count as one solid, so rays do not bend between them. Inside, Beer-Lambert absorption and single scattering are integrated through the frozen density. Sub-frames carry three spectral bands with different indices, for dispersion.

**Physical**: gas motion, front propagation, refraction, absorption. **Art-directed**: the vortices that shape the plume, smoke turning into solid at all, white fresh solid clearing with age, facets from mesh simplification rather than crystallography, the diffuse part of the glow inside the glass. Reflections spawn no secondary rays into the sculpture; they see only the studio. The light panels are visible in the glass but hidden from the lens.

References: Fedkiw, Stam, Jensen, *Visual Simulation of Smoke* (2001); Sethian, *A Fast Marching Level Set Method for Monotonically Advancing Fronts* (1996), for the arrival-time formulation; Gibson, *Constrained Elastic Surface Nets* (1998); Garland, Heckbert, *Surface Simplification Using Quadric Error Metrics* (1997).

## Files
| File | Responsibility | Reusable alone? |
|---|---|---|
| `freeze.js` | gas that can be frozen, rewind, list of frozen cells | yes (`lib/fluid3d`, `core`) |
| `solid.js` | frozen cells to faceted mesh, BVH, growing-solid ray tracing in WGSL | yes (`lib/mesh`, `boxbvh.js`, `core` noise chunk) |
| `crystals.js` | crystal growth on a density field, BVH, WGSL tracing; optional rigid chunks (not used here) | yes (`boxbvh.js`, `core`) |
| `boxbvh.js` | binned-SAH BVH over boxes | yes (none) |
| `scene.js` | studio, glass paths, compositing | no |
| `effect.js` | plume, parameters, shots | no |

## Parameters
| Key | Meaning | Range | Impact |
|---|---|---|---|
| `smoke` | smoke opacity | 0.1-3 | look only |
| `frontSpeed` | front speed, m/s (not `macro`, which sets its own) | 0.2-2 | slow values leave part of the plume unfrozen; rebuilds |
| `size` | crystal length, mm | 30-220 | rebuilds |
| `count` | crystal seeds, thousands (under half survive clustering) | 0-5 | more crystals, slower rays; rebuilds |
| `facets` | triangles of the solid, thousands | 0.5-20 | low = cut gem, high = smooth ice; rebuilds |
| `order` | crystal alignment | 0-1 | rebuilds |
| `ior` | refractive index | 1.2-2.4 | look only |
| `dispersion` | index spread between bands | 0-0.1 | needs 3 or more sub-frames |
| `milk` | smoke left in the glass | 0-500 | 0 = clear glass |
| `key`, `rim` | warm and cool light | 0-3 | look only |

## Use it in your own project
Turn any density into a growing faceted solid (this code is run as a test: a sphere-like blob, shaded by its normals).
```js
import { buildSolid, FrozenSolid } from './solid.js';

const size = [48, 48, 48], h = 0.02, min = [-0.48, 0, -0.48], list = [];
for (let z = 0; z < 48; z++) for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) {
  const r = Math.hypot(x - 24, y - 24, z - 24) * h; if (r < 0.3) list.push([x + 48 * (y + 48 * z), 1, y * h]); // cell, density, arrival time
}
const cells = new Float32Array(list.length * 12), ids = new Uint32Array(cells.buffer);
list.forEach(([i, rho, time], k) => { ids[k * 12] = i; cells[k * 12 + 1] = rho; cells[k * 12 + 2] = time; });
const solid = new FrozenSolid(gpu, buildSolid(cells, { min, h, size, triangles: 300 }));
const pass = gpu.screen({ label: 'solid', code: `
  #include <view>
  #include <noise>
  @group(0) @binding(0) var<uniform> view: View;
  ${solid.wgsl(0, 1)}
  @fragment fn fs(in: FsIn) -> @location(0) vec4f { let r = cameraRay(view, in.uv, vec2f(0.5)); let s = solNext(r.o, r.d, 1e3); return vec4f(select(vec3f(0.0), s.normal * 0.5 + 0.5, s.id >= 0), 1.0); }` });
// each frame
solid.update({ now: time }); pass.full({ view, ...solid.binds }, target);
```
With real smoke: `gas.step()`, `gas.mark()`, `gas.ignite()`, more steps, `await gas.cells()`, then `gas.replay()`; see `effect.js`.

## Performance
Radeon RX 9070 XT, GPU shared with other render jobs, so times are upper bounds.

| Quality | Resolution | Sub-frames | ms/frame |
|---|---|---|---|
| preview | 1280x720 | 1 | 28 |
| cinematic, `hero` | 1920x1080 | 18 | 1200-2100 |
| cinematic, `macro` | 1920x1080 | 18 | 1500-2500 |
| cinematic, `light` | 1920x1080 | 18 | 1900-2100 |

Start-up takes 25-45 s, mostly not simulation: in preview quality the freeze run took 0.2 s and building the geometry 1.2 s; the rest is attributed to compiling the glass shader (not profiled separately). GPU memory is estimated at 1.5 GB in cinematic quality. Turn down `subframes` first, then `paths`, then `voxel`.

## Limits and ideas
- The solid does not break; a crack and falling fragments would need the mesh cut into closed chunks (`crystals.js` already supports moving chunks).
- Shadows and light inside the glass come from the smoke's low-resolution light volume: no caustics on the floor.
- Very thin veils become films with ragged edges, and sharp facets can glint for a single frame.
- Different `voxel` sizes give a different plume, so preview and cinematic sculptures differ in detail.
- Detached grains appear just ahead of the front; they join it within a few frames.
