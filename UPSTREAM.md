# Upstream and licences

motion-film is built on two main sources plus our own code, first assembled on 2026-10-04 after a first real film on
the kit's engine; smaller adapted parts are listed in §2b–3. The authors are credited in `README.md` → Credits; keep
that section in every copy.

## 1. Motion Reel Kit (weekly10x.com) — Lukas Margerie
Shared by its author as an archive through the weekly10x.com newsletter, without a separate licence statement, and
reviewed line by line on 2026-10-04 before use. The files below remain the author's work and are not part of this
repository's MIT grant; `NOTICE.md` lists them.

From the kit, as is or lightly edited:
- `engine/` — `core.js`, `type.js`, `lib/motion.js` (+ test), `index.html` (favicon, `.cap`, captions script added), starter `film.js` (captions line added)
- `scripts/` — `capture.mjs`, `beats.py`, `music.py`, `sfx.mjs`, `mix.py`, `review.py` as is; `sync.mjs` (+ captions),
  `vo.py` (main guard, provider-neutral doc), `preset.mjs` (multi-weight local fonts, voiceover/transcribe/vo_layout),
  `render.mjs` (fast PNG decode + parallel chunks, see below), `init.sh` (rewritten)
- `reference/` — `RULES.md`, `CRITIQUE.md` (+ voice-film failure modes, language, stop rule),
  `ENGINE.md` (+ layout, render speed), `AUDIO.md` (rewritten)
- `templates/docs/*`, `templates/timeline.json`, `presets/blank` (voiceover fields reworked)

Dropped: Fish Audio voiceover (replaced by providers), `install.sh` (global install), `prompts/`, `presets/lukas-yt`.

## 2. voice-film — MIT (artkruglov/voice-film, commit 7a4ce65) — `LICENSE-voice-film`
- `reference/STORY.md` (based on `references/story.md`; arcs, source and ending rules added), `scripts/extract_lines.py`, `scripts/script_lint.py` (STORY field checks extended).
- Provider code is a rewrite of its `tts.py` / `_or.py` / `_vc.py` / `music.py` ideas.

## 2b. huashu-art-motion — MIT (alchaincyf/huashu-art-motion, commit 64cb272) — `LICENSE-huashu-art-motion`
- `reference/EXPLAINERS.md`: the explainer grammars (`references/09-视频动画语法.md`, `动画语法/*.md`) and the per-genre base
  camera (`references/镜头语言.md`), translated and rewritten for our engine. Their code (canvas2D, `clips/*.js`) is not used.

## 2d. motion-kit — MIT (hughminhphan/motion-kit, commit 6173e5c) — `LICENSE-motion-kit`
2026-11-06. Numbers taken, code written here: the `kit.*` curve values and the 0/4/9/15/22/30-frame reaction offsets
(here in cascade steps, `C.react`), the duration formula `(9 + 1.15·√px)·weight` (here it scales a spring's response,
`C.byDist`), exits at ≈ 0.65 of the entrance, accelerating (`C.ease.leave`, `TYPE.rise`). Material 3 and IBM Carbon
curves come from their public specifications.

## 2e. papercraft — MIT (xikhar/papercraft, commit 30e9aaf, v0.7.0) — `LICENSE-papercraft`
2026-11-29: the pop-up papercraft world as a film mode and as single scenes. `vendor/papercraft/` is the repository's
`skills/papercraft/` folder as is; `SKILL.md` is renamed `PAPERCRAFT.md` so it does not surface as a separate skill.
Read and checked before install: no network except three.js from jsDelivr (here it comes from the toolchain's
`node_modules`, 0.186.1 instead of 0.187.0: checked with frames and `--verify`); the scripts call only ffmpeg and
headless Chrome. Changed in the kit: only `assets/templates/popup-3d/harness.js`, the lines marked `motion-film`: the
`?film` switch (the frame is exactly `?size`, pinned to the iframe's corner even while the scene is hidden, no live
loop) and `__papercraft.seek(t, hz)`, frame t as a function of t on a fixed step grid. Ours: `engine/lib/papercraft.js`,
`templates/papercraft/` (`bridge.js`, the world skeleton), `scripts/papercraft.sh`, `scripts/papercraft_audio.mjs`,
the `paper` stem in `mix.py`, the `"papercraft"` flag in `render.mjs`, `reference/PAPERCRAFT.md`.

