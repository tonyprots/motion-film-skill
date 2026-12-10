# Papercraft world

A pop-up world of printed cardstock: pieces stand on hinges on a printed ground, rise with a springy overshoot, cast
soft coloured shadows, and a long lens with a sharp band turns the scene into a miniature. The kit is
`vendor/papercraft/` (xikhar/papercraft, MIT; what changed: `UPSTREAM.md`). Its own document is
`vendor/papercraft/PAPERCRAFT.md`, its references are in `vendor/papercraft/references/`, its quality bar in
`vendor/papercraft/assets/gallery/`. This file covers how that world lives inside a film.

## Two modes

- **A paper film.** The whole film (or a long stretch) is one paper world the camera looks into. Story, voice,
  captions, titles and critique follow the usual route; the world supplies the picture. The brief says "Style: paper
  world"; the style guide carries the paper spec (below). In `film.js`, `PAPERCRAFT.film({ world, from, to })` comes
  first and the other scenes sit on top of it: titles, labels, plates.
- **Paper scenes.** Some scenes are paper, the rest stay code graphics, interface or footage. A paper scene is a
  set piece (SETPIECES.md) or a metaphor that is easier to build than to draw: a city that grows, a map, a page that
  opens, an object assembled from parts. The world can fill the frame or a window in the scene (`w`, `h`): the lens
  reframes for the window's shape. Several paper scenes can show one world (one page `film/paper/<world>/`, each scene
  with its own stretch and `offset`) or different worlds.

The mode is a decision of step 2 (visual logic of the key beats) and step 5 (style guide), never a default. Paper is a
material, not a theme: take it when the film's point gains from a hand-built world (growth, assembly, a route, a place).

## Commands (project root)
```
sh scripts/papercraft.sh add <world>         # film/paper/<world>/ from the skeleton; the kit in film/papercraft/ (once);
                                             # "papercraft": true in timeline.json (GPU render)
sh scripts/papercraft.sh kit                 # copy the kit again from the skill (after updating vendor/papercraft)
node scripts/render.mjs --at 3,9 [--fmt 9x16]   # frames as usual; the world builds before frame 0 (a few seconds)
node scripts/papercraft_audio.mjs            # the folds' rustle of every world → audio/paper.wav; then mix.py
.venv/bin/python <skill>/vendor/papercraft/scripts/measure.py review/stills/16x9/t9.000.png   # paper look metrics
```

## Building

**The world** is the page `film/paper/<world>/scene.js`. The skeleton shows only the wiring on placeholder pieces:
rises on marks, one camera move, fold sounds. Pieces, prints, palette and light are written for this film from
`vendor/papercraft/PAPERCRAFT.md` (laws 1-12, the paper spec of §3, the structure types) and the kit's references;
the `countryside` example and the gallery are the quality bar, not parts to assemble.

```js
import { at, DUR } from 'papercraft/bridge.js';   // first import: a build error reaches the film's console
const H = createHarness({ autoOpen: false, roam: true, crossTurn: 40, view: { pitch: 46, dist: 44, target: [0, 2, -4] } });
const tower = H.popup(/* … */);
H.cue(at('s2.1', -0.12), () => H.fold(tower));   // the tower rises on the voice mark s2.1
H.setCameraController((t, dt, ctx) => { /* one camera move over the stretch, a function of t */ });
H.start();
```
- `at('<mark>', plus)` is a voice mark on the world's clock. A rise reads ~0.1 s after its cue: to land a piece ON the
  word, start it ~0.1 s early. The world's zero is the scene's `from` minus `offset`; `DUR` is the stretch's length.
- Camera, light (`H.mixMood`) and rises depend on the world's time only: through `H.cue`, the camera controller,
  `H.onStep`. No timers of your own, no `requestAnimationFrame`, no unseeded `Math.random`, as in the rest of the engine (RULES).
- A rise from the flat sheet happens once per film. Later scenes of the same world open already risen: `offset` in
  seconds moves the scene's start further along the world's clock (`offset: 3`: whatever rose in the first 3 s stands).

