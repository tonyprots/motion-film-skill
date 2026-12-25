# 17 Branching Lightning Discharge
A complete cloud-to-ground flash over a flooded salt flat, played at high-speed-camera pace: the stepped leader feels its way down, touches the water, the return stroke lights the storm from the inside, further strokes reuse the channel, and a few metres of hot channel drift, bead and go dark. The branching comes from a potential field that is really solved, the storm light from traced transmittance, and the last shot from a small gas simulation.

**Run it**: `npm run dev`, then open `/effects/17-lightning/`. **Render it**: `node tools/render.mjs 17 video`.

## How it works
**Leader (`dbm.js`).** Dielectric breakdown model: the channel is a conductor in the field between cloud and ground. After every six steps the Laplace equation ∇²φ = 0 is relaxed on a 14 m grid by red-black over-relaxation on the GPU, warm-started from the last solution. Each tip proposes steps in random directions inside a cone; a step is chosen with probability ∝ (E/E_max − E_c)^η. Candidates do not sit on the grid, so the lattice never shows. A small potential drop along the channel (5 % over the full height) favours the leading tips. Growth stops 55 m above ground, where a short upward leader closes the gap.

**Flash (`flash.js`).** Every segment is subdivided by midpoint displacement. Each node has a luminosity history: bright young tip, faint channel behind it, a return stroke running up at 10⁸ m/s with 1.1 / 7 / 30 ms decays, dart leaders before each later stroke, and a flickering continuing current. Side branches only take part in the first stroke. Segments are drawn as camera-facing capsules with an energy-conserving minimum width.

**Storm (`storm.js`).** Cloud and rain are treated as frozen for the length of a flash. The flash is reduced to 40 point lights, and the transmittance from each light to each voxel of a 128×48×128 volume is traced once. A frame then needs only one weighted sum. Multiple scattering is approximated by four octaves of ever weaker extinction.

**Channel close-up (`plasma.js`).** Low-Mach flow with MacCormack advection and ∇·v = (1/T) dT/dt, so heated air pushes outwards. Each horizontal slice carries the same current I, shared between cells by conductivity σ(T): heating per volume is I²σ/(∫σ dA)². The current therefore finds the old hot core wherever the wind has carried it. Cooling is radiative (∝ T⁴) plus conduction and mixing. Thin parts of the channel go dark first, which leaves beads.

**Setting (`landscape.js`, `tree.js`, `fence.js`).** Salt polygons with a water film, Fresnel reflection of sky, channel, tree and fence, drop rings, wind-driven tree, instanced rain.

### Physical and art-directed
Simulated: branching, the order and timing of strokes, light attenuation in the cloud, the drifting and cooling gas. Art-directed:
- plasma constants (heating, cooling, conductivity) are tuned for the look, not taken from air tables, and the channel is several times wider than a real one;
- the strike shot changes speed around contact, and its leader lasts 45 ms;
- rain streaks use their own exposure time (`streak`), longer than the slow-motion shutter would give;
- exposure is pulled down at each contact, like a camera operator would;
- the warm band on the horizon is a gradient, not scattered sunlight.

### References
- L. Niemeyer, L. Pietronero, H. J. Wiesmann, *Fractal Dimension of Dielectric Breakdown*, Physical Review Letters, 1984.
- T. Kim, M. C. Lin, *Physically Based Animation and Rendering of Lightning*, Pacific Graphics, 2004.
- M. Wrenninge, C. Kulla, V. Lundqvist, *Oz: The Great and Volumetric*, SIGGRAPH Talks, 2013 (octave approximation of multiple scattering).

## Files
| File | Responsibility | Reusable alone? |
|---|---|---|
| `dbm.js` | leader growth with potential solve | yes: `core/gpu.js`, `core/math.js` |
| `flash.js` | channel geometry, current history, light powers, channel WGSL | yes, with a tree from `dbm.js` |
| `storm.js` | cloud and rain density, traced light volume | yes: `core/gpu.js`, `core/wgsl` |
| `plasma.js` | conducting gas simulation and its ray march | yes: `core/gpu.js`, `core/wgsl` |
| `tree.js` | dead tree mesh | yes: `core/math.js` |
| `fence.js` | post-and-wire fence mesh, `joinMeshes` | yes: `core/math.js` |
| `landscape.js` | WGSL of the scene | no |
| `effect.js` | shots, parameters, composition | no |

## Parameters
| Key | Meaning | Range | Impact |
|---|---|---|---|
| `eta` | branching exponent; low is bushy, high a single path | 0.4–3 | rebuilds; low values grow more nodes |
| `brightness` | radiance of the channel | 20–1200 | look only |
| `scatter` | flash light in cloud and rain | 0–2 | look only |
| `rain` | rain shafts, drops, rings | 0–1 | up to 60 000 drops |
| `wet` | water level over the crust | 0–1 | look only |
| `chop` | water roughness | 0–6 | look only |
| `dusk` | light left in the sky | 0–4 | look only |
| `strokes` | number of return strokes | 1–6 | rebuilds; the close-up has its own fixed strokes |

## Use it in your own project
```js
import { growLeader } from './dbm.js';
import { Flash } from './flash.js';

const tree = await growLeader(gpu, { rng, eta: 1.1 });          // rng: seeded generator from core
const flash = new Flash(gpu, tree, { rng, origin: [0, 0, -2000], leader: 0.02, strokes: [{ t: 0, amp: 1 }, { t: 0.05, amp: 0.6 }] });

// every frame; t = seconds after ground contact, negative while the leader descends
flash.update(t);
flash.centres;   // [[x, y, z], ...] light positions
flash.power;     // Float32Array, one strength per light
// draw flash.segments instances of 6 vertices with channelVertex() / channelProfile() from channelWGSL,
// binding flash.segBuf as `segs` and flash.lumBuf as `lum`, with a `max` blend
```

## Performance
Radeon RX 9070 XT, 1920×1080, cinematic (16 sub-frames), averaged by the render tool over 4 to 6 frames while other work shared the GPU:

| Shot | ms/frame |
|---|---|
| `leader` | 95 |
| `strike` | 124 |
| `channel` (including the gas simulation, 14 mm cells) | 299 |

Setup (leader growth and light tracing) takes about a second and is not in these numbers. GPU memory: the light transmittance volume is about 63 MB; the close-up adds about 630 MB for the gas grid at 14 mm cells (calculated from texture sizes, not measured). Turn down `cell` first (coarser gas), then `cloudSteps`, then `subframes`.

## Limits and ideas
- The cloud is static, so a flash much longer than half a second would look frozen.
- In the close-up, wood is sorted against the channel by a single plane (z = 0), and its reflection is not sorted at all.
- The light volume has 72 m voxels; there are no sharp cloud shadows.
- The gas box is a few metres wide; long simulations drift out of it.
- Without sub-frames (preview) thin twigs alias and the rain haze shows a faint dither pattern.
- Ideas: thunder delay, cloud-to-cloud channels, splashes where drops land.
