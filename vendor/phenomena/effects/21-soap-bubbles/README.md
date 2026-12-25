# 21 Iridescent Soap Bubbles
Soap film is a two-dimensional liquid a few hundred nanometres thick. Here it is simulated on the bubble: heavy thick film sinks, thin film rises in plumes, air shear rolls the bands into vortices, and the top drains until it collapses to black film. Thickness becomes colour through spectral interference, the reflections come from ray tracing exact Plateau foam geometry, and one bubble of a cluster bursts at the Taylor-Culick speed.

**Run it**: `npm run dev`, then open `/effects/21-soap-bubbles/`. **Render it**: `node tools/render.mjs 21 video`.

Shots: `hero` (4.5 s, a 18 cm bubble in a window-lit room), `macro` (4 s, black film, silver film and vortices filling the frame), `cluster` (5 s, six joined bubbles; one bursts in a speed ramp to about 1/300).

## How it works
**Film flow** (`filmflow.js`). The sphere is covered by two stereographic charts. The projection is conformal: with `L = 2/(1+|p|^2)` the surface Laplacian is the flat one divided by `L^2`, so ordinary Cartesian stencils are exact in form and there are no poles.

```
Dw/Dt = -drag w + G (grad b x grad y) + stirring       b = h / 500 nm
lap(psi) - (eps L)^2 psi = L^2 w                       dp/dt = perp(grad psi) / L^2
Dh/Dt = -div(h m(h) g_t) + relaxation + regeneration + black-film collapse,   m ~ h^2
```
Advection is semi-Lagrangian with a midpoint back-trace and clamped Catmull-Rom sampling. The Poisson equation is solved with two multigrid V-cycles per step (red-black Gauss-Seidel); the charts exchange values in their overlap at every level, and beyond the unit circle a chart always reads the other one, so there is no seam to blend. Thickness is advected with the gradient of a B-spline stream function, which is divergence-free between grid points as well (bilinear velocities print the grid into the colours). Between fixed 1/60 s steps the renderer advects its lookup by the leftover time, so slow motion is smooth.

**Colour** (`iridescence.js`). Airy reflectance of a water film in air, averaged over polarisation, 96 wavelengths, water dispersion, CIE 1931 weights; tabulated by thickness and angle.

**Foam** (`foam.js`). Each bubble has `f_i(x) = (|x-c_i|^2 - r_i^2)/r_i`, outside air has `f = 0`, and the smallest `f` owns the point. For centres at `d^2 = ri^2 + rj^2 - ri rj` the boundaries are precisely Plateau's: walls of curvature `1/ri - 1/rj`, 120 degree borders, tetrahedral vertices. Along a ray these are quadratics, so film-to-film traversal is exact. Wobble is a traceless quadratic form per bubble. Plateau borders are shaded as small water lenses (two refractions, two reflections).

**Defocus** (`effect.js`). Lens samples are distributed by need: 3 per sub-frame on empty background, 9 on film, 24 where a visibly defocused bubble covers the pixel. A curved mirror turns a small shift on the lens into a large change of reflected direction, so the room map is read at the mip level whose texels span the gap between neighbouring samples. Without this, soft bubbles are grainy at any affordable sample count.

**Burst** (`rupture.js`). Rim arrival time is integrated along meridians from the simulated thickness with `v = sqrt(2 sigma/(rho h))`, about 11 m/s at 500 nm. The dead cell's weight then fades, which moves the neighbours continuously to their new equilibrium. Droplets are closed-form ballistic flights with Stokes drag.

**Physical**: interference colours, foam angles and curvatures, retraction speed, structure of the flow equations. **Art-directed**: buoyancy, stirring and drainage coefficients, relaxation to a drained profile, regeneration as noise-driven sources, small normal ripples, rim finger noise, brightness of rim and spray, a slightly desaturated grade, neighbours ringing after the burst (timing is plausible, not solved), bubble volumes after the burst (not conserved). All bubbles of a scene share one film simulation, seen at different yaw and thickness scale.

References: G. B. Airy's thin-film summation; J. Plateau, *Statique experimentale et theorique des liquides* (1873); F. E. C. Culick, *Comments on a Ruptured Soap Film* (1960); W. Huang et al., *Chemomechanical Simulation of Soap Film Flow on Spherical Bubbles* (2020), for the overall problem (the solver here is a simpler vorticity model, not theirs); C. Wyman et al., *Simple Analytic Approximations to the CIE XYZ Color Matching Functions* (2013).

