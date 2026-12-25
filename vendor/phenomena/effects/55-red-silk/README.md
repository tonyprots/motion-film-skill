# 55 Red Silk
A great sheet of crimson satin is thrown across a dark stage. For a heartbeat it hides everything, then the wind presses it onto a sculpture and it becomes the sculpture's dress, with a train that keeps flying in slow motion. In the close shot the same silk moulds itself over a face. The cloth is simulated, the sculpture is one distance function used both as collider and as visible geometry, and the only choreography is the wind.

**Run it**: `npm run dev`, then open `/effects/55-red-silk/`. **Render it**: `node tools/render.mjs 55 video`.

| shot | length | what happens |
|---|---|---|
| `hero` | 5 s | sheet sweeps in and covers the figure (0 to 1 s), head and arm come free (1.1 s), the sheet becomes a gown (1.6 s), train billows and settles (to 5 s). Time runs at 0.55x, then about 0.2x |
| `close` | 4.5 s | silk fills the frame, a face appears in it (0.6 s), the cloth streams off the head. Time runs at 0.24x, then about 0.12x |

## How it works
**Cloth.** `lib/xpbd`: extended position based dynamics with one constraint sweep per 1/6000 s sub-step (Macklin, Mueller, Chentanez 2016, *XPBD*; Macklin et al. 2019, *Small Steps in Physics Simulation*). 576 x 420 vertices for 4.4 x 3.2 m in `hero`, 640 x 504 for 1.9 x 1.5 m in `close`, with self collision and friction. The sheet starts in isometric pleats: the walk along the thread keeps its length, so no strain is stored at the start.

**Air.** Quadratic drag on every triangle, `F = 1/2 rho Cd A |v_n| v_n`, against a wind `u(x, t) = stream + eddies(x - stream t)`: two octaves of gradient noise that travel with the stream. At 90 g/m2 a 4 m/s wind outweighs gravity several times, which is why it can hold a dress up.

**Figure.** Rounded cones and ellipsoids joined with a smooth minimum. The solver evaluates the function per vertex and sub-step; `lib/mesh` turns the same function into triangles. There are two heads: a stylised one that is seen uncovered, and one with features that is only seen through silk.

**Satin.** Long floating threads give a highlight that is tight across the thread and wide along it: anisotropic GGX with the tangent taken from the material coordinates. Thread ribs (0.55 mm), binding points and slubs perturb the normal and fade out before they would alias. The back of the cloth is matt.

**Stage.** `lib/raster`: raking key from the left, two back lights, weak frontal fill, thin haze, lacquered boards with traced mirror reflections.

**Physical**: cloth, contact, friction, drag, light transport of the direct lamps. **Art-directed**: the wind is a prescribed field and does not flow around the body; `cling` is an extra pull towards the figure within 2.5 to 3 cm (60 m/s2 in `hero`, 1200 m/s2 in `close`, like wet silk); in `close` the weave may stretch (60 N/m), otherwise it could not follow a nose; thread pitch is coarser than real satin so it can be resolved; light passing through the cloth is an approximation.

## Files
| file | responsibility | reusable alone? |
|---|---|---|
| `silk.js` | `Silk`: pleated start pose, wind, cling, solver. `satin()`: material options | yes (`lib/xpbd`, `core`); the material needs `lib/raster` |
| `figure.js` | `figureWGSL` with `figureSDF`, `figureBust`, heads; `figureMesh()` | yes (`lib/mesh`); the WGSL needs nothing |
| `stage.js` | renderer, environment, boards, curtain, plinth | with `lib/raster` |
| `effect.js` | shots, lamps, parameters | no |

