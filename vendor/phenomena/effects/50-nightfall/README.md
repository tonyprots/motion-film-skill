# 50 Nightfall
The night is a cloth with holes in it, hung in front of a morning. A figure on a spit of rock pulls the thread that closes its seam: a line of daylight opens in the sky, the stars are drawn aside like a stage curtain, the nails let go, and the night comes down over the mountains and lies there, still glittering, in the sunrise. Nothing in the shot is a painted night sky: the renderer only knows a bright dawn, and darkness is what is left of it after a layer of simulated fabric.

**Run it**: `npm run dev`, then open `/effects/50-nightfall/`. **Render it**: `node tools/render.mjs 50 video`.

| Shot | Length | What happens |
|---|---|---|
| `seam` | 4 s | Telephoto on the moon. The weave shows, the seam splits it, the moon turns out to be the sun |
| `hero` | 13 s | The master: still night, slit of light (2.0 s), curtain drawn (2.7 to 5.5 s), nails let go (5.0 to 7.5 s), night settles on the range (about 10.5 s), silence |
| `after` | 4 s | Low and close: the last of the sheet falls over an island and comes to rest |

## How it works
**Cloth.** Two panels of 512 x 512 vertices in `lib/xpbd` (XPBD with small sub-steps, 1/960 s, self collision, one-sided tethers; Macklin, Mueller, Chentanez 2016, *XPBD*; Macklin et al. 2019, *Small Steps in Physics Simulation*). The cloth is 1.6 times wider than the sky it covers. While it is "sky" every vertex is pinned to a flat, slightly leaning wall. A compute kernel then owns the pins:
1. *Tug*: the seam opens from the top; a wave runs outwards from it and gathers the spare width into pleats.
2. *Hang*: the body of the cloth is unpinned behind that wave. Only nails along the top edge hold it, so gravity makes the swags.
3. *Draw*: a palm-sized patch on each side of the seam is moved outwards and up. All folds that radiate from it are simulated.
4. *Drop*: nails go one after the other from the seam outwards, a wind from behind carries the sheet onto the mountains (terrain signed distance as collider).

Spare width falls to zero towards the seam, so the free edge hangs clean; for display the seam and top edge are additionally relaxed along their length by a Gaussian that fades out within a few columns (`hem` kernel), as a sewn hem does not zigzag at vertex scale.

**Night by transmission.** Each cloth fragment adds an optical depth `tau = weave / |n.v|` to an additive target. The composite is `sky * exp(-sigma * sum(tau))`, Beer-Lambert through any number of layers. That is why pleats, seen at a grazing angle, and folded-back edges are darker, why single layers glow, and why the moon is simply the sun seen through the weave. The Milky Way is a thinner region of the cloth.

**Stars** are pinholes stored as barycentric positions on the simulated mesh. They pass the light behind the cloth unfiltered, dimmed only by other layers in front or behind, so they stretch, bunch and fall with the fabric.

**Light.** Every sub-frame renders shadow maps for the sun and four other directions of the dome, with separate opaque and cloth layers, so cloth tints instead of blocks. Over 16 sub-frames that is 64 sky directions. The mist is ray-marched through the same maps. The lake is a true mirrored second render, perturbed by a wave slope field.

**Land.** Ridged noise, then 220 iterations of stream-power incision with multiple-flow drainage and talus creep.

Physical: cloth dynamics, contact, transmission, shadowing. Art-directed: gravity (1.5 units/s^2 for a sheet 14.5 units high; it sets the apparent size), the kinematic pleats before release, the two "hands" that draw the curtain, dye density that falls from sigma (5.3, 4.6, 3.55) to (3.5, 2.65, 1.6) as the dawn wins, stars that keep glowing once the cloth lies on the ground, and the sun, drawn larger than life.

## Files
| File | Responsibility | Reusable alone? |
|---|---|---|
| `effect.js` | scene, story times, cameras, parameters | no |
| `sky-cloth.js` | two-panel curtain: pleats, nails, draw, drop, hem | yes (`core/gpu.js`, `core/wgsl/`, `lib/xpbd`) |
| `sky-light.js` | soft skylight from sub-frame shadow maps with translucent occluders | yes (`core/gpu.js`, `core/math.js`) |
| `terrain.js` | eroded heightfield plus matching collider | yes (`core/`) |
| `renderer.js` | sky, land, lake, figure, layered cloth, stars, thread, mist | needs the three modules above |

## Parameters
| Key | Meaning | Range | Impact |
|---|---|---|---|
| `gravity` | fall speed (restarts) | 0.3 to 4 | low = larger sky |
| `breeze` | wind from behind | 0 to 5 | above 2 the cloth sails off the mountains |
| `across` | seconds until all nails are gone | 0.2 to 8 | long = peeling, short = one drop |
| `reach` | how far the curtain is drawn | 0 to 10 | 0 = the seam only falls open |
| `slit` | first opening of the seam | 0 to 0.5 | |
| `weave` | cloth density | 0.3 to 2 | 0.3 is gauze, 2 is velvet |
| `stars`, `ember` | star brightness hanging, and lying in daylight | 0 to 5 | |
| `haze`, `sheen`, `ripples` | mist, satin highlight, lake waves | 0 to 4, 5, 4 | |

None of these changes the cost noticeably. Cost is set by the quality keys `nu`, `nv` (cloth grid), `shadow`, `dirs`, `stars`, `mirror`, `land`.

## Use it in your own project
```js
import { SkyCloth } from './sky-cloth.js';

const curtain = new SkyCloth(gpu, { nu: 256, nv: 256, width: 3, length: 4, back: 0, base: 0.02, lean: 0,
  pleat: 0.3, hem: 0.5, nail: 0.6, grab: 1.3, gravity: 4 });          // add `terrain` to give it something to land on
// every update, any dt
await curtain.advance(dt, { tug: 1, drop: 1.6, sweep: 2, fall: 5, reach: 1.4, rise: 0.2 }, 0.5);
// draw: indexed triangles, vertices pulled from storage buffers
raster.drawIndexed(pass, { pos: curtain.vertices, nrm: curtain.solver.normal, uvs: curtain.solver.uv }, curtain.solver.index, curtain.solver.indexCount);
```
Without `terrain` nothing stops the cloth after the drop.

## Performance
Radeon RX 9070 XT, shared with other jobs, simulation included, from `tools/render.mjs`.

| Quality | Resolution | Cloth | Sub-frames | ms/frame |
|---|---|---|---|---|
| preview | 1280 x 720 | 2 x 192^2 | 1 | 17 |
| high | 960 x 540 | 2 x 320^2 | 6 | about 80 |
| cinematic | 1920 x 1080 | 2 x 512^2 | 16 | 210 to 310 (up to 1250 while other jobs ran) |

GPU memory is roughly 0.7 GB at cinematic quality (estimate from buffer and texture sizes). Turn down first: `nu`/`nv`, then `shadow`, then `mirror`.

## Checks
The same frame rendered twice is byte-identical. All shots run without GPU errors. Slow motion at 0.1x stays smooth. Two sets of parameter extremes ran without NaN or blow-up.

## Limits and ideas
- The two panels start as near mirror images; in the first second of the draw the symmetry is visible.
- Where the sheet collapses on itself, folds are limited by the vertex spacing (0.03 to 0.05 units), and small angular crumples remain on folded-back edges.
- Only the nearest cloth layer contributes reflected light; the others only absorb.
- Preview and cinematic grids fold differently in detail, because the fall is chaotic.
- The two hands are invisible; only the left one is tied to the thread.
- Ideas: threads that fray from the seam, tearing along the seam with `tearStrain`, a second colour of night underneath.
