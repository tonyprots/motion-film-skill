#!/bin/sh
# Papercraft worlds in a motion-film project (reference/PAPERCRAFT.md). Run from the project root.
#   sh scripts/papercraft.sh add <world>   film/paper/<world>/ from the skeleton (+ the kit, once); "papercraft": true in timeline.json
#   sh scripts/papercraft.sh kit           (re)copy the kit into film/papercraft/: lib/, harness.js, bridge.js
# The kit is vendor/papercraft (xikhar/papercraft, MIT) with the motion-film film mode in harness.js (UPSTREAM.md).
set -e
SKILL="$(cat scripts/providers/.skill 2>/dev/null || true)"
[ -d "$SKILL/vendor/papercraft" ] || SKILL="$(cd "$(dirname "$0")/.." && pwd)"
V="$SKILL/vendor/papercraft"
[ -d "$V" ] || { echo "no vendor/papercraft in $SKILL"; exit 1; }
[ -f timeline.json ] || { echo "run from the project root (no timeline.json here)"; exit 1; }

kit() {
  mkdir -p film/papercraft
  rm -rf film/papercraft/lib && cp -R "$V/assets/lib" film/papercraft/lib
  cp "$V/assets/templates/popup-3d/harness.js" film/papercraft/harness.js
  cp "$SKILL/templates/papercraft/bridge.js" film/papercraft/bridge.js
  cp "$V/assets/lights.json" film/papercraft/lights.json
  mkdir -p docs/licenses && cp "$SKILL/LICENSE-papercraft" docs/licenses/
  echo "kit → film/papercraft/ ($(cat "$V/VERSION"))"
}

case "$1" in
  kit) kit ;;
  add)
    W="$2"
    echo "$W" | grep -Eq '^[a-z0-9][a-z0-9-]*$' || { echo "usage: sh scripts/papercraft.sh add <world> (lowercase-with-hyphens)"; exit 1; }
    [ -e "film/paper/$W" ] && { echo "REFUSING: film/paper/$W exists"; exit 2; }
    [ -f film/papercraft/harness.js ] || kit
    mkdir -p "film/paper/$W"
    cp "$SKILL/templates/papercraft/world/index.html" "$SKILL/templates/papercraft/world/scene.js" "film/paper/$W/"
    python3 - <<'PY'
import json
p = 'timeline.json'; tl = json.load(open(p, encoding='utf-8'))
if tl.get('papercraft') is not True:   # render.mjs: GPU (a world is a WebGL page); not "webgl", which waits for film/gl.js
    tl['papercraft'] = True; json.dump(tl, open(p, 'w', encoding='utf-8'), ensure_ascii=False, indent=2); open(p, 'a').write('\n')
    print('timeline.json: "papercraft": true (renders on the GPU)')
PY
    echo "world → film/paper/$W/ (a skeleton: replace its pieces). In film.js: PAPERCRAFT.film({ world: '$W', from, to }) or PAPERCRAFT.stage(root, …)"
    ;;
  *) echo "usage: sh scripts/papercraft.sh add <world> | kit"; exit 1 ;;
esac
