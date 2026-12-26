#!/bin/sh
# Scaffold a motion-film project:  sh <skill>/scripts/init.sh <project-dir> [--preset <name|dir>]
# Copies the engine (film/), the pipeline scripts (scripts/) and the templates into a NEW folder, applies the preset,
# and links the shared toolchain: .venv → $MOTION_FILM_HOME/venv (Python deps) and node_modules → $MOTION_FILM_HOME/node_modules
# (Playwright). $MOTION_FILM_HOME defaults to ~/.cache/motion-film; it is created on first use (needs the network once).
# Refuses an existing non-empty folder: parallel sessions often pick the same slug.
set -e
SKILL="$(cd "$(dirname "$0")/.." && pwd)"
HOMEDIR="${MOTION_FILM_HOME:-$HOME/.cache/motion-film}"
DEST="$1"
[ -z "$DEST" ] && { echo "usage: sh $0 <project-dir> [--preset <name|dir>]"; exit 1; }
PRESET=""
if [ "$2" = "--preset" ]; then
  for P in "$3" "presets/$3" "$SKILL/presets/$3" "$SKILL/presets/$(basename "$3")"; do
    [ -f "$P/preset.jsonc" ] && { PRESET="$(cd "$P" && pwd)"; break; }
  done
  [ -n "$PRESET" ] || { echo "no preset '$3' (looked in ./presets and $SKILL/presets)"; exit 1; }
fi
if [ -d "$DEST" ] && [ -n "$(ls -A "$DEST" 2>/dev/null)" ]; then
  echo "REFUSING: $DEST exists and is not empty (another session may own it). Choose a new folder."; exit 2
