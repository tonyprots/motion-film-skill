# A room: materials, light, reflections, people

Open this when a shot is an interior or objects seen close: a desk, a workshop, a shelf, a person at a device. For sky, sea
and flight use `world` (ENGINE.md "Worlds and set pieces"); flat graphics need no 3D. A room shot is a set piece: when one is
justified is in SETPIECES.md.

The code is `engine/lib/room.js`. It gathers modules shared with the cinematic-deck skill (`surfaces`, `scene-light`,
`floor-reflection`, `sculpt`, `figure`, `wardrobe`). **Never edit those here**: the list and checksums are in
`engine/shared.json`, the check is `node scripts/shared.mjs`, run in the skill folder.

## Assembly

```js
// film/gl.js, timeline.json "webgl": true
import { layer, THREE } from './lib/gl.js';
import { room, make, mergeStatic, envFrom, figure, LOOKS, walked } from './lib/room.js';
const L = await layer(root, { bg: '#e6d5b8', fov: 30 });         // an opaque background: the room passes write alpha 1
L.renderer.shadowMap.enabled = true;                              // and one DirectionalLight with castShadow
set.add(new THREE.Mesh(geo, make('wood', ['#7C5334', '#B98C5E'], { roughness: 0.4 })));
mergeStatic(set);                                                 // once everything that stays still is in place
L.scene.environment = envFrom(L.renderer, cards, { bg: '#6d5d4b' });
room(L, { floor: 0.5, ao: 0.85 });                                // once, after layer()
const who = figure(LOOKS[7]); L.scene.add(who.root);
L.frame((t) => { who.pose({ t, walk: walked(t - 1, 3, 2.6) / 0.6 * Math.PI, swing: 0.75 }); });
C.glDone();
```

## Materials (`make`)

`wood blocks brick plaster enamel brushed brass castIron leather cloth paper marble slate stone snow`. Sizes are in metres:
a brick is 0.26 × 0.078. Colour is a parameter: ten colours of cloth are one shader.

- Light and environment first, material second: in flat light a good recipe is still plastic. Metal shows only what is around
  it: if metal looks black, put a light card in `envFrom` where its visible face looks.
- An environment made of your own cards is darker than the stock `room`: set the scene's `environmentIntensity` again and check
  text contrast with `--lint`.
- A table is separate boards and legs, not one box: `mergeStatic` writes the grain direction for each part.
- A fine pattern fades out by itself when it gets smaller than a pixel. In your own recipe (`surface`) that is `show(frequency)`.
- `space: 'world'` is only for things that never move (a wall, a floor): on a moving object the pattern swims.

## Floor and corners (`room`)

- `ao` is the shade in corners and under objects: without it table legs look pasted on. `floor` is the reflection in the floor:
  0.3–0.6 for lacquered wood, 0 outdoors (the floor is found by height, so snow and grass would shine).
- Only what is in the frame can be reflected. Keep the main reflected object away from the edge.
- The noise of the shade is seeded. The stock three.js `GTAOPass` takes `Math.random`: every browser gets its own pattern, and
  the shade can jump where the chunks of a parallel render meet. Do not add that pass directly.

## People (`figure`)

A sculpted character with a large head, not photorealism. It is a style of its own: do not mix it with `ACTOR` or `PUPPET` in
one film, and agree it with the customer on styleframes, before scenes are built. No agreement, no people.

- A pose is a pure function of its arguments; breathing and blinking come from `t`. Take `figure` from `room.js`, not from
  `figure.js`: the arm that remembered the previous frame is fixed there.
- Walking: `m = walked(t, metres, seconds)`, the person moves by `m`, `walk: m / 0.6 * Math.PI`, and the feet do not slide.
- Taking, pressing: `reach: { r: [x, y, z, k] }` puts the palm at a point of the world, `k` 0 → 1. The arm reaches 0.6 m from the
  shoulder and no further.
- Up to 4–5 full figures in a frame, distant ones with `lo: true`. Building takes about half a second per person, before frame 0.
- Show the customer a profile and a close-up of the hair early: the style is most visible there.

## Sound from motion

Take the second of a sound from the motion, not by ear: `footfalls(3, 2.6)` gives the seconds after the first step at which a
foot takes the weight; `crossings(f, levels, seconds)` does the same for any motion `f(t)`. When the motion moves, the sound
moves with it. Only what physically happens in the frame makes a sound; a repeated sound changes pitch slightly. How many
sounds: AUDIO.md, and that is few.

## Checks

- `--verify` in both formats, `--perf` before the draft. A room with a person takes almost three times as long as the same scene
  with plain materials: 8 seconds of 1080p60 took 133–151 s against 51 s (2026-12-25, Apple Silicon, other programs running).
- Texture ripple: `node scripts/ripple.mjs --fmt <fmt> --at <moments where only the camera moves>`. `review.py --flicker` does not
  see it. A walking person and running numbers trigger it too; that is not ripple.
- For 9:16 place the camera separately with `C.pick`.
- After updating the shared modules (`node scripts/shared.mjs --pull` in the skill folder) repeat `--verify` and the ripple check.
