# Phenomena

24 visual effects made entirely with code: raw WebGPU, native ES modules, no runtime dependencies and no build step. There are no downloaded textures, models or stock footage. Most effects are driven by a real simulation, and each README says which parts are simulated and which are art-directed.

Everything is MIT licensed. Take a whole effect, a single module, or just a shader.

<table>
<tr>
<td width="33%" valign="top"><a href="effects/03-zero-g-water"><img src="docs/images/03-zero-g-water.jpg" alt="Zero-Gravity Water"></a><br><b><a href="effects/03-zero-g-water">Zero-Gravity Water</a></b><br><sub>Weightless water in an orbital module: drops collide, merge and ring under real surface tension, each one a lens holding an upside-down window.</sub></td>
<td width="33%" valign="top"><a href="effects/05-ferrofluid"><img src="docs/images/05-ferrofluid.jpg" alt="Ferrofluid in a Magnetic Field"></a><br><b><a href="effects/05-ferrofluid">Ferrofluid in a Magnetic Field</a></b><br><sub>A black magnetic liquid turns into a crown of spikes. The free surface is solved from magnetic traction, gravity and surface tension, then ray traced as a dark mirror in front of one huge red sun.</sub></td>
<td width="33%" valign="top"><a href="effects/06-fireball"><img src="docs/images/06-fireball.jpg" alt="Fireball"></a><br><b><a href="effects/06-fireball">Fireball</a></b><br><sub>A fuel-air explosion between container stacks at dusk: burning gas is simulated in 3D, soot folds over the fire, and the fire is the only light in the yard.</sub></td>
</tr>
<tr>
<td width="33%" valign="top"><a href="effects/07-smoke-column"><img src="docs/images/07-smoke-column.jpg" alt="Rising Smoke"></a><br><b><a href="effects/07-smoke-column">Rising Smoke</a></b><br><sub>A single ribbon of incense smoke rises, wavers and breaks into mushrooms and turbulence. The air is a 3D fluid simulation; the smoke is a set of thin sheets woven through it.</sub></td>
<td width="33%" valign="top"><a href="effects/09-lava"><img src="docs/images/09-lava.jpg" alt="Lava"></a><br><b><a href="effects/09-lava">Lava</a></b><br><sub>Pahoehoe toes creep over older black rock at blue hour. Skin is born incandescent at the nose, ages, buckles into ropes and splits.</sub></td>
<td width="33%" valign="top"><a href="effects/17-lightning"><img src="docs/images/17-lightning.jpg" alt="Branching Lightning Discharge"></a><br><b><a href="effects/17-lightning">Branching Lightning Discharge</a></b><br><sub>A stepped leader grows by dielectric breakdown in a solved electric field, touches a flooded salt flat and lights a storm from the inside.</sub></td>
</tr>
<tr>
<td width="33%" valign="top"><a href="effects/21-soap-bubbles"><img src="docs/images/21-soap-bubbles.jpg" alt="Iridescent Soap Bubbles"></a><br><b><a href="effects/21-soap-bubbles">Iridescent Soap Bubbles</a></b><br><sub>Soap film flows on the sphere under gravity and stirring air; its thickness is turned into colour by spectral interference, and clusters obey Plateau's laws exactly until one bursts.</sub></td>
<td width="33%" valign="top"><a href="effects/23-diamond"><img src="docs/images/23-diamond.jpg" alt="Diamond"></a><br><b><a href="effects/23-diamond">Diamond</a></b><br><sub>A brilliant-cut diamond turns on its point in a narrow beam. Every pixel sums the exact tree of internal reflections, wavelength by wavelength; forward-traced photons throw the spectrum on black slate.</sub></td>
<td width="33%" valign="top"><a href="effects/36-non-euclidean"><img src="docs/images/36-non-euclidean.jpg" alt="Non-Euclidean Space"></a><br><b><a href="effects/36-non-euclidean">Non-Euclidean Space</a></b><br><sub>A travertine cloister in curved space, where the hall next door may lie on its side. Every pixel follows a true geodesic from room to room, through any curvature.</sub></td>
</tr>
<tr>
<td width="33%" valign="top"><a href="effects/38-recursive-portals"><img src="docs/images/38-recursive-portals.jpg" alt="Recursive Spatial Portals"></a><br><b><a href="effects/38-recursive-portals">Recursive Spatial Portals</a></b><br><sub>A gilded frame stands in a green salon, and inside it stands the same salon, larger, turned and a moment later. Every ray really travels through.</sub></td>
<td width="33%" valign="top"><a href="effects/41-black-hole"><img src="docs/images/41-black-hole.jpg" alt="Black Hole Accretion Disk"></a><br><b><a href="effects/41-black-hole">Black Hole Accretion Disk</a></b><br><sub>A spinning Kerr black hole bends the light of a simulated accretion disk. Every pixel integrates a photon geodesic; every filament is gas wound up by orbital shear.</sub></td>
<td width="33%" valign="top"><a href="effects/45-coronal-mass-ejection"><img src="docs/images/45-coronal-mass-ejection.jpg" alt="Solar Coronal Mass Ejection"></a><br><b><a href="effects/45-coronal-mass-ejection">Solar Coronal Mass Ejection</a></b><br><sub>A filament channel on the Sun loses its balance: the twisted rope tears upward, drives a shock through the corona and leaves an arcade of reconnected loops raining plasma.</sub></td>
</tr>
<tr>
<td width="33%" valign="top"><a href="effects/46-woven-water"><img src="docs/images/46-woven-water.jpg" alt="Woven Water"></a><br><b><a href="effects/46-woven-water">Woven Water</a></b><br><sub>Threads of flowing water interlace over and under into a living cloth that hangs, ripples in the wind, tears into drops and weaves itself again.</sub></td>
<td width="33%" valign="top"><a href="effects/47-crystallizing-smoke"><img src="docs/images/47-crystallizing-smoke.jpg" alt="Smoke Crystallizing into Solid"></a><br><b><a href="effects/47-crystallizing-smoke">Smoke Crystallizing into Solid</a></b><br><sub>A curl of simulated smoke freezes from within: a front runs along the gas and leaves clear faceted glass exactly where the smoke hung.</sub></td>
<td width="33%" valign="top"><a href="effects/48-reconstruction"><img src="docs/images/48-reconstruction.jpg" alt="Matter Reconstructing Itself"></a><br><b><a href="effects/48-reconstruction">Matter Reconstructing Itself</a></b><br><sub>A shattered blue-and-white dragon vase remembers its shape: sherds leave the floor, whirl, find their neighbours and are soldered together by running gold.</sub></td>
</tr>
<tr>
<td width="33%" valign="top"><a href="effects/49-silk-threads"><img src="docs/images/49-silk-threads.jpg" alt="Silk Threads"></a><br><b><a href="effects/49-silk-threads">Silk Threads</a></b><br><sub>A rope of crimson and gold silk draws itself into a knot, then springs open into its filaments. Every fibre is geometry; the knot is a simulated rod in contact with itself.</sub></td>
<td width="33%" valign="top"><a href="effects/50-nightfall"><img src="docs/images/50-nightfall.jpg" alt="Nightfall"></a><br><b><a href="effects/50-nightfall">Nightfall</a></b><br><sub>The night is a cloth with holes in it, hung in front of a morning. Somebody pulls the thread.</sub></td>
<td width="33%" valign="top"><a href="effects/51-sparks"><img src="docs/images/51-sparks.jpg" alt="Sparks"></a><br><b><a href="effects/51-sparks">Sparks</a></b><br><sub>An abrasive saw bites into a steel beam on the wet floor of a dark workshop. Burning iron droplets fly, burst, bounce and light the place.</sub></td>
</tr>
<tr>
<td width="33%" valign="top"><a href="effects/52-strange-attractor"><img src="docs/images/52-strange-attractor.jpg" alt="Strange Attractor"></a><br><b><a href="effects/52-strange-attractor">Strange Attractor</a></b><br><sub>Silk carried by chaos: thousands of threads, millions of points, each tracing a chaotic differential equation. The equations change while the camera is inside them, and the same threads weave a new form.</sub></td>
<td width="33%" valign="top"><a href="effects/53-flood"><img src="docs/images/53-flood.jpg" alt="Flood"></a><br><b><a href="effects/53-flood">Flood</a></b><br><sub>A wall of water bursts through the portal of a sunlit stone hall and breaks around its columns.</sub></td>
<td width="33%" valign="top"><a href="effects/54-living-gold"><img src="docs/images/54-living-gold.jpg" alt="Living Gold"></a><br><b><a href="effects/54-living-gold">Living Gold</a></b><br><sub>Liquid gold creeps over a dark stone knot, pushes fingers ahead of itself, swallows stray beads and closes over the stone.</sub></td>
</tr>
<tr>
<td width="33%" valign="top"><a href="effects/55-red-silk"><img src="docs/images/55-red-silk.jpg" alt="Red Silk"></a><br><b><a href="effects/55-red-silk">Red Silk</a></b><br><sub>A sheet of crimson satin is thrown across a dark stage by the wind, hides a sculpture for a heartbeat and then becomes its dress. A real cloth simulation meets a figure made of one distance function.</sub></td>
<td width="33%" valign="top"><a href="effects/56-golden-sky"><img src="docs/images/56-golden-sky.jpg" alt="Golden Sky"></a><br><b><a href="effects/56-golden-sky">Golden Sky</a></b><br><sub>Towering cumulus grown from thermals, lit by a physical sunset: silver linings, shafts and a mirror lake.</sub></td>
<td width="33%" valign="top"><a href="effects/57-smoke-sphere"><img src="docs/images/57-smoke-sphere.jpg" alt="Smoke Around a Sphere"></a><br><b><a href="effects/57-smoke-sphere">Smoke Around a Sphere</a></b><br><sub>Sheets of smoke in a wind tunnel split on a chrome sphere, peel off its shoulders and roll up into vortices.</sub></td>
</tr>
</table>

