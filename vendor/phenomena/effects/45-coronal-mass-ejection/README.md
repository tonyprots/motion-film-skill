# 45 Solar Coronal Mass Ejection
A magnetic rope above a sunspot group loses its balance, kinks and tears away from the Sun in extreme-ultraviolet gold and amber. It pushes a shock through the corona, strings the overlying loops across that shock, drops part of its cool load, and leaves an arcade of reconnected loops raining plasma. Nearly everything you see is a line that knows where it is in a magnetic field: up to 36,000 field lines are re-traced on the GPU every step, and the leading edge is draped over the front of a 3D gas simulation.

**Run it**: `npm run dev`, then open `/effects/45-coronal-mass-ejection/`. **Render it**: `node tools/render.mjs 45 video`.

| Shot | Length | What it shows |
|---|---|---|
| `hero` | 5.5 s | The limb. The rope swells, kinks and erupts; the camera falls back to hold the three-part structure: front, cavity, bright core. |
| `arcade` | 4.5 s | Close on the flare arcade afterwards. Coronal rain condenses near the loop tops and slides down both legs into the sunspots. |
| `disc` | 4 s | The whole star. The front outgrows the Sun while streamers stand on the far side. |

## How it works
Lengths are in solar radii and the photosphere is the unit sphere. Time is compressed: the eruption takes seconds, not an hour.

**1. Magnetic field.** `B(x) = Σ qᵢ (x−xᵢ)/|x−xᵢ|³ + I Σ dl × (x−x')/|x−x'|³`. Buried charges make a bipolar region and eight satellites with zero net flux. The rope's current is a chain of Biot–Savart segments plus an image under inversion in the sphere, which keeps the surface flux approximately tied. Each line is traced with a midpoint integrator (step grows with height, up to 224 steps), resampled to 80 points, and followed by an implicit damped spring. When the rope passes, a line whose length suddenly drops counts as reconnected: it is heated, snaps down and rings.

**2. Eruption.** The apex height obeys a torus-instability balance (Kliem & Török), hoop force against the strapping field of the charges: `h'' ∝ I(h) [ I(h) λ/h − B_strap(h) ]`, with drag towards an ambient wind. A slow 14 % loss of strapping field starts it. The axis shape, writhe and strand twist are art-directed functions of that height.

**3. Shock.** `SheathGas` solves the isothermal, stratified Euler equations on a 176³ grid (MUSCL slopes, HLL fluxes). It stores density relative to the background, so the atmosphere at rest stays at rest. The rope is an immersed moving piston; compression ahead of it and the cavity behind it are results, not shapes.

**4. The front.** Rendered directly, that shock is a smooth balloon. `DrapedFront` instead treats the leading edge as piled-up overlying loops. Each of 2,600 threads marches inward along 72 directions to the outermost compression, relaxes along its length, and sits at its own stand-off behind the shock. Brightness follows the local compression. The grouping into sheaves and the torn sectors are noise, chosen by eye. A faint gas rim fills the gaps.

**5. Cool matter.** `FieldBeads` slide along their field line under gravity and drag. Prominence clumps start in the dips of the rope; a share lets go above a set height and falls ballistically. Rain condenses near the tops of loops that have been cooling since reconnection.

**6. Surface.** Fibrils are a line-integral convolution of noise along the horizontal field, baked to a cube map and a sharper patch around the active region. A worley network and up to 240,000 spicules sit on top.

**7. Light.** The corona is optically thin, so emission adds up in three channels (171 Å-like gold, 304 Å-like amber, hot flare plasma). Cool matter absorbs what lies behind it, and thick clumps absorb themselves. A log response per channel then maps to colour. Ribbons never get thinner than a pixel; they get dimmer instead.

**Physical**: field-line geometry, the force balance, the shock, frozen-in sliding, additive emission. **Art-directed**: the rope's shape at a given height, time scale, loop brightness (no energy equation), torn sectors, colour.

References: B. Kliem and T. Török, "Torus Instability", Phys. Rev. Lett., 2006. R. Illing and A. Hundhausen on the three-part structure of a CME, J. Geophys. Res., 1985. A. Harten, P. Lax and B. van Leer, "On Upstream Differencing and Godunov-Type Schemes for Hyperbolic Conservation Laws", 1983. B. Cabral and L. Leedom, "Imaging Vector Fields Using Line Integral Convolution", SIGGRAPH 1993.

