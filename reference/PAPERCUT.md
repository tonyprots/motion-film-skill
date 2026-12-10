# Camera, paper transitions, film and titles (`lib/camera-moves.js`, `lib/papercut.js`)

Ported from papercut-explainer (MIT, commit 8d79194, `UPSTREAM.md` §2f). Both modules are loaded in
`engine/index.html`: `camera-moves.js` after `camera.js`, `papercut.js` after `paper.js`. A frame depends on t only:
no timers, rAF or `Date`, randomness comes from a seed only, no `mix-blend-mode` and no CSS 3D.
Time is in seconds; `at` is a mark or a beat. The modules add no sounds and a transition makes no sound. If you need a
material sound, put it in `timeline.json` yourself, but never a whoosh.

## Storyboard rules

- A plain push-in (`snapZoom`, `pullBack`, `CAM.rig` without a change of shot) in at most a third of the scenes. The
  rest rely on a change of shot, a moving subject or stillness.
- At most one `pageTurn` or `tearAway` per film. Two of them make a device, not an event.
- Cut mostly with straight cuts. A paper transition goes where the meaning changes: a chapter, a verdict, "deleted".
- `CAM.shake` only on a physical impact, and at most once per film. `snapZoom` has no shake by default.
- Camera moves drive the inner scene container (a full-frame `.abs`), not the root: during a cut the transition owns
  the root (transform and clip).

## Camera: `window.CAM` (`lib/camera-moves.js`)

A move returns properties for `put()` on the camera container: `{x, y, s, r, css, filter?}`. Combine moves with
`CAM.chain(a, b)`.

| Name | What and when | Options |
|---|---|---|
| `snapZoom(t, at, o)` | hard push to a point on a hit: 1 → 1.25 in 0.13 s, back to 1.17, then a slow creep | `x, y, to, settle, shake` (0), `roll`, `smear` (true), `seed` |
| `pullBack(t, at, o)` | opening: the frame starts tight on a detail and pulls back to the wide shot | `from` (2.8), `dur` (1.2), `x, y`, `smear` |
| `rackFocus(t, at, o)` | focus pull between planes, one call per plane | `from` (0), `to` (16 px), `dur` (0.47), `back` (mark) or `hold`, `bleed` |
| `focusPulse(t, at, o)` | the lens hunts for focus on a still frame as a number or an object lands | `dur` (0.6) |
| `dollyZoom(t, at, z, o)` | "vertigo": the subject keeps its size, the background shrinks, the foreground grows. Given per depth layer `z` | `dur, strength` (1.5), `grow, focus` (0.45), `depth, origin, cover` |
| `crab(t, stops, z, o)` | sideways move across a scene wider than the frame, with stops and parallax | `at, hold, move, parallax` (0.5), `focus, blur, key` |
| `crane(t, at, z, o)` | vertical move over a tall scene: `drop` (down) or `rise` (up with a tilt) | `mode, height, dur, pitch` (14), `parallax, origin, blur` |
| `dutch(t, at, o)` | the frame tips to an angle with a jolt, then judders every other frame. For alarm and failure | `deg` (10), `judder, seed` |
| `handheld(t, o)` | handheld camera: seeded drift and breathing; `settle` freezes by a mark | `amount` (6 px), `roll, rate, settle, seed` |
| `smear(t, move, o)` | painted motion smear of a fast move, visible on stills too. Returns a `filter` string | `kind` (`auto`, `zoom`, `x`, `y`), `k, max` (12), `key` |
| `timeRamp(t, segs, o)` | slow motion, freeze or speed-up through the inner clock `r.t` passed to `run` | `segs: [{until, rate}]`, `from, ease, push` |
| `tiltShift(parent, o)` | "miniature": blurred bands at top and bottom, `build()` → `{run(t, k)}`. Uses `backdrop-filter`; run `--verify` after edits | `focus` (0.5), `band, blur, sat, z` |
| `povMask(parent, o)` | view through a keyhole, lens, binoculars or phone, `build()` → `{run(t)}` → properties for the content | `kind, x, y, size, at, sway, zoom, ink, rim, reticle` |

## Transitions: `window.PAPERCUT` (`lib/papercut.js`)

The simplest form is `PAPERCUT.cut(kind, sceneA, sceneB, {at, …})` before `C.start()`. The call extends the outgoing
scene's `post` to the end of the transition, marks the incoming one as a soft cut, builds the DOM and runs the
transition from an after-hook. You can also call `PAPERCUT.<kind>(t, fromEl, toEl, o)` from a hook yourself. Default
durations are in `PAPERCUT.CUTS`.

