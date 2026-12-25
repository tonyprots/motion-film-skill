# 51 Sparks
An abrasive cut-off saw bites into a steel tube on the wet floor of a dark workshop. Every spark is a burning iron droplet that is simulated: it leaves along the rim of the disc, is slowed by the air, heats up as it oxidises, may burst into a star of fragments (which may burst again), bounces off the floor and the saw, and dies. The spray is the main light of the scene: it falls on the floor, reflects in the puddles and glows in the haze.

**Run it**: `npm run dev`, then open `/effects/51-sparks/`. **Render it**: `node tools/render.mjs 51 video`.

| shot | length | what happens |
|---|---|---|
| `hero` | 5 s | Low over the wet floor. The jet is already running, the saw is pressed harder at about 1.2 s and the spray grows, then time slows around 3.0 to 3.7 s and the bursts hang in front of the windows. |
| `bite` | 5 s | 20 times slow motion, half a metre from the cut. Threads leave the glowing rim and split into stars. |

## How it works
**Droplets** (`sparks.js`). A compute pass integrates every droplet with fixed-order explicit steps of at most 1.25 ms:

- Drag of a small sphere at finite Reynolds number (Schiller and Naumann 1933): `k = 18 mu / (rho d^2) (1 + 0.15 Re^0.687)`, applied exponentially, plus gravity and a weak air-noise field. This is why 0.2 mm droplets cross the room and 0.06 mm fragments stop within centimetres.
- Heat: oxidation releases a fuel store over 55 ms, convection removes heat with a time constant that grows with `d^2`, radiation with `T^4`. Sparks therefore brighten in flight before they fade.
- Carbon: a fraction of the droplets carry a fuse. When it runs out, the droplet releases 9 fragments, and some of those release 3 more. Fragment slots are fixed per parent, and generations are updated from last to first, so no atomics are needed and a run repeats exactly.
- Collisions with the floor and axis-aligned boxes: restitution, friction and scatter grow with impact speed. Some impacts shatter the droplet, and a droplet that comes to rest loses its heat to what it touches.

**Drawing**. Each sub-frame draws the segment flown during that sub-step as a disc swept at constant speed. A pixel receives the fraction of time the disc covers it, which has a closed form (chord length over path length), so neighbouring sub-steps join without beads. The lens blur is part of the disc radius, with energy conserved, so out-of-focus sparks are smooth discs, not sixteen ghosts. Colour is a three-wavelength Wien law.

**Light on the place**. Sparks below 0.22 m are splatted into a floor irradiance map with the exact point-source law. All sparks are also drawn mirrored in the floor into a half-resolution image with mips; the floor material samples it along perturbed reflection rays, using the mean spark height stored in alpha to decide how far a rough floor blurs. The higher part of the jet lights the floor through three analytic sources. The saw, the tube and the haze are lit by shadowed point lights at the cut and in the spray. The room, its shadows, planar reflections and haze come from `lib/raster`.

**Physical or art-directed?** Drag, gravity, burst topology and the streak exposure follow physics. Ejection speed (about 10 m/s; the rim of a real saw runs near 80) is chosen for the picture. The brightness exponent of the Wien law is softened to 0.85 so cooling sparks stay visible. The `tail` parameter lengthens streaks by a few milliseconds beyond the shutter, standing in for the glowing oxide wake and for a longer exposure in slow motion. The lights that stand in for the spray follow the feed rate, not a sum over particles. Sparks very close to the lens fade out instead of becoming frame-sized discs.

## Files
| file | responsibility | reusable alone? |
|---|---|---|
| `sparks.js` | simulation, streak renderer, mirror image, floor light map | yes: `core/gpu.js`, `core/math.js`, `core/wgsl/` |
| `workshop.js` | saw, steel, floor, room, materials and lights | with `lib/raster`; expects the two spark textures |
| `effect.js` | shots, parameters, wiring | no |

## Parameters
| key | meaning | range | impact |
|---|---|---|---|
| `rate` | sparks per second | 500 to 13000 | density. Keep `rate` x 1.3 below the ring size (`parents`) x 0.8 |
| `speed` | ejection speed, m/s | 3 to 18 | reach and streak length |
| `spread` | width of the jet | 0.2 to 3 | |
| `burst` | fraction that explodes | 0 to 1 | low looks like iron, high like tool steel |
| `bounce` | restitution | 0 to 0.9 | |
| `size` | droplet size factor | 0.6 to 1.8 | larger flies further and glows longer |
| `brightness` | spark radiance | 0.1 to 4 | |
| `light` | spark light on the room | 0 to 4 | |
| `tail` | extra streak length, ms | 0 to 20 | |
| `water` | puddle level | -0.6 to 0.6 | dry floor to flooded |
| `dusk` | window light | 0 to 4 | |
| `haze` | fog density | 0 to 4 | 0 skips the fog passes |

## Use it in your own project
```js
import { Sparks } from './effects/51-sparks/sparks.js';

const sparks = new Sparks(gpu, { wheel: [0, 0.3, 0], wheelRadius: 0.19, contact: 0.4, boxes: [{ min: [-1, 0, -1], max: [0, 0.1, 1] }] });
const look = { gain: 3200, tail: 0.005, glow: 0.85 };
// every (sub-)frame: `view` is the core View uniform block, `camera` = { eye, aperture }, `depth` a depth32float texture of the scene
sparks.update({ dt, time, rate: 8000, speed: 10, spread: 1, burst: 0.6, bounce: 0.4, size: 1, fuseMean: 0.075, fragSpeed: 5, wrap: 0.12 });
sparks.render(view, hdrTarget, depth, camera, look);          // adds linear HDR light
// optional, for a floor at y = 0:
sparks.renderMirror(view, mirrorTex, look);                    // rgba16float with mips; alpha = luminance x height
sparks.renderFloorLight(view, look);                           // -> sparks.irradiance, an x-z map
```

## Performance
Radeon RX 9070 XT, headless Chrome, GPU shared with other jobs. Averages over 24 consecutive frames, shader compilation included.

| quality | ms per frame |
|---|---|
| cinematic, 1920x1080, 16 sub-frames, `hero` | about 660 |
| cinematic, 1920x1080, 16 sub-frames, `bite` | about 580 |

Interactive preview speed was not measured. Memory, from buffer and texture formats: 39 MB of droplets (16384 parents x 37 slots x 64 bytes), 53 MB of shadow maps, about 200 MB of screen targets. Turn down first: `parents` (with `rate`), `haze`, then sub-frames.

## Limits and ideas
- Collisions know only the floor and axis-aligned boxes. Sparks pass through the disc and its guard.
- The mirror image ignores objects between the floor and the sparks. Metal parts reflect the lights, not individual sparks.
- With one sub-frame (preview) streaks are straight between frames, and bounces cut corners.
- Water does not react to impacts. No smoke is simulated; the haze is static noise with drift.
- Slow motion keeps longer streaks than a real high-speed camera would (`tail`).