fi
mkdir -p "$DEST"/film/lib "$DEST"/scripts/providers "$DEST"/docs "$DEST"/audio/vo "$DEST"/assets/fonts "$DEST"/assets/shots "$DEST"/renders "$DEST"/review
cp "$SKILL"/engine/index.html "$SKILL"/engine/player.html "$SKILL"/engine/core.js "$SKILL"/engine/type.js "$SKILL"/engine/film.js "$DEST"/film/
cp "$SKILL"/engine/lib/*.js "$DEST"/film/lib/
for f in pilot.mjs render.mjs render_safety.mjs png.mjs sync.mjs sfx.mjs sfx_world.mjs capture.mjs preset.mjs beats.py music.py music_source.py vo.py layout_vo.py captions.py \
         mix.py review.py tile.py voice.py extract_lines.py script_lint.py plan_check.py story_check.mjs scenes.mjs visualpack.py blindpack.py notes.py player.mjs static_files.mjs share.py sfx_fetch.py vision.py broll.py effect_clip.mjs lottie.py overlay_prep.py \
         stillness.py puppet_pack.py fonts.sh theme_pick.py post_pack.py assets.py compare.py track.py papercraft.sh papercraft_audio.mjs sfx_kit.mjs ripple.mjs; do cp "$SKILL/scripts/$f" "$DEST/scripts/"; done
cp "$SKILL"/scripts/providers/*.py "$DEST"/scripts/providers/
cp "$SKILL"/templates/brief.md "$SKILL"/templates/timeline.json "$SKILL"/templates/SCRIPT.md "$DEST"/
cp "$SKILL"/templates/sfx_layout.py "$DEST"/scripts/
cp "$SKILL"/templates/docs/*.md "$DEST"/docs/
cp -R "$SKILL/library/assets/icons" "$DEST/assets/icons"
cp -R "$SKILL/library/figures" "$DEST/assets/figures"   # ISO.figure sprites (scripts/figures_build.py)
# extras: secondary objects (Noto Emoji, Apache-2.0): sync.mjs bundles only the ids the film names
[ -d "$SKILL/library/assets/extras" ] && cp -R "$SKILL/library/assets/extras" "$DEST/assets/extras"
# paper-diorama backdrops and film-look textures (papercut-explainer, MIT): PAPERCUT.backdrop / lensDirt / halftone / graphPaper
[ -d "$SKILL/library/assets/backdrops" ] && cp -R "$SKILL/library/assets/backdrops" "$DEST/assets/backdrops"
[ -d "$SKILL/library/assets/textures" ] && cp -R "$SKILL/library/assets/textures" "$DEST/assets/textures"
# private puppet packs (never published, publish/guard_private.py): every local project can mount them
[ -d "$SKILL/private/puppets" ] && mkdir -p "$DEST/assets/puppets" && cp -R "$SKILL/private/puppets/." "$DEST/assets/puppets/"
cp "$SKILL/library/catalog.json" "$SKILL/library/registry-index.json" "$SKILL/library/source-index.json" "$DEST/docs/"
cp "$SKILL/library/ports-manifest.json" "$DEST/docs/"
mkdir -p "$DEST/docs/licenses"
for f in LICENSE-rendercomp LICENSE-remotion-ui LICENSE-onda LICENSE-hyperframes LICENSE-anidoodle NOTICE-anidoodle LICENSE-papercut-explainer LICENSE-clearwater LICENSE-one-sweep LICENSE-leviathan LICENSE-phenomena LICENSE-glsl-studies LICENSE-cloud-lab LICENSE-web-ocean LICENSE-takram LICENSE-postprocessing LICENSE-tiny-invariant; do cp "$SKILL/$f" "$DEST/docs/licenses/"; done
printf '{ "type": "commonjs", "private": true }\n' > "$DEST"/package.json   # a parent "type": "module" breaks motion.test.js
date -u +"created %Y-%m-%dT%H:%M:%SZ by motion-film init" > "$DEST"/.owner
printf 'node_modules\n.venv\nrenders/\nreview/\naudio/vo/_*\n' > "$DEST"/.gitignore
# providers read <skill>/defaults*.json through this pointer, so the project copy finds the same defaults
printf '%s\n' "$SKILL" > "$DEST"/scripts/providers/.skill

[ -n "$PRESET" ] && node "$SKILL"/scripts/preset.mjs "$PRESET" "$DEST"

# ---- shared toolchain (once per machine)
mkdir -p "$HOMEDIR"
# Pinned: requirements.lock (sha256 of every file) and toolchain/package-lock.json. A failed locked install stops here;
# it never falls back to unpinned versions. Python 3.11–3.13 preferred (librosa → numba lags new Pythons).
if [ ! -x "$HOMEDIR/venv/bin/python" ]; then
  PY=$(for p in python3.12 python3.11 python3.13 python3; do command -v $p >/dev/null && { echo $p; break; }; done)
  echo "creating $HOMEDIR/venv with $PY (numpy scipy soundfile librosa pillow, locked) …"
  $PY -m venv "$HOMEDIR/venv" && "$HOMEDIR/venv/bin/pip" install -q --require-hashes -r "$SKILL/requirements.lock" \
    || { rm -rf "$HOMEDIR/venv"; echo "ERROR: locked Python install failed (see above). Python 3.11–3.13 has wheels for every pin."; exit 1; }
fi
if [ ! -d "$HOMEDIR/node_modules/playwright" ] || [ ! -d "$HOMEDIR/node_modules/three" ] || [ ! -d "$HOMEDIR/node_modules/lottie-web" ]; then
  echo "installing Playwright, three.js, postprocessing, GSAP, lottie-web (locked) + Chromium headless shell into $HOMEDIR …"
  cp "$SKILL/toolchain/package.json" "$SKILL/toolchain/package-lock.json" "$HOMEDIR/"
  (cd "$HOMEDIR" && npm ci -s && npx playwright install chromium-headless-shell) || { echo "ERROR: Playwright install failed"; exit 1; }
fi
ln -s "$HOMEDIR/venv" "$DEST/.venv"
ln -s "$HOMEDIR/node_modules" "$DEST/node_modules"

cd "$DEST"
echo "scaffolded $DEST"
command -v ffmpeg >/dev/null || echo "WARN: ffmpeg not on PATH (brew install ffmpeg)"
.venv/bin/python -c "import numpy, scipy, soundfile, librosa, PIL" 2>/dev/null || echo "WARN: python deps missing in $HOMEDIR/venv"
node film/lib/motion.test.js >/dev/null && echo "motion.js tests pass"
node scripts/sync.mjs >/dev/null && echo "film/data.js written (nominal grid)"
# weekly "is a newer release out?" line; the script ships only in the public copy (publish/en/scripts/update_check.py)
[ "${MOTION_FILM_OFFLINE:-0}" != "1" ] && [ -f "$SKILL/scripts/update_check.py" ] && { python3 "$SKILL/scripts/update_check.py" || true; }
echo "next: SKILL.md step 2 — STORY and SCRIPT.md"
