# 46 Woven Water
Streams of water cross over and under each other as warp and weft and hold together as cloth: beads travel along the threads, the hem drips, the veil sways in the wind. Then the spell lets go. A front runs outwards, the threads go slack, neck, bead and break into drops, and the drops are called back and woven again. The interesting part is that nothing switches between a "cloth" and a "drops" model: the same one-dimensional liquid simulation on every thread makes the travelling beads and the break-up, and one implicit surface is ray traced throughout.

**Run it**: `npm run dev`, then open `/effects/46-woven-water/`. **Render it**: `node tools/render.mjs 46 video`.

## How it works
**Cloth.** An XPBD sheet (`lib/xpbd`) gives the moving surface. Threads are laid on it in material space and displaced along the normal by a rounded sine, alternating over one / under one.

**Flow along a thread.** Each thread solves the slender-jet equations for the cross-section `a = h^2` and the axial velocity `u`:
```
a_t + (a u)_z = 0
u_t + u u_z   = -(gamma / rho) K_z + 3 nu (a u_z)_z / a
K             = 1 / (h sqrt(1 + h_z^2)) - h_zz / (1 + h_z^2)^(3/2)
```
with upwind advection on a staggered grid, 7 nodes per crossing and explicit steps of 0.4 ms. While a node is held, an added pressure (the "spell") stabilises the thread and a supply term, carried along with the flow, varies its thickness. Where the front has passed both are removed, so the capillary (Rayleigh-Plateau) instability necks and pinches the thread. Thin free tips retract at the Taylor-Culick speed `sqrt(2 gamma / (rho h))`.

**Free flight.** Released nodes move ballistically with a curl-noise breeze. A mass-weighted cohesion constraint along the thread keeps each drop together. The recall is a critically damped spring to the node's place in the weave.

**Shed drops.** Separate droplets swell on a host node (preferring the hem), detach with its velocity and fall.

**Rendering.** Threads are cubic B-splines of (position, squared radius), so refraction shows no facets; continuing the squared radius below zero as a parabola closes a drop as a sphere. Fields blend smoothly where threads touch. A uniform grid is rebuilt on the GPU every sub-frame and walked with an integer DDA, then sphere traced with a bisection refinement. Paths follow up to 5 refractions or total internal reflections with exact Fresnel and Beer-Lambert absorption, adding the studio reflection at every outer hit. Later interfaces see a progressively softer studio, which stands for the footprint of the ray and keeps noise down. Travelling elliptic waves and faint ripples near the crossings are part of the field, not a normal map.

**Physical**: cloth, jet equations, curvature pressure, refraction, Fresnel, absorption. **Art-directed**: the spell, the supply term, the recall, the surface waves, and the surface tension: it is that of water in `weave`, but 40 and 70 times larger in `veil` and `unweave`, whose threads are about 2 cm thick, so that they bead as fast as small jets. Gravity on released threads is reduced to 0.8 m/s^2. Separate drops overlap or blend visually but do not exchange mass.

References: J. Eggers, T. F. Dupont (1994), *Drop formation in a one-dimensional approximation of the Navier-Stokes equation*; M. Macklin, M. Mueller, N. Chentanez (2016), *XPBD*; J. C. Hart (1996), *Sphere tracing*.

## Files
| File | Responsibility | Reusable alone? |
|---|---|---|
| `effect.js` | scenes, studio light, optical path, shots | no |
| `liquid-threads.js` | jet flow, weave placement, release, cohesion, recall | yes, needs `core/` and any grid of positions and normals |
| `shed-drops.js` | pendant drops that detach and fall | yes, needs `core/` |
| `curve-tracer.js` | grid build and WGSL `waterHit()` for liquid curves and spheres | yes, needs `core/` and `lib/mpm/scan.js` |

## Parameters
| Key | Meaning | Range | Effect |
|---|---|---|---|
| `radius` | thread radius / spacing | 0.15 - 0.34 | open net to closed cloth; thicker is slower |
| `weave` | weave height / spacing | 0.1 - 0.5 | flat to deeply interlaced |
| `bead` | initial beading | 0 - 1 | uneven start of the flow |
| `flow` | flow, spacings per second | 0 - 30 | speed of beads and waves |
| `uneven` | thickness variation fed in | 0 - 1.2 | glass-like tube at 0, lively stream at 0.8 |
| `relief` | surface waves | 0 - 0.35 | rippled refraction |
| `shed` | shed droplets | 0 - 3 | drip rate |
| `hold` | spell strength | 0.3 - 4 | beads on a string to smooth threads |
| `depth` | sea-green absorption | 0 - 4 | clear to deep green |
| `glow` | backdrop daylight | 0 - 3 | exposure of the backdrop |
| `wind` | wind | 0 - 3 | sway |

## Use it in your own project
```js
import { LiquidThreads } from './liquid-threads.js';
import { CurveTracer, tracerWGSL } from './curve-tracer.js';
const warp = 40, weft = 26, spacing = 0.045, grid = [161, 105];
// position, normal: storage buffers of vec4f, grid[0] * grid[1] vertices, row by row, from any cloth or an analytic surface
const threads = new LiquidThreads(gpu, { warp, weft, spacing, grid });
const tracer = new CurveTracer(gpu, { nodes: threads.nodes, count: threads.count, r0: threads.r0, cell: spacing * 0.5, min: [-1.1, -0.6, -0.6], max: [1.1, 1.3, 1] });
const draw = gpu.screen({ targets: ['rgba16float'], code: `#include <view>
@group(0) @binding(0) var<uniform> view: View;
${tracerWGSL(tracer.U, 1)}
@fragment fn fs(in: FsIn) -> @location(0) vec4f { let ray = cameraRay(view, in.uv, vec2f(0.5));
  let h = waterHit(ray.o, ray.d, 20.0, 1.0); return vec4f(select(vec3f(0.0), h.n * 0.5 + 0.5, h.hit), 1.0); }` });
// every step; the radii of the two fronts are in metres of cloth, negative = nothing released
threads.update(dt, { position, normal, flow: 0.4, tension: 70, origin: [0.7, 0.5], tear: -1, knit: -1 }, time);
// every frame
tracer.build(); draw.full({ view, ...tracer.binds }, target);
```
Inside the liquid, call `waterHit` with `sgn = -1` to find the way out.

## Performance
Measured with `tools/render.mjs` on a Radeon RX 9070 XT that other jobs were also using, 1920x1080, one frame including simulation.

| Quality | Shot | ms/frame |
|---|---|---|
| cinematic (14 sub-frames, 5 bounces) | weave | 1870 |
| cinematic | veil | 2810 |
| cinematic | unweave | 870 - 1120 |
| high (6 sub-frames, 8 bounces) | unweave, burst | 400 |
| preview (75 % scale, 6 bounces) | unweave, still | 121 |

The preview figure is a single cold frame; interactive frame rate was not measured. GPU memory is estimated from buffer sizes at below 0.3 GB. Turn down first: `subframes`, then `bounces`, then `scale`.

## Limits and ideas
- Where several folds overlap, high-order paths alias into fine sparkle; more sub-frames clean it up.
- Drops do not collide or merge physically, and no thin film spans the meshes.
- The studio is analytic: the cloth casts no caustics on surroundings.
- Fast drops can show separate sub-frame images; raise `subframes`.
- Ideas: a film between neighbouring threads, twill or satin patterns, a splash where drops land.
