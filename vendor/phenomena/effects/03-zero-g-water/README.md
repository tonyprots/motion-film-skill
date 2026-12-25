# 03 Zero-Gravity Water
A drop drifts across the cupola of an orbital module, strikes a fist-sized sphere of water and disappears into it. Capillary waves race around the surface, the sphere rings through its low modes, and in the last shot two drops glance off each other and draw out a thread that breaks into satellites. The motion is a two-phase flow simulation with real surface tension. Each drop is ray traced as the lens it is, so the upside-down cupola and Earth inside it come from refraction alone.

**Run it**: `npm run dev`, then open `/effects/03-zero-g-water/`. **Render it**: `node tools/render.mjs 03 video`.

## How it works
**Flow (`capillary.js`).** Water and air share one velocity field `u`; a phase value `phi` (1 water, 0 air) marks the interface with a tanh profile about four cells wide.

- Phase: `d(phi)/dt + div(phi u) = div( G [ eps grad(phi) - phi (1 - phi) n ] )`. This conservative Allen-Cahn flux sharpens the interface, and in flux form it conserves volume. The normal `n` comes from `log(phi / (1 - phi))`, which is linear across the interface.
- Surface tension: `f = mu grad(phi)`, with `mu = 6 sigma [ phi (1 - phi)(1 - 2 phi) / eps - eps lap(phi) ]` and an isotropic 19-point Laplacian. A round drop at rest stays at rest, with only weak parasitic currents.
- Momentum: staggered grid, third-order upwind advection, viscosity, density-weighted forces.
- Pressure: weakly compressible, `dp/dt = -rho c^2 div(u)`, with `c` several times the flow speed and a bulk viscosity that damps sound. Every step is local, so there is no Poisson solve.
- Only 8x8x8 bricks near liquid are stepped, with indirect dispatch.

**Water (`water.js`).** `phi` is turned back into a signed distance and sampled with a tricubic B-spline, so normals are smooth. A ray tree follows exact Fresnel reflection, refraction and total internal reflection, up to 14 segments per colour path, including through the trapped air bubbles. Red and blue follow their own paths. Rays that cross strongly curved surfaces read a blurrier level of the environment, because their true footprint is wide. There is no absorption: it is negligible over 7 cm of water.

**Cabin (`cabin.js`).** A white module with a round pane and six side panes over the day side of Earth, defined by distance functions and path traced once into an environment map when the shot loads. The cupola matters for more than decoration. A ray at 90 % of a water sphere's radius is bent by only about 43 degrees, so a drop shows mostly what lies within that cone behind it. The panes reach about 35 degrees, so the body fills with bright Earth. The first version had a 10 degree window in a dark wall and looked like black glass.

**Physical**: surface tension, viscosity, inertia, coalescence and pinch-off, refractive index, dispersion, Fresnel. **Art-directed**: air density is 40 kg/m3 instead of 1.2 (stability); the panes light the room 1.4 times harder than they look; the Earth, clouds and golden-hour colour are procedural and tuned by eye; the background blur is a convolved map, not traced lens samples; the slow motion speeds up after impact.

References: Chiu and Lin (2011), *A conservative phase field method for solving incompressible two-phase flows*; Jacqmin (1999), *Calculation of two-phase Navier-Stokes flows using phase-field modeling*; Sigg and Hadwiger (2005), *Fast third-order texture filtering*; Rayleigh (1879), *On the capillary phenomena of jets*.

## Files
| File | Responsibility | Reusable alone? |
| --- | --- | --- |
| `capillary.js` | Two-phase flow solver, produces the distance volume | Yes (`core/gpu.js`) |
| `water.js` | WGSL ray tracer for a liquid volume | Yes (any `texture_3d` holding distance in cells) |
| `cabin.js` | Path-traced module, sharp and out-of-focus environment maps | Yes (`core/gpu.js`, `core/math.js`, `core/wgsl/`) |
| `effect.js` | Initial drops, shots, parameters | Scene only |

