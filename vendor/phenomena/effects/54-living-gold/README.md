# 54 Living Gold
Liquid gold rises out of a dark stone knot standing in black water and creeps along it: thick rims, fingers that reach ahead, stray beads that merge into the front, until the stone is almost gone. The liquid is a real thin-film simulation on the curved surface, not an animated mask, so rims, fingers and coalescence come out of surface tension.

**Run it**: `npm run dev`, then open `/effects/54-living-gold/`. **Render it**: `node tools/render.mjs 54 video`.

Shots: `hero` (5 s, the whole sculpture, camera rises and pushes in) and `macro` (4.5 s at half speed, fingers and beads crossing one strand).

## How it works
**Liquid.** Thickness `h(s, th)` on the closed tube obeys the lubrication equation

`h_t + div(h^3 (F - grad P)) = source`,  `P = -G' (lap(h + b) + h / r^2) - Pi(h) + g (y + n_y h)`

with `G'` = surface tension / 3 mu, `g` = rho g / 3 mu, `b` the relief of the stone, `r` the tube radius, `F` a drive along the tube and `Pi(h) = B((h0/h)^3 - (h0/h)^2)` the disjoining pressure, whose strength `B = 2 G' (1 - cos angle) / h0` sets the contact angle and lets beads sit on "dry" stone (a film of 1.5 mm that is not drawn). Conservative finite volumes on 1536 x 160 cells (about 6 mm), using the local metric of the bent tube, explicit Euler. Surface tension limits the step (`dt ~ dx^4`), so a frame takes several hundred steps of two tiny compute passes.

**Surface.** The grid is displaced by a bicubic B-spline of `h`, and normals are evaluated per pixel from the same spline, so highlights slide without facets.

**Light.** The flooded hall is an analytic light field (`hall.js`): windows, skylight, reflectors, water. Mirror rays march the tube field (nearest centre-line point from a small lookup volume, then exact projection) for up to three bounces between golden strands. The ray cone widens with the curvature it meets, which filters reflections that would otherwise sparkle. Stone uses `matDarkStone` with soft-shadowed window lights and a low sun through the left windows.

**Physical**: capillarity, gravity, wetting, coalescence, contact-line fingering, interreflection. **Art-directed**: the "will" `F` that pulls the metal along the stone, with some paths pulling harder so fingers appear early; the wells it rises from; the weight of thick drops is limited so that pendants stay round; the mobility is capped at `hmax`; the scale of all constants; the light bounced from gold onto stone, the haze and the darkened water are approximations.

References: H. E. Huppert, *Flow and instability of a viscous current down a slope*, Nature 1982. S. M. Troian, E. Herbolzheimer, S. A. Safran, J. F. Joanny, *Fingering instabilities of driven spreading films*, Europhys. Lett. 1989. A. Oron, S. H. Davis, S. G. Bankoff, *Long-scale evolution of thin liquid films*, Rev. Mod. Phys. 1997.

## Files
| File | Responsibility | Reusable alone? |
|---|---|---|
| `thin-film.js` | `ThinFilm`: the simulation | yes, `core/gpu.js` |
| `tube-surface.js` | `TubeSurface`: sculpted tube, displaced grid, ray-march field, smooth normals | yes, `core/gpu.js`, `lib/mesh` |
| `hall.js` | `hallWGSL`: flooded hall as a light field, sun beams, haze | yes, WGSL; needs `hash31` (`<hash>`) |
| `effect.js` | scene, materials, shots | no (also uses `lib/env/materials.js`) |

## Parameters
| Key | Meaning | Range | Impact |
|---|---|---|---|
| `drive` | pull along the stone | 0-2 | speed; more fingers. Restarts |
| `gravity` | weight | 0-2 | sagging and pendant drops. Restarts |
| `tension` | surface tension | 0.3-2 | low: many small fingers; high: broad and round. Simulation cost is proportional to it. Restarts |
| `angle` | contact angle, degrees | 10-90 | steepness of beads and rims. Restarts |
| `inlet` | film thickness at the wells, m | 0.01-0.03 | speed grows with its square |
| `surge` | pulsing of the wells | 0-0.6 | waves travelling through the gold |
| `beads` | stray beads | 0-200 | something to swallow. Restarts |
| `wells` | places where gold rises | 1-9 | coverage. Restarts |
| `rough` | gold roughness | 0.005-0.3 | blur of the reflections |
| `polish` | stone polish | 0-1 | 0 cleft slate, 1 honed |

## Use it in your own project
```js
import { curve, torusKnot } from './lib/mesh/index.js';
import { TubeSurface } from './effects/54-living-gold/tube-surface.js';
import { ThinFilm } from './effects/54-living-gold/thin-film.js';

const ns = 768, nt = 80, points = curve(torusKnot({ p: 2, q: 3, radius: 0.62, tube: 0.27 }), { samples: ns, closed: true });
const tube = new TubeSurface(gpu, points, { nt, detail: 2, radius: (s, th) => 0.16 });
const drive = new Float32Array(ns * nt).fill(1000), source = new Float32Array(ns * nt);
for (let j = 0; j < nt; j++) for (let i = 0; i < 16; i++) source[j * ns + i] = 30;        // a ring that feeds the film
const film = new ThinFilm(gpu, tube.surface, { drive, source });

const draw = gpu.raster({ depth: true, code: /* wgsl */`
#include <view>
@group(0) @binding(0) var<uniform> view: View;
${tube.wgsl(0, 1, 0.0026)}
struct VO { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VO { let uv = tubeVertexUV(i); let f = tubeFine(uv); var o: VO; o.uv = uv; o.pos = view.viewProj * vec4f(tubePoint(uv, f.r + tubeOffset(f.h)), 1.0); return o; }
@fragment fn fs(in: VO) -> @location(0) vec4f { let f = tubeFine(in.uv); let n = tubeNormalOf(in.uv, f.r + tubeOffset(f.h), f.dr + f.dh); return vec4f(mix(vec3f(0.05), vec3f(1.0, 0.7, 0.3), step(0.003, f.h)) * (0.5 + 0.5 * n.y), 1.0); }` });

// every frame
await film.update(1 / 60, 0.02);                                                          // seconds, inlet thickness in metres
const pass = gpu.pass(target, { depth: depthTex }); tube.draw(pass, draw, { view, ...tube.binds(film.height) }); pass.end();
```

## Performance
Radeon RX 9070 XT, simulation included, measured with the render tool while other jobs shared the GPU.

| Quality | Film grid | Sub-frames | ms/frame |
|---|---|---|---|
| preview 1280x720 | 768 x 80 | 1 | 22 |
| high 1920x1080 | 1536 x 160 | 4 | 262 (`hero`) |
| cinematic 1920x1080 | 1536 x 160 | 48 | 1204 (`hero`), 639 (`macro`) |

About 50 MB of GPU buffers besides the render targets (estimate). Turn down first: `ns`/`nt` (simulation cost falls about sixteenfold when both are halved), then sub-frames.

## Limits and ideas
- The film is a height field: drops hang but cannot detach, and gold on two strands does not fuse where they come close.
- Lubrication theory assumes gentle slopes; the thick rims here are beyond its strict validity.
- The simulation does not know about the water line; the gold simply continues below it.
- Strongly defocused, highly curved interreflections can show the pattern of the lens samples; more sub-frames remove it.
- Ideas: drops that detach and splash, cooling and wrinkling skin, other closed curves.
