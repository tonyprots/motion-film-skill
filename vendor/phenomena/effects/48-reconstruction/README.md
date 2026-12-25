# 48 Matter Reconstructing Itself
A blue-and-white dragon vase lies smashed on a black floor. Spilled gold wakes first: beads heat up and rise. Then the sherds tremble, leap off the ground and hang in the air; they whirl, find their neighbours and lock, and molten gold runs along every crack and cools to solid metal. The gold is the only warm light in the room: it shines from inside the half-built vase, through the gaps and through the porcelain itself.

**Run it**: `npm run dev`, then open `/effects/48-reconstruction/`. **Render it**: `node tools/render.mjs 48 video`.

| Shot | Length | What happens | Best moment |
|---|---|---|---|
| `tremble` | 3.6 s | floor level; beads rise, time thickens, the sherds lift off and hang | 1.3-2.9 s |
| `hero` | 7 s | push-in and orbit; the cloud becomes a vase, the last sherd carries the dragon's eye | 2.6-5.2 s |
| `seam` | 3.6 s | macro; a sherd clicks home and gold runs up both cracks, then cools | 0.8-2.2 s |

## How it works
1. **Vase** (`vase.js`): a Hermite profile turned into a parametric shell (angle, arc length) with wall thickness. The decoration (`porcelain-paint.js`) is drawn with Canvas 2D brush strokes into one 8-bit cobalt channel; the shader absorbs light through it.
2. **Fracture** (`shell-fracture.js`): brittle shells break hierarchically, a crack stops at an older crack, so junctions are T-shaped (Voronoi cells do not look like pottery). The largest piece is split again and again by a noisy surface, clipping triangles exactly, so both sides of a crack share vertices. The cuts are kept as a network of polylines.
3. **Reversed shatter** (`assembly.js`, `recordShatter`): a real rigid-body simulation (`lib/rigid`) bursts the vase, lets it settle and shakes the floor. It is recorded at 240 Hz and played backwards through a time curve that slows almost to a stop.
4. **Assembly** (`recordAssembly`): every sherd is a rigid body pulled by a damped spring to a moving goal (whirl, approach, hover, slot): `a = w^2 (goal - x) - 2 z w v`, with stiffness rising near the slot. Sherds lag, overshoot, push each other apart and knock their neighbours on landing. A few arrive twisted and correct themselves.
5. **Metal** (`flowTimes`, `porcelain.js`): arrival time at each crack node is a shortest path (Dijkstra) at a given speed, waiting until both sherds are home. The seam is a ribbon with a meniscus profile, a swollen front, an oxide skin that drifts with the stream and a cooling curve `h = 1 / (1 + (age / T)^2.4)`.
6. **Light**: the heat of all crack nodes is summed every sub-frame into one shadow-casting point light at its centre of heat inside the vase. Close up, ten small lamps follow the two running seams instead.
7. **Room** (`stage.js`): one cold spot behind the subject, cut by broken shutter blades that lie along the line of sight, so the haze shows clean shafts.

**Physical**: the shatter, the spring dynamics, the crack topology, shadows, translucency through the wall, volumetric shadowing. **Art-directed**: the assembly goals, the speed and temperature of the metal (real gold would freeze on cold porcelain at once), the flash as the last sherd lands, and the gold colour, which is tuned rather than taken from a blackbody curve. The metal does not solve a fluid equation.

## Files
| File | Responsibility | Reusable alone? |
|---|---|---|
| `effect.js` | shots, choreography, light of the metal | no |
| `stage.js` | room, haze, lamps | no |
| `vase.js` | thrown-pot profile as a parametric shell | yes, no dependencies |
| `porcelain-paint.js` | cobalt dragon and border patterns on a canvas | yes, needs a profile |
| `shell-fracture.js` | fractures any parametric shell, returns mesh, sherds, crack network | yes (`core/math.js`, `lib/mesh/deform.js`) |
| `assembly.js` | reversed shatter, guided assembly, metal arrival times | yes (`core/math.js`, `lib/rigid`) |
| `porcelain.js` | sherd and seam materials for `lib/raster` | yes (`lib/raster`) |
| `motes.js` | porcelain crumbs and gold beads | yes (`lib/raster`, `assembly.js`, `porcelain.js`) |