## Files
| File | Responsibility | Reusable alone? |
|---|---|---|
| `solar-field.js` | Magnetogram, field evaluation, `FieldLines` tracing and relaxation | Yes: `core/gpu.js`, `noise` chunk |
| `flux-rope.js` | `FluxRope`: equation of motion, axis, current segments, strands | With `solar-field.js`, `core/math.js` |
| `sheath-gas.js` | `SheathGas`: Euler solver with a moving tube as piston | Yes: `core/gpu.js` |
| `draped-front.js` | `DrapedFront`: threads fitted to the outermost shock in a density volume | Yes, with any object `{ tex, center, size, n }` |
| `field-beads.js` | `FieldBeads`: condensations on field lines, detachment, rain | With `solar-field.js`, `hash` chunk |
| `sun-surface.js` | `SunSurface`: baked chromosphere and its lookup function | With `solar-field.js` |
| `corona-renderer.js` | Thin emission, absorption, EUV colour | Needs the modules above |
| `effect.js` | Seeds, shots, cameras | Scene only |

## Parameters
| Key | Meaning | Range | Impact |
|---|---|---|---|
| `speed` | Eruption speed (restarts) | 0.3–2 | Faster ropes need more gas sub-steps. Cameras are timed for 1; at 2 the front leaves the frame. |
| `twist` | Turns of the rope strands (restarts) | 0.3–3.5 | Also moves the dips that hold the prominence |
| `writhe` | Kink rotation of the apex, radians (restarts) | 0–2.2 | 0 is a flat arch |
| `loops` | Brightness of coronal loops | 0–3 | Look only |
| `core` | Brightness of prominence and rain | 0–3 | Look only |
| `front` | Brightness of the leading edge | 0–4 | 0 skips drawing the threads |
| `flare` | Heating of reconnected loops | 0–3 | Look only |
| `surface` | Chromosphere and spicules | 0–3 | Look only |
| `corona` | Diffuse gas near the limb | 0–3 | Look only; high values wash out the loops |
| `sway` | Alfvén-wave sway of the lines | 0–0.15 | Above 0.08 high loops visibly bend |
| `rain` | Share of eligible loops that condense | 0–1 | More streaks |

## Use it in your own project
Run the shock and fit loops to it; draw `front.pos` however you like.
```js
import { rng } from './core/math.js';
import { SheathGas } from './effects/45-coronal-mass-ejection/sheath-gas.js';
import { DrapedFront, seedFront, FP } from './effects/45-coronal-mass-ejection/draped-front.js';

// gpu: a Gpu from core/gpu.js
const gas = new SheathGas(gpu, { n: 112, size: 3.8, sound: 0.29, center: [0, 2.1, 0] });
const front = new DrapedFront(gpu, { seeds: seedFront(rng(5), 1600), gas });

// the piston: any tube, x in 0..1 -> [x, y, z, radius], at the end of the step
let t = 0;
const tube = (x) => { const h = 0.1 + 0.4 * t, s = Math.sin(Math.PI * x); return [-0.3 * Math.cos(Math.PI * x), 1 + h * s, 0, 0.02 + 0.25 * h * s]; };
function step(dt) { t += dt; gas.step(dt, tube); front.step(); }

// front.pos: front.count threads of FP points, vec4f(x, y, z, brightness); the point index is thread * FP + i
// call front.destroy() and gas.destroy() when done
```

## Performance
| Quality | Resolution | Sub-frames | Shot | ms/frame |
|---|---|---|---|---|
| cinematic | 1920×1080 | 12 | `hero` | 307 |
| cinematic | 1920×1080 | 12 | `disc` | 366 |
| cinematic | 1920×1080 | 12 | `arcade` | 460 |
| high | 1920×1080 | 4 | `hero` | 90 |
| preview | 1280×720 | default | `hero` | 14 |

Consecutive frames, simulation included, Radeon RX 9070 XT. The GPU was shared with other jobs, so the numbers vary: one `disc` run under heavy load took 4.3 s per frame, a rerun 366 ms. GPU memory at cinematic quality is about 0.7 GB by adding up the buffers and textures (gas 220 MB, field lines 140 MB, surface maps 250 MB, frame targets). Turn down `gas` first (cost grows with its fourth power, because the time step shrinks too), then `lines`, then `volumeSteps`.

## Limits and ideas
- One-way coupling: the rope drives the gas and bends the lines, but the gas does not push back, and there is no full MHD.
- Draped threads are fitted to the shock each step. They are not advected matter and are not the traced field lines that open earlier.
- Reconnection is detected from a jump in line length; there is no current sheet.
- The outermost shock is found along rays from the source region, so a folded front would be seen as its outer envelope only.
- A few high loops look angular while they relax after a sudden change of footpoint.
- Ideas: colour-coded multi-wavelength views, a coronagraph disc with a white-light shot, a second eruption triggered by the first.