## Run it

You need [Node.js](https://nodejs.org) and a browser with WebGPU, such as a recent Chrome or Edge. A good desktop GPU helps: several effects are heavy.

```
git clone https://github.com/pradeepxkapoor/phenomena.git
cd phenomena
npm install
npm run dev
```

Open the address it prints to see the gallery, and click an effect to run it live. Live previews use lower quality than the pictures above, which are offline renders.

## Render stills and video

This uses your installed Chrome in the background and writes images to `.work/` and video to `media/`.

```
node tools/render.mjs 49 still --shot open --t 3 --quality cinematic
node tools/render.mjs 49 sheet --shot open
node tools/render.mjs 49 video
```

If npm did not run the install script of `ffmpeg-static`, allow it with `npm install-scripts approve ffmpeg-static` and install again, or set the `FFMPEG` environment variable to your own copy.

Use an effect's number or any folder that has an `index.html`. `--set name=value` changes a parameter.

## Reuse an effect

Each effect folder holds a scene (`effect.js`) and separate modules for its simulation, geometry and materials. Its README lists which files work on their own, the parameters, and a code snippet.

To lift one out, copy its folder, `core/`, and the `lib/` modules it uses, keeping the same folder layout:

| Effect | Shared modules |
|---|---|
| [Zero-Gravity Water](effects/03-zero-g-water) | `core/` only |
| [Ferrofluid in a Magnetic Field](effects/05-ferrofluid) | `core/` only |
| [Fireball](effects/06-fireball) | `lib/fluid3d`, `lib/env` |
| [Rising Smoke](effects/07-smoke-column) | `lib/fluid3d` |
| [Lava](effects/09-lava) | `core/` only |
| [Branching Lightning Discharge](effects/17-lightning) | `core/` only |
| [Iridescent Soap Bubbles](effects/21-soap-bubbles) | `core/` only |
| [Diamond](effects/23-diamond) | `core/` only |
| [Non-Euclidean Space](effects/36-non-euclidean) | `core/` only |
| [Recursive Spatial Portals](effects/38-recursive-portals) | `core/` only |
| [Black Hole Accretion Disk](effects/41-black-hole) | `core/` only |
| [Solar Coronal Mass Ejection](effects/45-coronal-mass-ejection) | `core/` only |
| [Woven Water](effects/46-woven-water) | `lib/mpm`, `lib/xpbd` |
| [Smoke Crystallizing into Solid](effects/47-crystallizing-smoke) | `lib/fluid3d`, `lib/mesh` |
| [Matter Reconstructing Itself](effects/48-reconstruction) | `lib/rigid`, `lib/raster`, `lib/mesh` |
| [Silk Threads](effects/49-silk-threads) | `lib/particles` |
| [Nightfall](effects/50-nightfall) | `lib/xpbd` |
| [Sparks](effects/51-sparks) | `lib/raster` |
| [Strange Attractor](effects/52-strange-attractor) | `core/` only |
| [Flood](effects/53-flood) | `lib/liquid` |
| [Living Gold](effects/54-living-gold) | `lib/mesh`, `lib/env` |
| [Red Silk](effects/55-red-silk) | `lib/xpbd`, `lib/mesh`, `lib/raster` |
| [Golden Sky](effects/56-golden-sky) | `lib/env` |
| [Smoke Around a Sphere](effects/57-smoke-sphere) | `lib/fluid3d` |

To show one on your own page:

```html
<script type="module">
  import { mount } from './core/runner.js';
  import effect from './effects/49-silk-threads/effect.js';
  mount(effect);
</script>
```

## Shared modules

| Folder | What it does |
|---|---|
| [`core`](core) | small WebGPU layer, maths, shader snippets, post-processing, effect runner |
| [`lib/fluid3d`](lib/fluid3d) | smoke, fire and combustion on a 3D grid |
| [`lib/liquid`](lib/liquid) | FLIP/APIC water with whitewater and a surface renderer |
| [`lib/xpbd`](lib/xpbd) | cloth, threads and soft bodies |
| [`lib/rigid`](lib/rigid) | rigid bodies and fracture |
| [`lib/mpm`](lib/mpm) | material point method: sand, snow, lava, jelly (experimental) |
| [`lib/particles`](lib/particles) | millions of points, strands and lit puffs |
| [`lib/mesh`](lib/mesh) | meshing, deformation and surface tools |
| [`lib/raster`](lib/raster) | forward renderer with soft shadows and reflections |
| [`lib/pathtrace`](lib/pathtrace) | compute path tracer with dispersion |
| [`lib/env`](lib/env) | physical sky, clouds, water and terrain |

[docs/AUTHORING.md](docs/AUTHORING.md) explains how to write a new effect.

## Good to know

- Developed and tested on one machine: Windows 11, Chrome, AMD RX 9070 XT. Other setups should work but are untested.
- Heavy effects can use several gigabytes of GPU memory at full quality.
- `lib/mpm` is unfinished; the other modules are used by the effects or their own demos.

## License

[MIT](LICENSE)
