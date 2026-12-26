# Sky, water, exposure, a drawn world, ready effects and worlds

Tools for a strong shot. Open when the shotlist asks for a set piece or when a 3D scene looks flat. They are engine files,
nothing to install; the rules of the WebGL layer (ENGINE.md) apply here too.

| Need | Tool | Price |
|---|---|---|
| a blow, a birth, a disaster, luxury, space | a ready effect, `effect_clip.mjs` | 4 s at 30 fps: 2.5-5 min, once |
| a landscape, space, a wave, a reef, a volcano | a ready world, `effect_clip.mjs world:…` | 4 s: from 40 s (space) to 8 min (canyon) |
| one cloud close up, a storm, a moonlit night | `effect_clip.mjs cloud:…` | 4 s: about 1.5 min |
| open sea under a real sky | `effect_clip.mjs ocean` | 4 s: about 2 min |
| a flight above clouds, height, dawn | `skies(root, …)` | 6 s at 24 fps: about 8 min |
| an object close up: product, model, still life | `exposure(L, …)` | the render takes 3.5 times longer |
| a memory, an intention, a drawn explanation | `painted(L, …)` | the render takes 1.6-1.9 times longer |
| a pause, an opening, a background behind a title | `clearWater(canvas)` | 23 ms per drawing |

Measured on an M1 at 1920×1080. One of them per scene; never `exposure` and `painted` together. The layer of a hidden scene must not
be computed: `L.frame` and `S.frame` return `false`, call the water only during its seconds.

## Ready effects: `scripts/effect_clip.mjs`

24 physical scenes of `phenomena`: explosion, sparks, smoke, lava, lightning, soap bubbles, diamond, black hole, solar eruption, silk,
living gold, flood, sunset clouds and more. The script computes an effect in a separate offline browser, puts its frames into
`assets/broll/`, writes the entry into `timeline.json` and runs `sync.mjs`. `--at` is a name from `marks`.

```bash
node scripts/effect_clip.mjs list                                          # effects, shots with the length of the action, parameters
node scripts/effect_clip.mjs 51 --id sparks --at hero --seconds 3 --sub 4  # a draft in every format of the film
node scripts/effect_clip.mjs 51 --out sparks.mp4 --seconds 3               # only an mp4, for a deck for example
```

- When: one strong shot. One or two per film: each has its own light and character, several in a row look like a showcase.
- It is a whole shot with its own camera and light. Your object cannot stand inside; text goes on top.
- Time on an M1, 1080p, 8 sub-frames: from 0.5 s a frame (bubbles) to 1.7 s (sunset). For a draft `--sub 4`. A repeat with the same
  `--id` replaces the insert, the old frames go to `assets/broll/versions/`.
- Choose the length by the shot in `list`: most actions fit into 4-5 s.
- Compute once and keep the files: a repeat looks the same but is not the same bytes. `render.mjs --verify` passes, because the film
  reads finished frames.
- Most colours are not parameters. Match with a grade or change the code of the scene.
- 9:16 is computed separately with its own camera: a wide action may leave the frame, look at both formats.
- `broll.py` skips these inserts: no provider, nothing leaves the machine.

## Ready worlds, clouds and an ocean: the same command

```bash
node scripts/effect_clip.mjs world:canyon --perf 1 --seconds 4                            # how long it takes; writes nothing
node scripts/effect_clip.mjs world:canyon --id canyon --at hero --draft 1                 # a draft: short side 480
node scripts/effect_clip.mjs world:canyon --id canyon --at hero --params '{"slide":[0,20]}'
node scripts/effect_clip.mjs cloud:supercell --shot storm --id storm --at build --params '{"move":[0,0,2],"yaw":10}'
node scripts/effect_clip.mjs ocean --shot sunset --id sea --at end --params '{"forward":4}'
```

**`world:<name>`**: 30 landscapes, waters and space scenes of `glsl-studies`; names are in `list`, a part of a name is enough. Canyon,
dunes, reef, volcano, crater, karst, geyser terraces, a snow ridge, a breaking wave, a brook, galaxies, a comet, a supernova.
- The motion is a loop of 3 s. The second turn comes from memory, so a long clip with a still camera costs as much as three seconds.
- Camera of the landscapes: `slide` is a sideways move in metres, from and to; your own is `eye`, `target` and the arrival, `eyeTo`,
  `targetTo`. Water and space have a fixed view, the script says so.
- `--shot close` is a close view; `light`: 0 main, 2 grazing, 3 backlight; `speed` is the pace.
- A landscape with a still camera looks like a photograph: always give it a `slide`.

**`cloud:<kind>`**: `cumulus`, `cumulonimbus`, `cirrus`, `lenticular`, `mammatus`, `stratocumulus`, `supercell`, `sea`; the light is
`--shot`: `gold`, `silver`, `dawn`, `alpine`, `ember`, `storm`, `moon`. Parameters: `seed`, `speed`, `move` (km), `yaw`, `zoom`,
`density`, `haze`, `rays`, `exposure`. The whole cloud is in the frame; for a flight through a real atmosphere use `skies()`.