## 2f. papercut-explainer — MIT (0xS4N4TG/papercut-explainer, commit 8d79194) — `LICENSE-papercut-explainer`
2026-11-29: procedural sound. Copied into `library/audio/`: `engine.js`, 62 of the 79 `sfx/*.js` files (unchanged)
and all 8 `beds/*.json` presets. Not taken: 17 air and transition sounds built on noise sweeps (whoosh, zoom, whip,
slide, curtain, cut, toss, page-flip, tape-peel, burn-away, fire-flare, crowd-roar, fizz, slosh, splash, poof,
scratch); such sounds are banned here, see the header of `sfx.mjs`. The two changes to `engine.js` are listed in its
header: `makeKit` gained `out` and `seed`, and `window.PapercutAudio` is exported at the end. Their puppeteer-core
`render.mjs` was not taken; our `scripts/sfx_kit.mjs` renders with Playwright. The `--min-gap` idea comes from
`sfxMinGapMs` in their `tools/cues.py`; the code is written here. Ours: `scripts/sfx_kit.mjs`, the `sfx_kit` and
`bed_kit` stems in `mix.py`, the section in `reference/AUDIO.md`.

2026-11-29: camera, paper transitions, film layers, titles, backdrops. The code was rewritten for our engine (DOM,
functions of t, seconds instead of 30 fps frames, geometry from `C.W`/`C.H`), not copied. From `kit/paper/camera.tsx`:
`engine/lib/camera-moves.js`, twelve `CAM.*` moves. From `transitions.tsx`, `look.tsx`, `hook.tsx`, `overlays.tsx` and
`proof.tsx`: `engine/lib/papercut.js` (`window.PAPERCUT`) with seven transitions, film layers and titles. Constants,
curves, palettes and the curl geometry come from there. Copied unchanged: 24 backdrops
`library/papercut/public/bg/*.jpg` with `_sheet.jpg` and `backdrops.json` → `library/assets/backdrops/`, and four
textures → `library/assets/textures/`; hashes are in each folder's `manifest.json`. `tools/textures.py` is copied as
`scripts/textures.py` with other paths; a re-run reproduces the files byte for byte. Ours: `reference/PAPERCUT.md`,
`library/catalog.json` entries (`cam:*`, `papercut:*`, `backdrop:papercut:*`, `texture:papercut:*`), copying of
backdrops and textures in `scripts/init.sh`.

## 2c. Scene and SVG library — 2026-10-26

`engine/lib/blocks.js` adapts selected formulas/layouts from RenderComp/free-remotion-templates (KPI odometer, MIT,
Copyright 2026 Trimora Inc.), riaz37/remotion-ui (kanban-move, MIT, Copyright 2026 RemotionUI), degueba/onda
(CountUp/BarChart, MIT, Copyright 2026 Rodrigo Botelho), and heygen-com/hyperframes (chart/wipe, Apache-2.0,
Copyright 2026 HeyGen, Inc.). Full grants: `LICENSE-rendercomp`, `LICENSE-remotion-ui`, `LICENSE-onda`, `LICENSE-hyperframes`.
Exact source blob pins: `library/ports-manifest.json`.

Changes replace React/live timelines with absolute-time `C.seek`, normalize counter precision, recompute occupied board
slots, reflow portrait layout, handle zero-valued charts and invalidate stale SVG/mask rasterization. Fixed-slot boards
and text wipes were rejected. Local icons: 40 each from Lucide (ISC plus MIT Feather notices), Tabler (MIT) and Phosphor
duotone (MIT); keep full LICENSE files beside packs. Source pins and SHA-256: `library/assets/icons/manifest.json`.
`graphics.js` and the offline catalog are our code. External indexes contain metadata/links only, with no automatic
bundling of external code or assets. Full credits are also listed in `NOTICE.md`.
Extras: 563 SVGs from googlefonts/noto-emoji `2D/svg/` (commit `e20cbc2b`, Apache-2.0, Copyright 2013 Google, Inc.),
LICENSE beside them in `library/assets/extras/noto/`. Modified: Illustrator metadata, comments and unused ids removed, remaining ids shortened,
coordinates rounded to 0.01 units (shapes and colours unchanged). Pins and SHA-256: `manifest.json` there. The
repainting into film skins (`ILLUSTRATIONS.extra`) is our code.

## 2g. Sky, water, exposure, drawing, effects — 2026-12-25
MIT unless noted, read before running. How to use: `reference/EFFECTS.md`.
- `vendor/phenomena/` — pradeepxkapoor/phenomena, commit 94cdd704, Copyright 2026 pradeepxkapoor (`LICENSE-phenomena`). Files are
  unchanged; `docs/`, `tools/` and `package-lock.json` are left out. Run by `scripts/effect_clip.mjs` (ours).