## Files
| File | Responsibility | Reusable alone? |
|---|---|---|
| `filmflow.js` | Film flow on a sphere, chart helpers, field samplers | Yes: `core/gpu.js`, `core/wgsl` |
| `foam.js` | Plateau cluster builder, ray traversal, border distance | Yes: no imports |
| `iridescence.js` | Spectral film colour table | Yes: `core/gpu.js`, `core/wgsl` |
| `room.js` | Procedural window-lit room as an HDR equirect map | Yes: `core/gpu.js`, `core/wgsl` |
| `rupture.js` | Retracting hole and spray | With `filmflow.js`; its uniform block also needs the `foam.js` fields and `filmN` |
| `effect.js` | Shader, scenes, cameras, timing | No |

## Parameters
| Key | Meaning | Range | Impact |
|---|---|---|---|
| `bottom`, `top` | Drained thickness profile (nm) | 200-1500, 20-600 | Number and order of colour bands |
| `gravity` | Buoyancy of thickness differences | 0-20 | High: flat bands and waves. Low: free swirling |
| `stir`, `jets` | Air forcing: isotropic, banded | 0-20 | Turbulence, shear rolls |
| `drain` | Drainage rate | 0-0.1 | Speed of thinning at the top |
| `regen` | Thin plumes from the bottom pool | 0-10 | Rising mushrooms |
| `black` | Collapse threshold (nm) | 0-120 | Amount of black film |
| `light` | Room brightness on the film | 0.2-5 | Exposure of reflections |
| `border` | Plateau border half-width (mm) | 0.05-1.5 | Line weight in clusters |
| `wave` | Capillary ripple slope | 0-0.08 | Distortion of the windows |
| `drops` | Rim and spray brightness | 0-5 | Burst only |

None changes the cost noticeably.

## Use it in your own project
```js
import { Gpu } from './core/gpu.js';
import { FilmFlow, chartWGSL, fieldWGSL } from './filmflow.js';
import { bakeFilmLUT, filmLutWGSL } from './iridescence.js';

const gpu = await Gpu.create(), film = new FilmFlow(gpu, { m: 1024, n: 256, seed: 3 }), lut = bakeFilmLUT(gpu);
film.set({ gravity: 5, drag: 0.5, drain: 0.012, stir: 5, jets: 5, regen: 3, relax: 0.05, plume: 440, top: 60, bottom: 980, black: 62 });
for (let i = 0; i < 600; i++) { film.step(1 / 60); if (i % 8 === 7) await gpu.sync(); }

const out = gpu.texture({ size: [1024, 512], format: 'rgba16float' });
gpu.screen({ code: `${chartWGSL}
  @group(0) @binding(0) var<storage, read> hBuf: array<f32>;
  @group(0) @binding(1) var lut: texture_2d<f32>;
  @group(0) @binding(2) var smp: sampler;
  ${fieldWGSL('thick', 'hBuf', '1024u')} ${filmLutWGSL}
  @fragment fn fs(in: FsIn) -> @location(0) vec4f { // unwrapped bubble under white light
    let a = in.uv.x * 6.2831853; let b = in.uv.y * 3.14159265;
    let c = chartOf(vec3f(sin(b) * cos(a), cos(b), sin(b) * sin(a)));
    return vec4f(filmR(lut, smp, thick(c.c, c.p), 1.0) * 10.0, 1.0); }` }).full({ hBuf: film.thickness, lut, smp: gpu.samplers.linear }, out);
gpu.flush();
```

## Performance
Measured with the render tool on a Radeon RX 9070 XT that other jobs were sharing, so treat these as upper bounds.

| Quality | Output | Film / flow grid per chart | Samples per pixel | ms/frame |
|---|---|---|---|---|
| preview | 1920x1080 | 1024 / 256 | 1 x (1 / 1 / 6) | 98 hero, 15 cluster |
| high | 1920x1080 | 2048 / 512 | 4 x (2 / 5 / 16) | 110 hero, 58 cluster |
| cinematic | 1920x1080 | 3072 / 512 | 16 x (3 / 9 / 24) | 290-390 hero, 290-490 macro, 360-470 cluster |

Samples are sub-frames x (background / film / defocused film). These are single stills, so the first frame's overhead is included; with the GPU contended, single stills have taken up to 2.4 s.

Estimated GPU memory at cinematic: about 0.35 GB (film 150 MB, room map 90 MB, the rest render targets). Turn down `dofSpp` and `filmSpp` first, then `film`; `flow` below 256 loses the small vortices.

## Limits and ideas
- Secondary reflections stop after one further bounce, and the films inside a cluster reuse the outer film's simulation.
- The spray is drawn over everything: no occlusion and no refraction through it. Beads larger than about two pixels get a rim and a glint, but they do not refract.
- The wobble is a sum of quadrupole modes, not a membrane solve; ripples only tilt normals, so silhouettes stay ellipsoidal.
- Very grazing Plateau borders can break into a short dotted line for a few pixels, and in preview quality soft bubbles still show some grain.
- Windows have no parallax (the room is infinitely far away).
- Extensions: surfactant concentration as a second field, volume-conserving relaxation after the burst, bubbles merging.