**`ocean`**: the water of `web-ocean` under the sky of `skies()`: waves reflect the same clouds, the path of light fades when the sun
is behind a cloud. `--shot sunset|day|storm`. Parameters: `sun`, `sunAz`, `cover`, `at` (another part of the clouds), `wind`, `height`,
`yaw`, `pitch`, `fov`, `forward`, `rise`, `turn` (m/s, degrees a second), `windSpeed`, `waves`, `foam`, `exposure`. Keep the camera above
the waves: `height` greater than `waves`. Objects do not stand on it: for a boat use `sea()`.

## Speed of the clips

- `--perf 1` first: six frames and a forecast. Then `--draft 1`: composition and motion are visible; compute the final after approval.
- The render of the film hardly changes: it reads finished frames. `render.mjs --perf` shows the price of the scene with its clip.
- Two runs at once reset the video card, so the script waits for its turn, behind other sessions too. Do not render a WebGL film meanwhile.
- A heavy world (canyon, dunes) when time is short: `--size 1280x720` is 1.6 times faster, in a moving landscape the difference is small.
- A black frame after a reset is caught: the script stops with an error.

## Real sky and clouds: `skies(root, …)`

Takram's atmosphere and volumetric clouds: the sun itself colours the sky and the clouds from noon to sunset. Use instead of `world()`
where the camera flies above or between clouds.

```js
const S = await skies(document.querySelector('[data-scene="hero"]'), { cover: 0.45, wind: [12, 4] });
S.frame((t) => { S.sun(18 - t * 1.2, 40); S.fly([0, t * 60, 3400], [300, 1000, 3250]); });   // metres: east, north, up
C.glDone();
```

- When: flight, height, dawn, scale. Seen from the ground there is an empty dark surface below: cover it with your own land or stay
  with `world()`.
- Slow: 6 s, 1080p, 24 fps, with motion blur: 482 s.
- `lat` is the latitude, 25 by default. Not near 45: two halves of the cloud map meet there, and a view to the east or west shows a
  straight vertical cut through the clouds.
- `init.sh` does not copy the sky files (11 MB): `cp -R <skill>/library/skies assets/skies`. No network.
- `lib/skies.js` is built from `library/skies/skies.src.js` with the Takram packages; three and postprocessing come from the toolchain.
- A frame is a function of time: accumulation between frames is off.

## Real exposure: `exposure(L, …)`

A frame is made of 32 drawings inside one `seek(t)`, each from its own point of the lens and of the lamp. The shadow is sharp at the
foot and soft far away, depth blur has no halos, edges are clean.

```js
L.renderer.shadowMap.enabled = true; L.renderer.shadowMap.type = THREE.PCFShadowMap;
exposure(L, { samples: 32, lights: [{ light: key, size: 0.5 }], lens: 0.011, focus: () => dist });   // metres of the scene
```

- When: objects close up, a product, a model, a still life. No difference for flat graphics, text and clouds.
- Replaces the effect chain of the layer: `dof`, `bloom`, `glow` and `vignette` do not run with it. Do not combine with `world()` and
  `sea()`: they are drawn in that chain.
- Lamp: `shadow.radius = 1`, `normalBias` about 0.006; materials: `shadowSide = side`, or a bright crescent appears at the foot.
- Bands in the far shadow of thin twigs mean too few drawings: 64.

## A drawn world: `painted(L, …)`

Any 3D scene as a drawing: brush marks on surfaces, an ink line on silhouettes and folds.

```js
painted(L, { steps: 3, brush: 7, line: 1.3, ink: '#2a2236' });    // cartoon: even steps of light
painted(L, { steps: 0, brush: 11, line: 1.1 });                   // gouache over the real light and texture
```

- When: an explanation, a story, the past, a thought, a model of an intention. Not for a product that must be recognised.
- Chosen for the whole film or for one memory scene, not mixed with photographic shots.
- `mesh.userData.ink = 0` removes the line (sky, water, distance); an equal number joins parts into one silhouette.
- With `steps > 0` materials are replaced by simple ones and textures disappear: give an object its colour as a colour, not a picture.
- Brush and paper are fixed to the screen. In a fast move objects slide under them, so keep the camera slow.
- The effect chain of the layer does not run, as with `exposure`.

## Clear water: `clearWater(canvas)`

A finished picture: waves, stones on the bottom, moving light, a lens star on the sun. Objects do not stand in it: for a boat or an
island use `sea()`. Best between pitch −0.95 (stones) and −0.23 (horizon); the far shore is a flat strip, do not hold on it.

```js
import { clearWater } from './lib/clear-water.js';                      // in film/gl.js
const c = document.createElement('canvas'); c.width = C.W; c.height = C.H; root.prepend(c);
const draw = await clearWater(c);
C.hooks.after.push((t) => { if (t >= a && t < b) draw(t, { y: 1.1 + t * 0.2, pitch: -0.7 }); });   // x y z yaw pitch fov sunEl sunAz
```

## Verified

2026-12-25: all five in one film from `init.sh`, 16:9 and 9:16, `--verify` 12/12 in each. 2026-12-26: a world, a cloud, the
ocean and the sky facing east in one film, 16:9 and 9:16, `--verify` passes. Origins and licences: `UPSTREAM.md`.