**The film** is `film/film.js`:
```js
PAPERCRAFT.film({ world: 'harbour', from: 'sc1', to: 'done' });      // "paper film": its own scene, defined first
scene({ name: 's3', from: 's3', to: 's4',                            // "paper scenes"
  build(root, S) { S.P = PAPERCRAFT.stage(root, { world: 'harbour', from: 's3', to: 's4', offset: 6 }); },
  run(t, b, S) { S.P.seek(t); } });
```
`stage` options: `world`, `from`, `to` (required), `w`, `h` (the world's frame in px, default the film's), `z` (order
inside the parent: 0 is under the scene's DOM), `offset`, `hz` (clock steps per second, 480), `query` (switches for the
world's page, e.g. `'mood=dusk'`). A world in a window: `PAPERCRAFT.stage(win, { …, w: 980, h: 800 })`, where `win` is a
DOM block with a radius and `overflow:hidden`.

How it works: the world is a page in an iframe the size of its frame. On every frame (and motion-blur sub-frame) the
film calls `__papercraft.seek(t)`: the world steps a fixed 1/480 s clock from `restart()`, forward by continuing,
backward by replaying from zero. So frame t is the same in any order: `--verify` 12/12, parallel chunks, motion blur
(checked 2026-11-29). A jump far back costs a replay of the stretch from its start; on `--at` it shows only for long worlds.

## Mechanisms and the book (our addition to the kit)
Two modules in `vendor/papercraft/assets/lib/`, not upstream. Both are pure functions of world time, so `seek` lands on
the same frame in any order.

`paper-mechanisms.js` — motion beyond a single hinge: `const M = mechanisms(H)` after `createHarness`.
- `M.gate({ left, right, parent, gap, t0, dur, closed, open })` — doors on vertical hinges (gates, barn doors).
- `M.pullTab(node, { path, t0, t1, face, faceOffset })` — a piece riding a slot (a boat out of its shed, a cart).
- `M.walker(node, { route: [{ t, x, z, y }], hop, stride, waddle, face })` — a figure walking a route.
- `M.volvelle(node, { from, to, t0, t1, axis, wobble })` — a wheel; with `from = to`, bobbing on water.
- `M.spin(node, { axis, rpm, t0, ramp })`, `M.beam({ at, length, rpm, glow })` — spinning and a tracing-paper beam.
- `M.approach(list, { ahead })` — pieces rise in a wave as the camera's focus comes near.
- `snap(tau, { hz, zeta })` — closed-form spring response; `span(t, t0, t1)` — eased progress.

`paper-book.js` — a pop-up book on a table: `const B = book(H, { w, d, cover, paintR, paintL, title })`.
- `B.open(t0, dur)` / `B.close(t0, dur)` — the cover turns and bounces once off the table; `B.theta(t)` is the spread angle.
- Pieces go on the pages: `H.popup(pts, paint, { parent: B.right, x, z })` (coordinates from the spine).
- `B.rise(list, { from: 70, to: 150 })` — pieces stand as the spread passes their angle (degrees).
- `B.vfold({ z, alpha, pts, paint })` — a V-fold across the gutter, a closed-form rigid linkage.
- The book as the film's opening: its own world `film/paper/book/` in `PAPERCRAFT.stage`, cut into the big world.

Rules learned the hard way (details in `vendor/papercraft/references/mechanisms.md` §15):
- Piece rotations use Euler `YXZ`: heading first, then tilt.
- A piece is seen flat first, then stands: a rise before it enters the frame is lost.
- A V-fold in the closed book lies along the spine: `z + height·sin(alpha)` must stay on the page.
- A single card turned to the camera beats a cross with an elliptic crown, which reads as a propeller.
- Print (`ink(c, 'print')`) is not part of the silhouette: parts joined only by print fall apart. Draw joints as cut.
- The subject of a beat sits in the focus band, across the line of sight, not in the blurred foreground.

## The paper spec in the style guide
In paper mode the block of `vendor/papercraft/PAPERCRAFT.md` §3 (BRIEF … QA) is filled with numbers in
`docs/style_guide.md` before the first piece. FORMAT and SOUND come from the film: formats from `timeline.json`, sound
from this file, "Sound". The palette is derived from the film's brief, not from the kit's example or gallery. The film's
theme (`theme`) styles the DOM layers (titles, labels, plates); the world has its own palette, but the two have to agree
in one frame: a title over the world sits on the world's pale ground or on a theme plate, never on a busy piece.

## Sound
- Folds: every piece that starts to rise or fold logs an event with its size and place in the frame;
  `papercraft_audio.mjs` renders them as the kit's warm, sparse rustle and places them on the film's clock in
  `audio/paper.wav`. `mix.py` takes it as its own stem at the SFX level, with the room; `"mix": { "paper": -2 }` trims it.
  Do not double the same rises with `sfx_layout.py` hits.
- Music comes from the film's usual route (`music_source.py`), not the kit's piano (`paper-music.js`). Paper sits 16-20 dB
  under music and voice; the rustle is never a continuous bed.

## Checks
On top of the film's usual gates:
- `vendor/papercraft/PAPERCRAFT.md` §8, the paper checklist, on stills of every format (ground past every edge, no
  horizon; crosses, not flat standees; contact shadows; the cut edge; the sharp band on the subject; nothing glossy).
  `look.md` §12, the fake-paper tells, before the first critique round and before delivery.
- The kit's `measure.py` on a still of the world (profile `storybook` by day, `dusk`, `night`): a gate, not proof.
- The critic gets the path to `vendor/papercraft/PAPERCRAFT.md` §1 and §8 along with CRITIQUE.md and checks the paper
  scenes against them too.
- `render.mjs --verify --all` once per project after the first paper scene.

## Limits
- Only the kit's 3D harness. The 2D harness (`popup-2d`) needs a hero and is not wired in.
- Text inside the world is printed into the prints; titles and captions are the film's DOM on top.
- The world builds before frame 0 in every render process (each of 4 workers builds it again): heavy prints lengthen
  the start; `__papercraft.printStats()` in the world's console says what to trim (`vendor/papercraft/references/three-js.md` §9).
- The kit's image generation (`image-gen.md`) only when asked directly, like the film's generated inserts.

## Updating the kit
`vendor/papercraft/VERSION` names the commit it came from. To update: replace `vendor/papercraft/` with a fresh copy of
the repository's `skills/papercraft/`, rename `SKILL.md` to `PAPERCRAFT.md` (or it surfaces as a separate skill), carry
the film-mode change over into `assets/templates/popup-3d/harness.js` (every line marked `motion-film`), and check it on
a test project: frames, `--verify --all`, `papercraft_audio.mjs`. In projects: `sh scripts/papercraft.sh kit`.
