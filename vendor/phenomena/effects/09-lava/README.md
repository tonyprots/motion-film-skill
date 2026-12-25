# 09 Lava
Pahoehoe toes creep over older black rock at blue hour, and a cooled crust splits to show the melt below. Every point of the skin knows when it was exposed, and that single number, its age, drives colour, brightness, wrinkles and the frozen flakes. Nothing glows because a texture says so.

**Run it**: `npm run dev`, then open `/effects/09-lava/`. **Render it**: `node tools/render.mjs 09 video`.

## How it works
**Toes** (`lobes.js`). A toe is a tube extruded at its tip, with length `L(t) = Lf (1 - exp(-(t - t0)/tau))`. Skin emerges at the nose, is stretched over the bulb and is then laid down. A point at arc length `s` was exposed at `te = t0 - tau ln(1 - s/Lf)`, so `age = t - te` is known in closed form. Slow motion is therefore exact, there is no pre-roll and frames can be evaluated in any order. The CPU stacks the toes oldest first on a height map to decide what rests on what.

**Temperature and colour** (`crust.js`). `T = 1423 K - rate * log10(1 + age/tauC)`, the logarithmic form reported for pahoehoe crusts by Hon et al. (1994), *Emplacement and inflation of pahoehoe sheet flows*, GSA Bulletin 106. Radiance is Planck's law (Wien form) at 610, 545 and 465 nm, so the shift from yellow-orange to deep red comes from the exponent.

**Ropes** (`crust.js`). A stiff skin on a viscous fluid folds under compression at a preferred wavelength (Fink and Fletcher 1978, *Ropy pahoehoe: surface folding of a viscous fluid*). The pattern is an anisotropic Swift-Hohenberg equation, `w_t = a w + b w² - w³ - (1 + ∇²/k²)² w + c ∂²w/∂l²`, with `l` the fold axis, bent into festoons. It is solved explicitly on 512 x 256 x 6 cells with a local time step (4200 steps, once at start-up). Its amplitude then grows with skin age.

**Cracking plate** (`plate.js`). Crust moves away from three jagged fracture lines and uncovers melt that stays put. Temperature across the gap is the time since each strip was uncovered. The mesh follows the fracture lines, so torn edges stay crisp.

**Light** (`glow.js`, `surface.js`). The scene is rasterised from above into height and emitted radiance. A 112 x 20 x 112 probe grid traces 64 fixed rays through that map and stores sky visibility and lava light as first-order spherical harmonics. Shading is GGX basalt glass with a sky reflection, a soft "twilight arch" key and short-range occlusion from the height map.

**Air** (`air.js`). Heat shimmer offsets the image by noise gathered along the ray above hot ground. Fume is a 10-step march through rising noise, lit by the probes.

**Physical**: age and cooling law, Planck colour, buckling pattern formation, light transport to first order. **Art-directed**: toe paths and start times, crack paths and opening curves, cooling constants, the dark flakes (thresholded noise that spreads as the skin cools), flow speed (fast for real pahoehoe), the key light. This is a kinematic model, not a fluid solve. The material-point demo in `lib/mpm` was the starting point, but it could not resolve the skin, so none of its code is used here.

## Files
| File | Responsibility | Reusable alone? |
|---|---|---|
| `crust.js` | Rope pattern solver, cooling law, Planck radiance | Yes (`core/gpu.js`, `core/wgsl`) |
| `lobes.js` | Toe pile layout, growth, vertex baking; bedrock grid | Yes, with `crust.js` |
| `plate.js` | Splitting crust plate | Yes, with `crust.js`, `lobes.js` (vertex format) |
| `glow.js` | Light probes over an emissive height field | Yes |
| `surface.js` | Crust shading, dusk sky | With `crust.js`, `lobes.js`, `glow.js` |
| `air.js` | Backdrop, shimmer, fume | With `glow.js`, `surface.js` |
| `effect.js` | Scene, layout, cameras | No |

