# 52 Strange Attractor
Silk carried by chaos. 4608 threads (4.6 million points) each trace the trajectory of a chaotic differential equation, hanging over a lake before sunrise. In the first shot the same threads unspool from the Dadras attractor and weave the Lorenz butterfly; in the second the camera flies through the eye of a fold. The sheets, creases and fans are not modelled: they are what stretching and folding does to threads that start a hair apart.

**Run it**: `npm run dev`, then open `/effects/52-strange-attractor/`. **Render it**: `node tools/render.mjs 52 video`.

## How it works
**Flow.** Each thread is a material line `x(t0 + i*dt)`, i = 0..999, of one ODE, integrated with RK4 on the GPU and advected by the same ODE, so points slide along their own trajectory. 64 threads start about 0.02 units apart and form a ribbon; the positive Lyapunov exponent opens it into a veil. Systems: Lorenz (1963), Dadras (Dadras & Momeni 2009), plus Halvorsen, Aizawa and Thomas (1999) in the usual published forms with their usual parameters. The clock is a fixed 1/240 s step plus one partial RK4 step at render time, which keeps slow motion smooth.

**Morph.** Two states are integrated, one per system. A wave runs along each thread, and each ribbon sets off at its own moment: points ahead of it are still on the first attractor, points behind it already on the second, and those in between cross on a swirling arc. *This crossing is art direction, not dynamics.* Blending the two vector fields was tried first: threads tear at the moving separatrices and the form collapses to a crumple halfway.

**Rendering threads without sorting.** Every thread is one triangle strip with a Gaussian profile. Thinner than a pixel, it keeps its coverage (`alpha ~ width / sigma`). Out of focus, sigma grows by the circle of confusion and alpha falls by the same factor, so depth of field is analytic and noise-free. Fragments are added into 8 depth slabs (logarithmic in distance) with linear weights; a slab stores optical depth `tau` and `tau * radiance`, and slabs are composited front to back with `1 - exp(-tau)`. Occlusion is right between slabs, averaged inside one, and nothing pops when a thread crosses a boundary.

**Light.** Threads are splatted into a 128³ grid (physical cross-section: length x width / cell area), which is marched toward the key light and five sky directions for self-shadow and sky occlusion. Threads get a Kajiya-Kay style highlight, front and transmitted light from the local sheet normal (cross product of tangent and neighbouring thread), and a tint whose phase follows the viewing angle like a thin film. *The palette (rose, pearl, cyan) is chosen, not spectral.*

**Place.** Analytic dusk sky, three layers of ridges in mist and a rippled lake. The silk is rendered a second time mirrored in the water plane, at half resolution, and looked up with the ripple's change of reflection direction.

References: Lorenz 1963, "Deterministic Nonperiodic Flow"; Dadras & Momeni 2009, "A novel three-dimensional autonomous chaotic system generating two, three and four-scroll attractors"; Thomas 1999, "Deterministic chaos seen in terms of feedback circuits"; Kajiya & Kay 1989, "Rendering Fur with Three Dimensional Textures". Cited from memory for background; the code was written from the standard equations.

## Files
| File | Responsibility | Reusable alone? |
|---|---|---|
| `flow.js` | ODE systems, seeding, advection, morph | yes (`core/gpu.js`, `core/wgsl`) |
| `thread-renderer.js` | slab transparency, analytic depth of field for any set of polylines | yes (same, plus the `view` uniforms) |
| `light-grid.js` | self-shadow and sky occlusion for polylines | yes (`core/gpu.js`) |
| `dusk.js` | sky, ridges, water, compositing | yes (same as the renderer) |
| `effect.js` | silk shading, shots, parameters | the scene |

## Parameters
| Key | Meaning | Range | Impact |
|---|---|---|---|
| `rate` | flow speed, orbits per second | 0-1.5 | free |
| `morph` | added to the shot's own morph | 0-1 | free |
| `opacity` | optical depth of the silk | 0.1-4 | gauze to satin |
| `width` | thread thickness | 0.003-0.05 | also deepens shadows |
| `iridescence`, `film` | tint strength, colour cycles over viewing angle | 0-1, 0-4 | free |
| `gloss`, `beads` | highlight, bright tracer beads | 0-3, 0-10 | free |
| `shadow`, `key` | self-shadow density, key light | 0-4 | free |
| `aperture` | multiplies the shot's lens | 0-4 | wide blur costs fill rate |
| `ripple` | water roughness | 0-0.3 | free |

## Use it in your own project
```js
import { SilkFlow } from './flow.js';
import { ThreadRenderer } from './thread-renderer.js';
const flow = new SilkFlow(gpu, { from: 'lorenz', to: 'aizawa', ribbons: 40, threads: 48, points: 1000 }); await flow.init();
const threads = new ThreadRenderer(gpu, { width, height, slabs: 8 });
const colors = gpu.buffer(flow.count * 8); // per point: pack2x16float(rg), pack2x16float(b, alpha), written by your own kernel
// every frame; `view` is a uniform block with the fields of core/wgsl/view.js
flow.step(0.3 / 60); flow.pose(0, morph);
const img = threads.render({ view, positions: flow.pos, colors, lines: flow.lines, points: flow.points, width: 0.012, opacity: 0.4, aperture: 0.1, range: [5, 60] });
// img: rgb = radiance, a = transmittance of the background -> result = background * img.a + img.rgb
```

## Performance
Radeon RX 9070 XT, other jobs sharing the GPU.

| Quality | Resolution | Points | ms/frame |
|---|---|---|---|
| preview | 1280x720 | 1.9 M | 13 |
| cinematic, `hero` | 1920x1080, 16 sub-frames | 4.6 M | 370-430 |
| cinematic, `inside` | 1920x1080, 16 sub-frames | 4.6 M | 800-1300 |

GPU memory is about 450 MB at cinematic quality by buffer size (74 MB per point state, 74 MB poses, 37 MB colours, 150 MB full-size slabs, 50 MB grid, mirror). Turn down `ribbons` first, then `slabs` (4), then `subframes`.

## Limits and ideas
- Inside one slab, front and back threads are averaged, so a sheet lying very close behind another shows through slightly.
- The shadow grid cell is 0.23 units: shadows are soft, and a faint regular weave can appear on large flat sheets such as the Lorenz wings.
- Halfway through the morph both forms overlap and the centre is dense.
- Ideas: more systems (add an entry to `SYSTEMS`), a slowly varying ODE parameter, a true spectral film.
