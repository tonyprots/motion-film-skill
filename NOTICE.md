# Notice: third-party work in this repository

motion-film incorporates the projects listed below. Their authors keep their rights; our MIT licence (`LICENSE`) covers only what we
wrote. Details of every change: `UPSTREAM.md`.

## Motion Reel Kit — Lukas Margerie
*Motion Reel Kit: beat-synced launch videos, made in code with Claude Code* — [weekly10x.com](https://weekly10x.com).
Shared by its author without a separate licence statement. The files below come from the kit, as is or edited; they
remain the author's work and are not part of our MIT grant:

- `engine/core.js`, `engine/type.js`, `engine/lib/motion.js`, `engine/lib/motion.test.js`, `engine/index.html`,
  `engine/film.js` (starter)
- `scripts/capture.mjs`, `scripts/beats.py`, `scripts/music.py`, `scripts/sfx.mjs`, `scripts/mix.py`, `scripts/review.py`,
  `scripts/sync.mjs`, `scripts/vo.py`, `scripts/preset.mjs`, `scripts/render.mjs` (parallel render and PNG path are ours)
- `reference/RULES.md`, `reference/CRITIQUE.md`, `reference/ENGINE.md` (sections marked as motion-film additions are ours)
- `templates/docs/*`, `templates/timeline.json`, `presets/blank/preset.jsonc`

If you are the author and would like anything here changed or credited differently, open an issue and we will do it.

## voice-film — ArtKruglov (MIT)
[github.com/artkruglov/voice-film](https://github.com/artkruglov/voice-film), MIT, see `LICENSE-voice-film`:
`reference/STORY.md`, `scripts/extract_lines.py`, `scripts/script_lint.py`.

## huashu-art-motion — alchaincyf (MIT)
[github.com/alchaincyf/huashu-art-motion](https://github.com/alchaincyf/huashu-art-motion), MIT, see
`LICENSE-huashu-art-motion`: `reference/EXPLAINERS.md` is a translated and rewritten derivative of its explainer grammars.

## motion-kit — Hugh Phan (MIT)
Curve values (`kit.*`), reaction offsets and the distance-to-duration formula in `engine/core.js` and `engine/type.js`
come from [hughminhphan/motion-kit](https://github.com/hughminhphan/motion-kit), Copyright (c) 2026 Hugh Phan, MIT
(`LICENSE-motion-kit`).

## papercraft — Shikhar (MIT)
`vendor/papercraft/` is [xikhar/papercraft](https://github.com/xikhar/papercraft) (commit 30e9aaf), Copyright (c) 2026
Shikhar, MIT (`LICENSE-papercraft`); changes are marked `motion-film` in `assets/templates/popup-3d/harness.js`.

## papercut-explainer — sanat (MIT)
From [0xS4N4TG/papercut-explainer](https://github.com/0xS4N4TG/papercut-explainer) (commit 8d79194), Copyright (c) 2026
sanat, MIT (`LICENSE-papercut-explainer`): `library/audio/` (sound engine, SFX and beds), `library/assets/backdrops/`,
`library/assets/textures/`, `scripts/textures.py`, and the ported code in `engine/lib/camera-moves.js` and
`engine/lib/papercut.js`. Details in `UPSTREAM.md` §2f.

## Hershey fonts — A. V. Hershey, U.S. National Bureau of Standards (public domain)
`engine/lib/hand-glyphs.js` holds glyph strokes of the Hershey vector fonts (1967), read out of the tables built into R
by `scripts/hand_glyphs.R` and `scripts/hand_glyphs.py`; no R or plotutils code is included. See `NOTICE-hershey`.

## Sky, water, drawing and effects (MIT unless noted)
phenomena by pradeepxkapoor (`vendor/phenomena/`), three-geospatial by Shota Matsuda (`engine/lib/skies.js`, `library/skies/`; includes atmosphere code by Eric Bruneton and INRIA, BSD-3-Clause, notices in the file),
One Sweep by anstapnever with parts of Leviathan (`engine/lib/painted.js`), clearwater by Lumaris (`engine/lib/clear-water.js`),
glsl-studies by Gökay Aydoğan (`vendor/glsl-studies/`, borrowed functions in its `THIRD_PARTY_NOTICES.md`), cloud-lab by Lovis Odin (`vendor/cloud-lab/`), web-ocean by Maksymilian Dendura (`vendor/web-ocean/`, changed);
licences in `LICENSE-*`, details in `UPSTREAM.md`, section 2g.

## Fonts and libraries
The only bundled font is Geist (SIL Open Font License 1.1) in `examples/readme-demo/preset/fonts/`, with its licence
next to it. The demo media in `docs/media/` were made with this skill and are covered by our MIT licence. Playwright (Apache-2.0) and the Python packages in `requirements.lock` are installed from their
registries under their own licences.

## Native scene adaptations and local SVGs

`engine/lib/blocks.js` adapts selected formulas and layouts from:

- [RenderComp/free-remotion-templates](https://github.com/RenderComp/free-remotion-templates): KPI odometer,
  Copyright 2026 Trimora Inc., MIT (`LICENSE-rendercomp`).
- [riaz37/remotion-ui](https://github.com/riaz37/remotion-ui): kanban move,
  Copyright 2026 RemotionUI, MIT (`LICENSE-remotion-ui`).
- [degueba/onda](https://github.com/degueba/onda): chart/count layout,
  Copyright 2026 Rodrigo Botelho, MIT (`LICENSE-onda`).
- [heygen-com/hyperframes](https://github.com/heygen-com/hyperframes): chart and before/after wipe,
  Copyright 2026 HeyGen, Inc., Apache-2.0 (`LICENSE-hyperframes`).

Adaptations replace React and live timelines with pure absolute-time drawing, local data, precision normalization,
format-aware reflow, occupied-slot calculation and raster invalidation. Exact source blob pins: `library/ports-manifest.json`.

`library/assets/icons/` contains 40 SVGs from each project: [Lucide](https://github.com/lucide-icons/lucide)
(ISC, plus MIT Feather notices), [Tabler](https://github.com/tabler/tabler-icons) (MIT),
[Phosphor](https://github.com/phosphor-icons/core) (MIT). Keep each pack's full LICENSE with copied assets.
Their source pins and SHA-256 hashes are in `library/assets/icons/manifest.json`.

`library/assets/extras/noto/` contains 563 SVGs from [Noto Emoji](https://github.com/googlefonts/noto-emoji)
(`2D/svg/`, Apache License 2.0, Copyright 2013 Google, Inc.), with that LICENSE beside them. The files were modified:
Illustrator metadata, comments and unused ids removed, remaining ids shortened, coordinates rounded to 0.01 units; shapes and colours are
unchanged. Source pins and SHA-256 hashes are in `library/assets/extras/noto/manifest.json`.

External registry and source indexes contain metadata and links only; their entries are not installed or relicensed.

## anidoodle morphology

`engine/lib/morph.js` adapts `canvas-core/morph.ts` from [alexgreensh/anidoodle](https://github.com/alexgreensh/anidoodle),
Copyright 2026 Alex Greenshpun, Apache-2.0. Full grant and upstream notice: `LICENSE-anidoodle`, `NOTICE-anidoodle`.
Changes: plain JavaScript, seconds-based time/velocity, input validation, copied endpoints and SVG rendering.
`engine/lib/actor-hands.js` additionally contains SVG hand silhouettes derived from `character/human/hands.ts` and
math3/shape2d: open, point and relaxed poses projected to 2D and simplified at 0.22px. Frozen data only, no 3D runtime.
The assembled presenter includes these Apache-2.0 hands; its head, body and expression rig remain original.
The rest of the engine, audio pack, full character head/FK rig and reference images are not included.