## Parameters
| Key | Meaning | Range | Impact |
|---|---|---|---|
| `glow` | Radiance of fresh melt against the sky | 1-40 | Overall fire/dusk balance |
| `melt` | Melt temperature, K | 1100-1500 | Lower is dimmer and redder |
| `cooling` | Kelvin lost per decade of age, relative | 0.3-2.5 | How far the glow reaches behind the nose |
| `ropes` | Rope height | 0-2 | Relief (rebuilds the scene) |
| `gape` | Crack opening (macro) | 0.2-1.8 | Width of the split |
| `sky`, `key` | Dusk sky, twilight arch | 0-4 | Silver sheen, readability of the rock |
| `sheen` | Specular strength | 0-3 | Glassy or dull crust |
| `detail` | Sub-millimetre relief | 0-2 | Surface grain |
| `shimmer`, `smoke` | Heat haze, fume | 0-4 | Air above the flow |

No single parameter changes the cost noticeably. All maxima together wash the frame out to near white; all minima give black. Both stay finite.

## Use it in your own project
```js
import { RopePatterns } from './crust.js';
import { LobePile } from './lobes.js';
import { GlowField } from './glow.js';
import { CrustRenderer } from './surface.js';

// gpu: a core/gpu.js Gpu; view: a View uniform (core/wgsl/view.js)
const ropes = await new RopePatterns(gpu).run();
const pile = new LobePile(gpu, { ropes, ground: (x, z) => -0.1 * z, lobes: [            // oldest first
  { x: 0, z: -0.8, heading: 0, length: 1.2, width: 0.3, height: 0.12, t0: -40, tau: 4 },
  { x: 0, z: -0.3, heading: 0.1, length: 0.9, width: 0.18, height: 0.12, t0: -1, tau: 3 }] });
const field = new GlowField(gpu, { min: [-2, -0.3, -2], max: [2, 0.7, 2] }), crust = new CrustRenderer(gpu);
const depth = gpu.texture({ size: [width, height], format: 'depth32float' });
const look = { glow: 11, sky: 1, detail: 1, sheen: 1, fog: 0, seams: 1, skinScale: 1, key: [1, 1.2, 1.6], keyDir: [-0.46, 0.35, -0.82] };

function frame(target, view, time) {
  pile.bake({ time });
  const top = gpu.pass(field.map, { clear: [0, 0, 0, -9], depth: field.depth }); crust.drawTop(top, [pile], field, look); top.end();
  field.update();
  const p = gpu.pass(target, { clear: [0.01, 0.02, 0.05, 1], depth }); crust.draw(p, [pile], field, view, look); p.end();
}
```

## Performance
Radeon RX 9070 XT, measured with `tools/render.mjs` while other jobs shared the GPU.

| Quality | Resolution, sub-frames | hero | macro |
|---|---|---|---|
| preview | 1280 x 720, 1 | 26 ms | 31 ms |
| high | 1920 x 1080, 8 | 325 ms | 149 ms |
| cinematic | 1920 x 1080, 28 | 801 ms | 654 ms |

Single cinematic measurements ranged from about 460 to 1400 ms depending on what else was running. GPU memory is about 0.5 GB for the hero (mostly baked vertices, estimated from buffer sizes) and less for the macro. Turn down sub-frames first, then the `still` and `live` mesh sizes.

## Limits and ideas
- Toes do not push each other or react to obstacles; they follow authored paths and interpenetrate where they meet.
- Skin is laid down for good: it does not slide forward or tear under load. Ropes grow in place.
- Streaks converge at the pole of each nose and can read as a sunburst.
- Lava light reaches rock through a coarse probe grid, so contact glow is soft, and noses are seen only from above by the light map.
- Heavy defocus uses 28 lens samples; very sharp distant highlights can show faint repeats.
- Next step: drive toe paths from a thin-film flow solve on the height map.