- `engine/lib/skies.js`, `library/skies/` — takram-design-engineering/three-geospatial: three-clouds, three-atmosphere,
  three-geospatial and their textures, Copyright 2024 Shota Matsuda (`LICENSE-takram`), with tiny-invariant inside
  (`LICENSE-tiny-invariant`). The wrapper `skies.src.js` is ours; accumulation between frames is off. `postprocessing` (Zlib): `LICENSE-postprocessing`.
  Third-party parts inside the file keep their own notices there: atmosphere by Eric Bruneton and INRIA (BSD-3-Clause), MJP (MIT),
  astronomy-engine by Don Cross (MIT). Do not strip these comments when rebuilding.
- `engine/lib/painted.js` — brush and line from One Sweep by anstapnever (`LICENSE-one-sweep`), part of its engine from Leviathan
  (`LICENSE-leviathan`); object ids come from our second drawing, so any scene works.
- `engine/lib/clear-water.js` — Aureliengmz/clearwater, Copyright 2026 Lumaris (`LICENSE-clearwater`): page, input and history removed.
- `engine/lib/exposure.js` — ours.
- `vendor/glsl-studies/` — gokayfem/glsl-studies, commit fbd8580, Copyright 2026 Gökay Aydoğan (`LICENSE-glsl-studies`), 30 scenes of 1000:
  the ones tested on an M1. Files are unchanged. Borrowed functions and their licences: `THIRD_PARTY_NOTICES.md` beside them. Terrain 01, 07,
  16, 23, 24, 29 and 32 reset the video card of an M1 and are left out.
- `vendor/cloud-lab/` — lovisdotio/cloud-lab, commit ca81df1, Copyright 2026 Lovis Odin (`LICENSE-cloud-lab`), the `engine` folder unchanged.
- `vendor/web-ocean/` — noniv/web-ocean, commit a07c7fd, Copyright 2026 Maksymilian Dendura (`LICENSE-web-ocean`). Changed: the sky, the
  reflections and the light of the sun come from `library/clips/ocean-sky.js`; capture, camera moves and parameters are added.
- `library/clips/` — ours: the pages through which `effect_clip.mjs` captures these three sources.

## 3. Our own (workspace)
`engine/lib/morph.js` is a separate adaptation of `alexgreensh/anidoodle` `canvas-core/morph.ts`, Copyright 2026
Alex Greenshpun, Apache-2.0 (`LICENSE-anidoodle`, `NOTICE-anidoodle`); pin in `library/ports-manifest.json`.
Changes: JavaScript, seconds-based time/velocity, validated inputs, copied endpoints and SVG adapter.
`engine/lib/actor-hands.js` contains baked SVG open/point/relaxed hands derived from `character/human/hands.ts`, same author
and Apache-2.0 grant. Changes: 2D projection, 0.22px simplification, frozen geometry without a 3D runtime. Source pins for
hands/math3/shape2d and the data hash are in `library/ports-manifest.json`. Other engine/audio/image modules, full head and
FK rig are not bundled.

- `engine/lib/actor.js`, `causal.js`, `illustrations.js`: original SVG head/body artwork, presenter rig, object states,
  spatial wave and causal transfer. Hands load separately from `actor-hands.js` under the Apache-2.0 attribution above;
  the assembled character is no longer wholly original artwork.
- `engine/lib/surfaces.js`, `scene-light.js`, `floor-reflection.js`, `sculpt.js`, `figure.js`, `wardrobe.js`: our own code, MIT,
  shared with the cinematic-deck skill as byte-for-byte copies; the originals live there. List and sha256 in
  `engine/shared.json`, check and update with `scripts/shared.mjs`. Do not edit them here. The adapter `engine/lib/room.js` is ours alone.
- `scripts/providers/` — registry and providers: `elevenlabs`, `openrouter`, `openai`.
- `scripts/voice.py`, `layout_vo.py` (generalised from the first film), `captions.py`, `music_source.py`, `png.mjs`, `tile.py`.
- `engine/lib/captions.js` (generalised from the first film), `templates/SCRIPT.md`, `templates/brief.md`, `templates/sfx_layout.py`.
- `defaults.json`, `README.md`.
- Render speed-up in `render.mjs` + `png.mjs`: measured on a 2:36 film, 9 min 46 s instead of ~42 min per format.

## Updating from upstream
Kit: diff a new archive against the checksums from the review, re-read changed scripts in full, re-apply the edits listed
above by hand. voice-film: diff against commit 7a4ce65 for the three files in §2.
papercraft: the steps are in `reference/PAPERCRAFT.md`, "Updating the kit".
