# 38 Recursive Spatial Portals
A gilded frame stands in a green salon, and inside it stands the same salon, larger, turned by 30 degrees and half a second later, with its own frame, and so on. Nothing is composited: every camera, reflection, sun and bounce ray that meets an aperture is really carried to another place of the one room, with scale, rotation and a clock offset. The camera flies through the frames for ever and arrives where it began.

**Run it**: `npm run dev`, then open `/effects/38-recursive-portals/`. **Render it**: `node tools/render.mjs 38 video`.

| Shot | Length | What happens |
|---|---|---|
| `descent` | 5 s | Endless push-in: two complete dives of 2.5 s. Any 2.5 s of it loops. |
| `gallery` | 4.5 s | Five frames hang in the air; an orbit lines up their views, among them an upside-down room and a view straight down from the ceiling. |
| `passage` | 4.5 s | A lacquer ball falls into a frame above the floor and leaves the ceiling 1.6 times larger, again and again, until it no longer fits. |

## How it works
**Portals.** An aperture with centre `c` and basis `A` is linked to an exit with centre `e` and basis `B` by the similarity `X(p) = e + k B Aᵀ (p - c)`. A ray that crosses the aperture continues as `X(p), R d`; the length travelled so far is multiplied by `k`, so pixel footprints (texture filtering, hit tolerance, normal width) stay right at every depth. A per-portal delay is added to the ray's clock, which is why the ball is nested at different moments.

**Endless flight.** `X` has a fixed point `C`, a rotation axis and an angle `θ`. The camera follows the loxodrome `p(s) = C + k⁻ˢ Rot(-θ s)(p₀ - C)`, for which `X(p(s + 1)) = p(s)`: after one period it sees the picture it started with. The eye and its clock are carried through the portal at the very sub-frame in which it crosses the plane. The loop closes because period + delay (2.5 s + 0.5 s) is a whole number of bounces.

**Room.** One signed distance field: panelling, damask, cornice, coffers, sashes, curtains, chair, and a carved frame that follows each portal. It is sphere traced; materials are procedural and filtered by footprint.

**Light.**
- Sun: analytic visibility of the glazing bars with the penumbra of the solar disk, then a shadow ray. Sunlight that falls into a portal leaves the exit as a turned, scaled beam; radiance does not change with scale.
- Skylight: the three windows are sampled uniformly in solid angle (Ureña, Fajardo, King, *An Area-Preserving Parametrization for Spherical Rectangles*, 2013).
- Gloss: visible-normal sampling (Heitz 2018), up to two reflections, through portals. Polished surfaces find the windows with the reflected ray, matte ones by window sampling, so neither is counted twice.
- Further bounces: a 54 x 42 x 76 irradiance volume (first-order spherical harmonics) baked at start by rays that travel through the portals.
- Shafts: single scattering by dust, cut by the bars, curtains and pictures.

**Clean pictures.** Sample points follow an additive recurrence (R2/R3, Roberts 2018) over the 32 sub-frames. `gather.js` keeps exact light apart from sampled light. Only the sampled part is filtered, divided by albedo or reflectance, with an edge-avoiding à-trous wavelet (Dammertz et al. 2010) whose tolerance is the measured variance of the mean (idea from SVGF, Schied et al. 2017). Texture, carving and shadow edges are never blurred.

**Physical or art-directed?** Ray transport through the portals, sun, sky and gloss are physical up to the listed approximations. The falling ball has gravity, quadratic drag with a terminal speed that grows with the square root of size, and restitution, but its speed is simply multiplied by `k` in a portal: energy is not conserved, by definition of the thing. The endlessly bouncing ball is a closed-form parabola. Sheen, dust density and grade are chosen by eye.

## Files
| File | Responsibility | Reusable alone? |
|---|---|---|
| `portals.js` | Portal pairs, similarity, fixed point, self-similar flight; WGSL ray crossing | yes, no imports |
| `gather.js` | Sub-frame accumulation and variance-guided filter for sampled light | yes, needs `core/gpu.js` |
| `passage.js` | Ball that falls through linked portals, growing on each pass | yes, with `portals.js` |
| `salon.js` | The room: distance field and materials | with `portals.js` |
| `salon-light.js` | Sun, windows, dust, portal sunlight, irradiance volume | with `salon.js` |
| `effect.js` | Renderer, shots, cameras | no |

## Parameters
| Key | Meaning | Range | Impact |
|---|---|---|---|
| `sun` | Sun radiance scale | 0-200 | free |
| `sky` | Window skylight | 0-40 | free |
| `gi` | Strength of each further bounce | 0-1.3 | rebuilds; high values fill the shadows |
| `haze` | Dust scattering per metre | 0-0.06 | 0 is faster; high values wash out the window side |
| `sunTurn` | Sun azimuth, degrees | -60-60 | rebuilds; moves the light on the floor |
| `sunHeight` | Sun height, degrees | 10-60 | rebuilds; low sun reaches the far wall |

## Use it in your own project
```js
import { Gpu } from './core/gpu.js';
import { makePortal, packPortals, portals, PORTAL_FIELDS } from './portals.js';

const gpu = await Gpu.create();
const door = makePortal({ center: [0, 1.5, 0], normal: [0, 0, 1], half: [0.8, 1.1],
  front: { center: [0, 3, 5], forward: [0, 0, -1], roll: 30, k: 2.3, delay: 0.5 } });
const U = gpu.uniforms('Scene', PORTAL_FIELDS(4));   // merge your own fields here
U.set(packPortals([door]));

const code = /* wgsl */`
${U.wgsl}
@group(0) @binding(0) var<uniform> P: Scene;         // must be called P
${portals}
// Advances a ray to the next portal; false when it meets none within tMax.
fn throughPortal(p: ptr<function, vec3f>, d: ptr<function, vec3f>, tMax: f32) -> bool {
  let g = gateHit(*p, *d, tMax); if (g.i < 0 || !gateOpen(g)) { return false; }
  *p = gatePoint(g, *p + *d * g.t); *d = normalize(gateVec(g, *d)); return true;
}`;

// Endless camera: s = 0..1 is one level of the nest.
const flight = door.front.X.flight();
const eye = flight.point([0, 1.6, 4.9], 0.25), look = flight.vector([0, 0, -1], 0.25);
```
`tMax` is the distance to your nearest surface. When the eye crosses the plane, apply `door.front.X.point` and `.vector` to it (see `fly` in `effect.js`).

## Performance
Radeon RX 9070 XT, measured with the render tool on a GPU shared with other jobs.

| Quality | Resolution | Sub-frames | descent | gallery | passage |
|---|---|---|---|---|---|
| preview | 1280 x 720, scale 0.75 | 2 | 23 ms | 48 ms | 21 ms |
| cinematic | 1920 x 1080 | 32 | 0.9 s | 1.4 s | 0.9 s |

GPU memory of the effect: about 145 MB (eight 1080p half-float targets and the irradiance volume). Turn down first: `subframes`, then `steps` and `levels`.

## Limits and ideas
- The diffuse volume has cells of 16 cm, so contact shading comes from distance-field occlusion instead.
- Portal sunlight is followed through one portal only; dust shafts do not leave exits.
- A surface in a shaft is not dimmed by the dust in front of it.
- Reflections stop after two bounces and use a widened footprint. At one or two sub-frames the gold still sparkles.
- The apertures are rectangles; an arch or a mirror maze needs only another test in `gateHit`.