## Parameters
| key | meaning | range | impact |
|---|---|---|---|
| `wind` | speed of the stream | 0.3 to 1.8 | how hard the sheet is thrown and held up |
| `eddies` | turbulence | 0 to 2.5 | more and smaller billows |
| `bend` | bending stiffness, N m | 0 to 1e-4 | low values crinkle like foil, high values give broad folds. Rebuilds |
| `density` | kg/m2 | 0.04 to 0.4 | heavy cloth falls instead of flying. Rebuilds |
| `friction` | cloth on figure | 0 to 1 | how well the gown holds on. Rebuilds |
| `cling` | adhesion | 0 to 2 | readability of the body under the cloth |
| `gloss`, `weave` | satin roughness, thread relief | 0.15 to 0.7, 0 to 2 | look only |
| `key`, `rim`, `haze` | lamps and haze | 0 to 3, 0 to 3, 0 to 4 | look only |

Checked at two combined extremes in `hero` (all strong and light; all weak and heavy) and at the strong one in `close`: nothing blew up. With weak wind, heavy cloth, no friction and no cling the sheet slides off the figure onto the floor. The effect of each slider alone and its cost were not measured. The simulation is chaotic: any change of a simulation parameter gives a different set of folds.

## Use it in your own project
```js
import { Colliders } from '../../lib/xpbd/index.js';
import { SceneRenderer } from '../../lib/raster/index.js';
import { Silk, satin } from './silk.js';
import { figureWGSL, figureMesh } from './figure.js';

const colliders = new Colliders(); colliders.extra(figureWGSL); colliders.plane(0);
colliders.add({ sdf: 'return figureSDF(p);' });
const size = { width: 3, height: 2.6 };
const silk = new Silk(gpu, { ...size, nu: 320, nv: 280, density: 0.09, bend: 2.5e-5, friction: 0.3, substep: 1 / 5000, colliders,
  center: [0, 1.6, 1.5], right: [1, 0, 0], up: [0, 1, 0], wind: { stream: [0, 0.6, -4], eddies: 1.5 }, velocity: [0, 0, -3, 0] });

const r = new SceneRenderer(gpu, { width, height });   // then set lights and environment as in lib/raster/README.md
r.add({ mesh: await figureMesh(gpu, { shrink: 0.002 }), material: r.material({ albedo: [0.03, 0.03, 0.03], roughness: 0.35 }) });
r.add({ mesh: silk.mesh, material: r.material(satin(size)) });

// every frame
silk.setWind({ gust: 1 }); silk.advance(dt); r.render({ view, target, time, sub, camera });
```

## Performance
Radeon RX 9070 XT shared with other jobs; averages printed by `tools/render.mjs`, simulation included.

| shot | quality | ms per frame |
|---|---|---|
| `hero` | cinematic, 1920 x 1080, 20 sub-frames | 474 from 2.3 s, 765 from 1.0 s (12 consecutive frames each) |
| `close` | cinematic, 1920 x 1080, 20 sub-frames | 414 from 2.0 s, 242 from 1.0 s (12 consecutive frames each; the machine was shared, so expect this spread) |

Isolated stills cost more per frame because pipeline compilation is counted in (up to 2.2 s for a single frame). Interactive frame rate was not measured. GPU memory was not measured (`silk.solver.memory` reports the solver's buffers in bytes). Turn down first: `detail` (grid size), then `shadowSize`, `subframes`, `substep`.

## Limits and ideas
- The wind ignores the body, so there is no wake and no vortex shedding behind the figure.
- At the cinematic grid the smallest fold in `hero` is about 2 cm. Finer wrinkles need a finer grid.
- On coarse grids a sharp feature can poke through between vertices. The visible sculpture is drawn 2 mm (`hero`) or 7 mm (`close`) inside its collider for that reason.
- Cloth that is stretched tight in `close` looks closer to jersey than to woven silk.
- Repeating a command gives identical images. A still and a video frame at the same time can differ in their folds, because the simulation is stepped in different slices before the frame.
- Lamps close to thin folds need a small `maxBlur`, otherwise the wide blocker search of the soft shadows turns into speckle.
- Ideas: couple the air to `lib/fluid3d`, let the sheet slide off the face, a second sheet.