| Name | What and when | Options |
|---|---|---|
| `tearAway` | something breaks: the frame tears along a jagged vertical with white fibres, the halves fall in a V. **Needs a plate** of the outgoing frame | `plate` (required), `x, jag, seed`, 0.33 s |
| `tapePull` | the main paper transition: kraft tape slaps on from above and rips the sheet away | `y, w, label, font`, 0.33 s |
| `stampCut` | a verdict: a stamp hits a point, the sheet jolts, the next scene opens inside the imprint and grows to full frame | `x, y, ink, size`, 0.4 s |
| `keyhole` | stealth, "heist": an iris closes to a keyhole, holds black, opens at another point | `x, y, x2, y2, ink`, 0.47 s |
| `burnAway` | "deleted": a charred glowing edge burns through the sheet with ash and sparks | `x, y, seed`, 0.47 s |
| `pageTurn` | the next step: `curl` (the sheet rolls over a cylinder) or `fold` (a flat diagonal fold) | `style, angle, from` (`bottom`/`top`), `back`, 0.4 s |
| `popUpBook` | a chapter: the previous frame darkens, an open book slides in from below, the new scene rises from its spine as three cards. **Needs a plate** of the incoming frame | `plate` (required), `style` (`kraft`), 0.67 s |

A plate is a still from `timeline.json` `"plates": [{"name": "tear", "at": "s2-0.02"}]`. `render.mjs --plates`
renders it, and it is refreshed before any `--at` and before the final render. In code it is `C.plate('tear')`.
`tearAway` takes the last frame of the outgoing scene before `at`; `popUpBook` takes the first settled frame of the
incoming scene after `at + dur`. The other transitions work on live scenes without copies.

## Film and light

| Name | What and when | Options |
|---|---|---|
| `filmWeave(t, o)` | gate weave every other frame and exposure flicker → properties for `put()` on the set | `amp, flicker, seed` |
| `lampFlicker(t, o)` | a lamp: flicker and rare live dropouts → `{v, o, filter}` | `seed, depth` (0.4), `every` (1.4 s) |
| `lensDirt(parent, o)` | smudges on the lens over the frame, `build()` → `{run(t)}` | `opacity` (0.35), `at, x, y, r` (lamp only), `z` |
| `halftone(parent, o)` | print halftone over the frame; `tone(t)` → `filter` for the content | `opacity` (0.2), `at, tone, z` |
| `graphPaper(parent, o)` | graph paper over the whole frame or as a card with a torn edge | `x, y, w, h, rot, tint, tintAmount, dim` |
| `backdrop(parent, name, o)` | one of 24 paper dioramas (`PAPERCUT.BACKDROPS`, described in `assets/backdrops/backdrops.json`) fitted to the frame → `{el, floorY, mood, k}` | `floor` (0.8: where the floor line sits in the frame), `dim` |

"Screen" and "multiply" textures are converted to alpha once at build time: for a grey texture the result is the same.
Darkening and texture overlays carry `data-fade`, so `--lint` does not count them as reveals. Backdrops are made for 9:16
(1080×1920). In 16:9 a band of about 56 % of their height is visible; `floor` chooses which. Before `--verify`,
backdrops and textures wait for decoding (`C.gates`).

## Titles

| Name | What and when | Options |
|---|---|---|
| `tornTitle(parent, lines, o)` | torn paper word labels: `[['Ship', 'it'], ['today']]`; words in `hot` are on yellow. They slap on one by one and leave upward at `out` | `x, y, size, align, at, out, stagger, seed, font` |
| `tapeBanner(parent, text, o)` | a headline on a cream strip with tape at the ends | `x, y, w, size, at, upper, seed` |
| `wordTags(parent, words, o)` | captions as labels, up to 3 words a page: `[[mark, 'word'], …]`. Marks are the narrator's words (`CAPW`) | `x, y, w, size, max, z, seed` |
| `marker(parent, kind, o)` | a red marker drawn over time: `circle {x, y, w, h, loops}`, `underline {x, y, w, double}`, `arrow {x, y, tx, ty, bend}` | `at, dur, color, width, bleed, seed, z` |

Label colours come from the original (#C9573C and #F3E6D3) and give 3.4:1 contrast. That is enough for a large title,
and `--lint` gives a WARN. Labels are not suitable for small text.

## Checked (2026-11-29)

A demo with one scene per transition, camera move, layer and title, in 16:9 and 9:16, with stills taken in the middle
of each effect. `--verify` 12/12 in both formats. A separate order check: 23 effect moments, first in order, then
shuffled; frames matched, except one pixel off by 1 level in the marker scene (canvas antialiasing). `--lint`: no
reveals. The remaining notes concern the demo's captions, not the modules.