## Parameters
| Key | Meaning | Range | Impact |
|---|---|---|---|
| `sherds` | number of pieces (rebuild) | 30-260 | character of the break; more = longer set-up |
| `spread` | size of the cloud (rebuild) | 0.4-1.5 | framing |
| `flow` | speed of the metal, m/s (rebuild); `seam` uses its own 0.13 | 0.05-1.5 | how long seams stay hot |
| `width` | seam half width, mm | 0.5-4 | boldness of the gold |
| `glow` | radiance of fresh metal | 0-80 | above 30 the seams turn white |
| `core` | light cast by the metal | 0-4 | lantern effect |
| `cooling` | time constant, s | 0.1-4 | length of the glowing trail |
| `cobalt` | pigment strength | 0-4 | pale wash to near black |
| `key`, `haze` | cold shaft, fog density | 0-3, 0-4 | mood; `haze` 0 skips the fog pass |
| `crumbs`, `beads` | small debris (rebuild) | 0-4000, 0-2000 | CPU time per sub-frame |

## Use it in your own project
```js
import { SceneRenderer } from './lib/raster/index.js';
import { VaseProfile } from './effects/48-reconstruction/vase.js';
import { paintVase } from './effects/48-reconstruction/porcelain-paint.js';
import { fractureShell } from './effects/48-reconstruction/shell-fracture.js';
import { recordAssembly, flowTimes } from './effects/48-reconstruction/assembly.js';
import { PorcelainVase } from './effects/48-reconstruction/porcelain.js';

// inside create({ gpu, view, width, height }) of an effect
const profile = new VaseProfile(), art = paintVase(profile, { width: 4096 }), size = [art.width, art.height];
const paint = gpu.texture({ size, format: 'rgba8unorm' });
gpu.device.queue.copyExternalImageToTexture({ source: art.canvas }, { texture: paint.handle }, size);

const broken = fractureShell(profile, { count: 80, seed: 3, nA: 384, nS: 288 });
const { track, lock } = recordAssembly(broken.sherds, { duration: 8, first: 1, span: 3 });
const speed = 0.4, r = new SceneRenderer(gpu, { width, height, aoRadius: 0.09 });
r.lights = [{ type: 'spot', position: [2, 3, 2], target: [0, 0.35, 0], intensity: 60, angle: 15 }];
const vase = new PorcelainVase(gpu, r, broken, paint);
vase.setSchedule(lock, flowTimes(broken, lock, { speed }), speed);
const poses = new Float32Array(broken.sherds.length * 8);

return { render({ target, time, sub, camera }) { track.sample(time, poses); vase.setPoses(poses); r.render({ view, target, time, sub, camera }); } };
```
`fractureShell` takes any object `{ length, point(a, s) -> { p, n, w } }`, so bowls, helmets or eggs work too.

## Performance
Radeon RX 9070 XT, measured while other jobs were using the same GPU. Times are averages over short runs and include first-frame pipeline compilation, so a full shot is cheaper per frame.

| Quality | Shot | ms/frame |
|---|---|---|
| cinematic, 1920x1080, 28 sub-frames | `tremble` (16 frames) | 913 |
| | `hero` (30 frames / 16 frames) | 639 / 798 |
| | `seam` (16 frames) | 1461 |
| preview, 1280x720 at 0.75 scale | `hero` (12 frames) | 583, almost all compilation; steady-state rate not measured |

Set-up takes about 4-8 s per shot (painting, fracture, rigid simulation). GPU memory was not measured; the largest single item is the 8K cobalt texture with mips. Turn down first: `subframes`, then `shadowSize`, then `lattice`.

Checked: identical output for two renders of the same frame, and no GPU errors at the extremes of the parameters above.

## Limits and ideas
- Sherds repel each other as spheres while flying, so brief interpenetration is possible in the dense phase.
- `tremble` ends with sherds hanging in positions that differ from the first frame of `hero`; it relies on the cut.
- Seams are ribbons on the outside only: the inside of the vase shows bare cracks.
- The metal lights the porcelain through grouped point lights, not true area lighting; in the macro faint round reflections can be seen in the glaze.
- The dragon is drawn graphically and looks like a print rather than a brush at very close range.
- Ideas: a real thin-film flow along the cracks, gold wetting the inner wall, other shells through the same fracture code.