## Parameters
| Key | Meaning | Range | Effect |
| --- | --- | --- | --- |
| `sigma` | Surface tension, N/m | 0.01-0.15 | Speed of the ripples and the ringing (water 0.072) |
| `viscosity` | mm2/s | 0.5-60 | How fast ripples die (water 1) |
| `impact` | Approach speed, restarts | 0.4-1.8 | Violence of the merge, number of satellites |
| `speed` | Time scale | 0-3 | Simulation cost scales with it |
| `ior` | Refractive index | 1.05-1.8 | Size of the inverted view |
| `dispersion` | Index step between colours | 0-0.03 | Colour fringes; 0 removes two of the three traces |
| `window` | Earth brightness, restarts | 0-3 | Body brightness of the water |
| `lamps` | Cabin strip lights, restarts | 0-3 | Hard highlights |
| `aperture` | Background blur, restarts | 0.2-2 | Backdrop softness |

## Use it in your own project
```js
import { CapillaryFlow } from './capillary.js';
import { waterTracer } from './water.js';

const dx = 0.0006, n = [128, 128, 128];
const flow = new CapillaryFlow(gpu, { n, dx, sigma: 0.072, c: 1.6, blobs: [
  { center: [0.008, 0, 0], radius: 0.02 },
  { center: [-0.024, 0.004, 0], radius: 0.007, velocity: [0.25, 0, 0] },
  { center: [0.012, 0.004, 0], radius: -0.002 } ] });   // negative radius: trapped air
const code = /* wgsl */`
#include <view>
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var vol: texture_3d<f32>;
@group(0) @binding(2) var smp: sampler;
fn surroundings(o: vec3f, d: vec3f, blur: f32) -> vec3f { return mix(vec3f(0.08), vec3f(1.0), smoothstep(-0.2, 0.8, d.y)); }
${waterTracer()}
@fragment fn fs(in: FsIn) -> @location(0) vec4f {
  let r = cameraRay(view, in.uv, vec2f(0.5));
  let h = traceWater(vol, smp, Water(vec3f(128.0), ${dx}, 1.333, 0.003), r.o, r.d);
  return vec4f(select(surroundings(r.o, r.d, 0.0), h.color, h.hit), 1.0);
}`;
const draw = gpu.screen({ label: 'drop', code });
// every frame
for (let i = 0; i < 20; i++) flow.step();               // each step lasts flow.dt seconds
flow.updateVolume();
draw.full({ view, vol: flow.volume, smp: gpu.samplers.linear }, target);
```

## Performance
Radeon RX 9070 XT, measured on single frames with the render tool while other jobs shared the GPU, so treat the numbers as upper-end estimates.

| Quality | Resolution | Sub-frames | hero | macro | neck |
| --- | --- | --- | --- | --- | --- |
| preview | 1280x720 | 1 | 71 ms | 71 ms | 226 ms |
| cinematic | 1920x1080 | 24 | 514 ms | 701 ms | 354 ms |

The preview figures are a first frame and include warm-up, so they are not a frame rate. A cinematic shot also spends about 45 s baking the cabin map before its first frame. GPU memory is about 1.3 GB at cinematic (hero, estimated from buffer sizes: 17.7 million cells at 64 bytes plus the maps). Turn down first: `spp` and `map` (load time), `grid` (simulation cost, roughly to the fourth power), then `dispersion` to 0.

## Limits and ideas
- The interface is about four cells wide, so threads thinner than that break early and the smallest satellites can shrink away. The exact pinch-off time depends on the grid.
- Where a surface folds sharply, such as the collar in the first instants of contact, light paths are chaotic and fine speckle remains even at 24 sub-frames.
- The cabin map is seen from one point with box parallax. It is right for small drops near the centre, not for a camera flying through the module.
- The Earth is a still image, and drops do not cast shadows or caustics into the cabin.
- Ideas: photon-traced caustics on a nearby wall, a wire loop holding a film, dye drifting inside the drop.
