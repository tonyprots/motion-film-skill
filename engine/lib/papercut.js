// Paper transitions, film-look layers and torn-paper titles for motion-film. Classic script after core.js (and after
// lib/camera-moves.js); window.PAPERCUT. Pure functions of t: no timers, no rAF, no Math.random (seeded only), no
// mix-blend-mode (RULES: it leaks the previous frame in headless Chromium) — screen and multiply textures are turned into
// alpha once at build, which for a grey texture is the same picture. Ported from papercut-explainer kit/paper
// (transitions.tsx, look.tsx, hook.tsx, overlays.tsx, proof.tsx; MIT, LICENSE-papercut-explainer, UPSTREAM.md).
// Upstream timings were frames at 30 fps; here they are seconds. Upstream drew on 1080 x 1920; geometry follows C.W, C.H.
// No sound anywhere here: a transition adds none (put its material sound in timeline.json yourself, never a whoosh).
//
// TRANSITIONS — fn(t, fromEl, toEl, o): fromEl / toEl are the outgoing and incoming scene ROOTS (both live during the cut).
//   o.at = mark or beat where the cut starts, o.dur = seconds (PAPERCUT.CUTS), o.key = a stable id when one kind is used twice.
//   The helper DOM (tape, stamp, card, embers) is made on the first call and kept per key; the first call may come from
//   any frame. Easiest: PAPERCUT.cut(kind, fromScene, toScene, o) before C.start(): it stretches the outgoing scene's `post`
//   to the end of the cut, marks the incoming one as not a hard cut, builds the DOM and runs the cut from an after-hook.
//   Move the camera on a container inside the scene, not on the root: the cut owns the root's transform and clip.
//   tearAway   something breaks: the outgoing frame rips along a jagged vertical line (x, jag, seed), white fibrous edges,
//              the halves fall in a V. Two halves need two copies of the frame: o.plate = a C.plate(name) of the outgoing
//              shot's last frame (timeline "plates", render.mjs --plates).
//   tapePull   the default paper cut: a kraft strip (o.label prints a word) slaps across the top (y) and yanks the sheet off.
//   stampCut   a verdict: a rubber stamp slams into (x, y), the sheet shakes, the inked impression shows the incoming scene
//              and grows to the frame (ink colour).
//   keyhole    sneaking in, a heist: a black card closes to a keyhole at (x, y), holds black, reopens at (x2, y2).
//   burnAway   deleting, "gone": a glowing scorched front eats out from (x, y) with char, ash and embers (seed).
//   pageTurn   next step: style 'curl' (default, the page rolls over a cylinder) | 'fold' (a flat diagonal fold); angle,
//              from 'bottom' | 'top', back (paper colour). One sheet, no copies.
//   popUpBook  a chapter: the previous shot dims, an open book slides up and the incoming set rises from its gutter as three
//              pop-up cards. o.plate = C.plate(name) of the incoming shot at at + dur (its first steady frame).
//   Storyboard rules (upstream): at most one pageTurn or tearAway per film; mostly hard cuts.
//
// LOOK
//   filmWeave(t, o)            props for put() on the set: gate weave on twos (amp) and exposure flicker (flicker), seeded.
//   lampFlicker(t, o)          { v, o, filter } for a light's glow: shimmer plus occasional organic dips (seed, depth, every s).
//   lensDirt(parent, o)        build(): smudges over the frame (opacity 0.35, at, x, y, r = confine to a lamp). → { el, run(t) }
//   halftone(parent, o)        build(): print scan over the frame (opacity 0.2, at); H.tone(t) → filter for the content (tone).
//   graphPaper(parent, o)      build(): graph paper — full frame, or a card { x, y, w, h, rot } with a rough edge; tint, dim.
//   backdrop(parent, name, o)  build(): one of the 24 paper-diorama sets (library/assets/backdrops, init.sh copies them),
//                              cover-fitted; o.floor = frame y (0..1) for its floor line. → { el, floorY (frame px), k }
//
// TITLES
//   tornTitle(parent, lines, o)  torn paper word tags: lines = [['Ship', 'it'], ['today']], hot = words on the yellow tag.
//                                o: x, y, size, align 'left' | 'center', at (slap in, word by word), out (lift away), seed. → { el, run(t) }
//   tapeBanner(parent, text, o)  a taped cream headline strip: y, w, size, at, seed. → { el, run(t) }
//   wordTags(parent, words, o)   word-pop caption tags, ≤ 3 per page: words = [[mark, 'word'], …] — the voice's own words
//                                (window.CAPW marks), RULES «Субтитры». o: x, y, w, size, max, seed. → { el, run(t) }
//   marker(parent, kind, o)      red felt-tip drawn on by t: 'circle' { x, y, w, h, loops } | 'underline' { x, y, w, double } |
//                                'arrow' { x, y, tx, ty, bend }; at, dur, color, width, seed, bleed. → { el, end, run(t) }
(() => {
  const { bt, clamp, lerp, ease, bez, mulberry32, el, reg, put, W, H, stage } = C;
  const F = 30, NS = 'http://www.w3.org/2000/svg';
  const K = Math.min(W, H) / 1080;                       // upstream px → this frame (the short side was 1080)
  const smooth = (x) => { const k = clamp(x); return k * k * (3 - 2 * k); };
  const easeIn = (p) => (x) => Math.pow(clamp(x), p), easeOutQ = (x) => 1 - (1 - clamp(x)) * (1 - clamp(x));
  const backOut = (s) => (x) => 1 + (s + 1) * Math.pow(x - 1, 3) + s * Math.pow(x - 1, 2);
  const backIn = (s) => (x) => (s + 1) * x * x * x - s * x * x;
  const hash = (s) => { if (typeof s === 'number') return s | 0; let h = 2166136261; for (const ch of String(s)) h = Math.imul(h ^ ch.codePointAt(0), 16777619); return h | 0; };
  const rng = (seed) => mulberry32(hash(seed));
  const r01 = (seed, slot) => { const r = mulberry32(hash(seed) * 31 + (slot | 0) * 7919 + 5); r(); return r(); };
  const url = (p) => (/^(assets|renders)\//.test(p) ? '../' + p : p);
  const TEX = (n) => `../assets/textures/${n}`;
  const f1 = (v) => v.toFixed(1);
  const polyStr = (pts) => (pts.length < 3 ? 'polygon(0px 0px, 0px 0px, 0px 0px)' : `polygon(${pts.map(([x, y]) => `${f1(x)}px ${f1(y)}px`).join(', ')})`);
  const PAGE = [[0, 0], [W, 0], [W, H], [0, H]];
  // Sutherland-Hodgman against the half-plane p·n >= d (keep 1) or p·n <= d (keep -1)
  const clipHalf = (poly, n, d, keep) => {
    const val = (p) => keep * (p[0] * n[0] + p[1] * n[1] - d), out = [];
    poly.forEach((a, i) => {
      const b = poly[(i + 1) % poly.length], va = val(a), vb = val(b);
      if (va >= 0) out.push(a);
      if (va >= 0 !== vb >= 0) { const k = va / (va - vb); out.push([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k]); }
    });
    return out;
  };
  // a full-frame CSS linear-gradient along the unit vector u; stops are distances along u from the frame origin
  const along = (u, stops) => {
    const A = Math.atan2(u[0], -u[1]), L = Math.abs(W * Math.sin(A)) + Math.abs(H * Math.cos(A)), c = (W / 2) * u[0] + (H / 2) * u[1];
    return `linear-gradient(${f1((A * 180) / Math.PI)}deg, ${stops.map(([s, col]) => `${col} ${f1(s - c + L / 2)}px`).join(', ')})`;
  };

  // ------------------------------------------------------------------ shared SVG filters (static, seeded: same pixels every frame)
  const defs = document.createElementNS(NS, 'svg');
  defs.setAttribute('width', '0'); defs.setAttribute('height', '0'); defs.style.cssText = 'position:absolute;width:0;height:0';
  defs.innerHTML = `<defs>
    <filter id="pc-rough" x="-4%" y="-4%" width="108%" height="108%"><feTurbulence type="fractalNoise" baseFrequency="0.035" numOctaves="2" seed="7" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="3" xChannelSelector="R" yChannelSelector="G"/></filter>
    <filter id="pc-torn" x="-6%" y="-10%" width="112%" height="120%"><feTurbulence type="fractalNoise" baseFrequency="0.11" numOctaves="3" seed="11" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="7" xChannelSelector="R" yChannelSelector="G"/></filter>
    <filter id="pc-ink" x="-6%" y="-6%" width="112%" height="112%"><feTurbulence type="fractalNoise" baseFrequency="0.05" numOctaves="3" seed="21" result="n1"/><feDisplacementMap in="SourceGraphic" in2="n1" scale="10" xChannelSelector="R" yChannelSelector="G" result="rough"/><feTurbulence type="fractalNoise" baseFrequency="0.011 0.018" numOctaves="2" seed="5" result="n2"/><feColorMatrix in="n2" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 2.4 -0.45" result="density"/><feTurbulence type="fractalNoise" baseFrequency="0.55" numOctaves="1" seed="9" result="n3"/><feColorMatrix in="n3" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 14 -4.9" result="specks"/><feComposite in="rough" in2="density" operator="in" result="d1"/><feComposite in="d1" in2="specks" operator="in"/></filter>
    <filter id="pc-b3" x="-5%" y="-5%" width="110%" height="110%"><feGaussianBlur stdDeviation="3"/></filter>
    <filter id="pc-b6" x="-5%" y="-5%" width="110%" height="110%"><feGaussianBlur stdDeviation="6"/></filter>
    <filter id="pc-b14" x="-5%" y="-5%" width="110%" height="110%"><feGaussianBlur stdDeviation="14"/></filter>
    <filter id="pc-b28" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="28"/></filter>
  </defs>`;
  document.body.appendChild(defs);

  // ------------------------------------------------------------------ helper DOM
  // an overlay on the stage, above both scenes and under captions (z 60); hidden on frames where its cut is not running
  const ov = (z, css = '', parent = stage) => reg(el('div', { class: 'abs', 'data-papercut': '', style: `width:${W}px;height:${H}px;z-index:${z};pointer-events:none;${css}` }, parent), { hide: true });
  const kid = (parent, css = '', html = '') => el('div', { style: `position:absolute;${css}` }, parent, html);
  const svgEl = (parent, w = W, h = H, css = '') => { const s = document.createElementNS(NS, 'svg'); s.setAttribute('width', w); s.setAttribute('height', h); s.setAttribute('viewBox', `0 0 ${w} ${h}`); s.style.cssText = `position:absolute;left:0;top:0;overflow:visible;${css}`; parent.appendChild(s); return s; };
  const svgK = (parent, tag, attrs = {}) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); parent.appendChild(e); return e; };
  const setA = (e, k, v) => { if (e['_' + k] !== v) { e.setAttribute(k, v); e['_' + k] = v; } };   // attribute from t (idempotent)
  // a plate image the cut shows instead of a live scene; frame 0 waits for it, a late-made one holds its frame until decoded
  const plateImg = (parent, src, css = '') => {
    if (!src) throw new Error('PAPERCUT: this cut needs o.plate = C.plate(name): a still of the shot (timeline "plates", render.mjs --plates)');
    const i = el('img', { src: url(src), style: `position:absolute;left:0;top:0;width:${W}px;height:${H}px;display:block;${css}` }, parent);
    const p = i.decode().catch(() => console.error(`PAPERCUT: plate ${src} is missing — add it to timeline.json "plates" and render with --plates`));
    (window.READY ? C.pending : C.gates).push(p);
    return i;
  };
  // a texture or set image: frame 0 waits for its decode (an image first shown mid-film would otherwise paint late)
  const gateImg = (i, what) => { const p = i.decode().catch(() => console.error(`PAPERCUT: ${what} is missing (init.sh copies library/assets)`)); (window.READY ? C.pending : C.gates).push(p); return i; };
  const waitImg = (i) => { if (i && !i.complete) C.pending.push(i.decode().catch(() => 0)); };

  // ------------------------------------------------------------------ transitions
  const CUTS = { tearAway: { dur: 10 / F }, tapePull: { dur: 10 / F }, stampCut: { dur: 12 / F }, keyhole: { dur: 14 / F },
    burnAway: { dur: 14 / F }, pageTurn: { dur: 12 / F }, popUpBook: { dur: 20 / F } };
  // darkens the incoming scene under a leaving sheet: light falloff, not an entrance (data-fade: --lint skips it)
  const SHADE = (z = 1) => { const e = ov(z, 'background:#0F0800'); e.setAttribute('data-fade', ''); return e; };
  const BUILD = {};

  // ---- tearAway
  BUILD.tearAway = (o) => {
    const x = o.x ?? W / 2, jag = (o.jag ?? 34) * K, r = rng(o.seed ?? 'tear'), step = 16, n = Math.ceil((H + 120) / step);
    const p = r() * 6.3, q = r() * 6.3, line = [], wl = [], wr = [];
    for (let i = 0; i <= n; i++) {
      const y = -60 + i * step, big = Math.sin(y / (230 * K) + p) * jag * 0.75 + Math.sin(y / (71 * K) + q) * jag * 0.3;
      const fine = (r() - 0.5) * 12 + (r() > 0.86 ? (r() - 0.5) * 34 : 0);
      line.push([x + big + fine, y]); wl.push(8 + r() * 20); wr.push(8 + r() * 20);
    }
    const shade = SHADE(1), halves = [-1, 1].map((side) => {
      const box = ov(47, 'filter:drop-shadow(0px 14px 18px rgba(15,8,0,0.42))');
      const far = side < 0 ? -90 : W + 90;
      const white = kid(kid(box, `inset:0;filter:url(#pc-torn)`), `inset:0;background:#F7F3EA;clip-path:${polyStr([[far, -90], ...line, [far, H + 90]])}`);
      const wrap = reg(kid(box, 'inset:0'));
      const img = plateImg(wrap, o.plate);
      void white;
      return { side, box, wrap, img, wid: side < 0 ? wl : wr, far };
    });
    return (t, from, to, u) => {
      waitImg(halves[0].img);
      put(shade, { hide: false, o: 0.38 * (1 - u) });
      put(from, { hide: true });
      const yf = -60 + (H + 400) * clamp(u / 0.28), th = 21 * Math.pow(u, 1.5), v = clamp((u - 0.12) / 0.88), fall = Math.pow(v, 2.3);
      for (const h of halves) {
        const scene = [[h.far, -90], ...line.map(([px, py], i) => [px + h.side * h.wid[i] * clamp((yf - py) / 70), py]), [h.far, H + 90]];
        put(h.wrap, { clip: polyStr(scene) });
        const tx = h.side < 0 ? -(60 * v + 170 * fall) : 70 * v + 190 * fall, ty = (h.side < 0 ? 1950 : 2100) * fall * (H / 1920);
        put(h.box, { hide: false, x: tx, y: ty, r: h.side < 0 ? -th : th * 1.15, css: { transformOrigin: `${f1(x)}px ${H}px` } });
      }
    };
  };

  // ---- tapePull
  BUILD.tapePull = (o) => {
    const y = o.y ?? C.pick(130, 150, 175), w = (o.w ?? 760) * Math.max(K, 0.85), h = 150 * Math.max(K, 0.85);
    const shade = SHADE(1), carry = ov(46);
    const teeth = (side) => Array.from({ length: 11 }, (_, i) => (side === 'l' ? `${i % 2 ? 10 : 0}px ${(i * 100) / 10}%` : `calc(100% - ${i % 2 ? 10 : 0}px) ${((10 - i) * 100) / 10}%`)).join(', ');
    const strip = reg(kid(carry, `left:${f1(W / 2 - w / 2)}px;top:${f1(y - h / 2)}px;width:${f1(w)}px;height:${f1(h)}px;transform-origin:100% 50%;filter:drop-shadow(2px 6px 7px rgba(15,8,0,0.4))`));
    const body = kid(strip, `inset:0;clip-path:polygon(${teeth('l')}, ${teeth('r')});background:#C3B284`);
    kid(body, 'left:0;right:0;top:0;height:17%;background:#D8CA9E;opacity:.85');
    kid(body, 'left:0;right:0;bottom:0;height:17%;background:#B2A06C;opacity:.8');
    if (o.label) kid(body, `inset:0;display:flex;align-items:center;justify-content:center;filter:url(#pc-torn);font-family:${o.font || "'Display', 'UI', sans-serif"};font-weight:700;font-size:${f1(h * 0.62)}px;color:#1F1D17;letter-spacing:.04em;white-space:nowrap`, o.label);
    return (t, from, to, u) => {
      put(shade, { hide: false, o: 0.34 * (1 - u) });
      const v = clamp((u - 0.1) / 0.9);
      const dip = 12 * easeOutQ(u / 0.1) * (1 - clamp((u - 0.1) / 0.08));
      const ty = dip - (H + 460) * Math.pow(v, 1.9), rot = -10 * Math.pow(v, 1.3);
      const flap = 15 * Math.sin(Math.PI * clamp(v * 1.25)) * (1 - 0.3 * v);
      const sheet = { y: ty, r: rot, sy: Math.cos(flap * Math.PI / 180), css: { transformOrigin: `${f1(W * 0.7)}px ${f1(y)}px` } };
      put(from, { ...sheet, css: { ...sheet.css, zIndex: '2', borderRadius: '14px', filter: 'drop-shadow(0px 22px 26px rgba(15,8,0,0.45))' } });
      put(carry, { hide: false, ...sheet });
      const slap = lerp(1.35, 1, ease.out(clamp(u / 0.12))), peel = clamp((u - 0.05) / 0.3);
      put(strip, { s: slap, r: -2.4 - 7 * peel });
    };
  };

  // ---- stampCut
  const WOOD = { beech: '#D8B684', beechHi: '#EBD3AC', beechLo: '#B58F5A', beechSide: '#A98350', walnut: '#8A5A36', walnutHi: '#A87248', walnutLo: '#6B4326', knob: '#9A6741', knobHi: '#BC875D', knobLo: '#744A2B' };
  const OX = 560, OY = 820;
  BUILD.stampCut = (o) => {
    const x = o.x ?? W / 2, y = o.y ?? H * C.pick(0.52, 0.5, 0.485), ink = o.ink || '#C9573C', k = o.size ?? Math.max(K, 0.8);
    const SW = 640 * k, SH = 760 * k, R = 52 * k;
    const inkBox = ov(46);
    const inkWin = reg(kid(inkBox, `left:${f1(x - SW / 2)}px;top:${f1(y - SH / 2)}px;width:${f1(SW)}px;height:${f1(SH)}px;filter:url(#pc-ink)`));
    kid(inkWin, `inset:0;border:${f1(22 * k)}px solid ${ink};border-radius:${f1(R)}px;box-sizing:border-box`);
    kid(inkWin, `inset:${f1(40 * k)}px;border:${f1(9 * k)}px solid ${ink};border-radius:${f1(28 * k)}px;box-sizing:border-box`);
    const toolBox = ov(48, 'filter:url(#pc-rough) drop-shadow(8px 16px 32px rgba(0,0,0,0.38))');
    const tool = reg(kid(toolBox, `left:0;top:0;width:0;height:0;transform-origin:0 0`));
    const face = (pts, color, op = 1) => kid(tool, `left:${-OX}px;top:${-OY}px;width:${2 * OX}px;height:${OY + 80}px;background:${color};opacity:${op};clip-path:${polyStr(pts.map(([a, b]) => [a + OX, b + OY]))}`);
    face([[-300, -10], [300, -10], [300, 2], [-300, 2]], ink);
    kid(tool, `left:-300px;top:-58px;width:600px;height:52px;border-radius:8px;background:linear-gradient(#3A2E2A 70%, #241B18 70%)`);
    face([[-336, -58], [336, -58], [336, -232], [-336, -232]], WOOD.beech);
    face([[-336, -58], [336, -58], [336, -86], [-336, -86]], WOOD.beechLo, 0.55);
    face([[-336, -232], [336, -232], [412, -268], [-262, -268]], WOOD.beechHi);
    face([[336, -232], [412, -268], [412, -94], [336, -58]], WOOD.beechSide);
    face([[-70, -262], [150, -262], [112, -440], [-32, -440]], WOOD.walnut);
    face([[-70, -262], [-24, -262], [-14, -440], [-32, -440]], WOOD.walnutHi);
    face([[104, -262], [150, -262], [112, -440], [96, -440]], WOOD.walnutLo);
    kid(tool, `left:-96px;top:-612px;width:300px;height:196px;border-radius:50%;background:linear-gradient(${WOOD.knob} 66%, ${WOOD.knobLo} 66%)`);
    kid(tool, `left:-50px;top:-590px;width:150px;height:70px;border-radius:50%;background:${WOOD.knobHi};opacity:.75`);
    // a rotated, scaled rounded rectangle as a polygon (arcs sampled), in screen px
    const winPoly = (zs, rot) => {
      const pts = [], hw = (SW / 2) * zs, hh = (SH / 2) * zs, rr = R * zs, c = Math.cos(rot * Math.PI / 180), s = Math.sin(rot * Math.PI / 180);
      for (const [cx, cy, a0] of [[hw - rr, -hh + rr, -90], [hw - rr, hh - rr, 0], [-hw + rr, hh - rr, 90], [-hw + rr, -hh + rr, 180]])
        for (let i = 0; i <= 6; i++) { const a = (a0 + i * 15) * Math.PI / 180, px = cx + rr * Math.cos(a), py = cy + rr * Math.sin(a); pts.push([x + c * px - s * py, y + s * px + c * py]); }
      return pts;
    };
    return (t, from, to, u) => {
      const hit = 0.27, T = o.dur * F;
      const shk = clamp((u - hit + 0.01) / 0.01) * (1 - clamp((u - hit) / 0.2)), sgn = Math.floor(u * T) % 2 ? 1 : -1;
      put(from, { x: sgn * 15 * shk, y: -sgn * 9 * shk });
      const drop = easeIn(3)(u / hit), rise = easeIn(2)((u - hit - 0.07) / 0.2);
      const off = u < hit ? -(y + 640 * k) * (1 - drop) : -(y + 900 * k) * rise;
      const sq = u < hit ? 0 : u < hit + 0.05 ? 1 : 1 - clamp((u - hit - 0.05) / 0.06), stretch = u < hit ? 0.1 * drop : 0.12 * rise;
      put(toolBox, { hide: off < -(y + 880 * k), x: sgn * 15 * shk, y: -sgn * 9 * shk });
      put(tool, { x, y: y + SH / 2 - 40 * k + off, s: k, sx: 1 + 0.1 * sq - stretch * 0.5, sy: 1 - 0.15 * sq + stretch });
      const open = u >= hit, w = clamp((u - hit - 0.2) / 0.55), ew = ease.inOut(w);
      const zs = 1 + 3.4 * ew, rot = -4 * (1 - ew), pc = ease.out(clamp(w / 0.5)), cs = 0.62 + 0.38 * pc;
      const gx = (W / 2 - x) * pc, gy = (H / 2 - y) * pc, c = Math.cos(rot * Math.PI / 180), s = Math.sin(rot * Math.PI / 180);
      const qx = x + c * gx - s * gy, qy = y + s * gx + c * gy;              // where the incoming frame's centre sits
      const tx = qx - cs * W / 2, ty = qy - cs * H / 2;
      if (!open) { put(to, { hide: true }); return; }
      const local = winPoly(zs, rot).map(([a, b]) => [(a - tx) / cs, (b - ty) / cs]);
      put(to, { x: tx, y: ty, s: cs, css: { transformOrigin: '0px 0px', zIndex: '3' }, clip: zs > 4.3 ? undefined : polyStr(local) });
      const inkA = 1 - smooth((w - 0.15) / 0.3);
      put(inkBox, { hide: inkA <= 0 });
      put(inkWin, { o: inkA, r: rot, s: zs, css: { transformOrigin: '50% 50%' }, hide: inkA <= 0 });
    };
  };

  // ---- keyhole
  const khD = (cx, cy, r) => { const dy = Math.sqrt(1 - 0.45 * 0.45) * r; return `M ${f1(cx - 0.45 * r)} ${f1(cy + dy)} L ${f1(cx - 0.75 * r)} ${f1(cy + 2.6 * r)} L ${f1(cx + 0.75 * r)} ${f1(cy + 2.6 * r)} L ${f1(cx + 0.45 * r)} ${f1(cy + dy)} A ${f1(r)} ${f1(r)} 0 1 0 ${f1(cx - 0.45 * r)} ${f1(cy + dy)} Z`; };
  const inKh = (px, py, cx, cy, r) => { if ((px - cx) ** 2 + (py - cy) ** 2 <= r * r) return true; const k = (py - cy) / (2.6 * r); return k >= 0 && k <= 1 && Math.abs(px - cx) <= (0.45 + 0.3 * k) * r; };
  const khFull = (x, y) => {   // the smallest keyhole radius centred on (x, y) that covers the frame, × 1.35
    const pts = []; for (let a = 0; a <= W; a += 90) pts.push([a, 0], [a, H]); for (let b = 0; b <= H; b += 90) pts.push([0, b], [W, b]);
    let lo = 100, hi = 8000;
    for (let i = 0; i < 28; i++) { const m = (lo + hi) / 2; if (pts.every(([a, b]) => inKh(a, b, x, y - 0.8 * m, m))) hi = m; else lo = m; }
    return hi * 1.35;
  };
  BUILD.keyhole = (o) => {
    const x = o.x ?? W / 2, y = o.y ?? H * 0.47, x2 = o.x2 ?? x, y2 = o.y2 ?? y, ink = o.ink || '#120D0A', PAD = 40;
    const R1 = khFull(x, y), R2 = khFull(x2, y2);
    const card = ov(46, `left:${-PAD}px;top:${-PAD}px;width:${W + 2 * PAD}px;height:${H + 2 * PAD}px;filter:url(#pc-torn) drop-shadow(0px 6px 22px rgba(0,0,0,0.6))`);
    const svg = svgEl(card, W + 2 * PAD, H + 2 * PAD);
    const fill = svgK(svg, 'path', { fill: ink, 'fill-rule': 'evenodd' });
    const lip = svgK(svg, 'path', { fill: 'none', stroke: '#6B4A31', 'stroke-width': 9, 'stroke-linejoin': 'round' });
    const hi = svgK(svg, 'path', { fill: 'none', stroke: '#A67B52', 'stroke-width': 3.2, 'stroke-linejoin': 'round', transform: 'translate(-0.8 -1.2)', opacity: 0.85 });
    const clipId = `pc-kh-${hash(o.key || 'kh') >>> 0}`, cp = svgK(svgK(svg, 'defs'), 'clipPath', { id: clipId }), cpp = svgK(cp, 'path', { 'clip-rule': 'evenodd' });
    lip.setAttribute('clip-path', `url(#${clipId})`); hi.setAttribute('clip-path', `url(#${clipId})`);
    const frame = `M 0 0 H ${W + 2 * PAD} V ${H + 2 * PAD} H 0 Z`;
    const draw = (cx, cy, r) => {
      const d = r > 0.5 ? khD(cx + PAD, cy - 0.8 * r + PAD, r) : '';
      setA(fill, 'd', frame + ' ' + d); setA(cpp, 'd', frame + ' ' + d); setA(lip, 'd', d || 'M0 0'); setA(hi, 'd', d || 'M0 0');
    };
    return (t, from, to, u) => {
      const T = o.dur * F, hold = Math.min(0.3, 2 / T), shut = (1 - hold) / 2, reopen = shut + hold;
      put(card, { hide: false });
      if (u < reopen) {
        put(to, { hide: true });
        const r = u >= shut ? 0 : R1 * (1 - easeIn(2)(u / shut));
        if (r <= 0.5) put(from, { hide: true });
        draw(x, y, r);
        return;
      }
      put(from, { hide: true });
      const v = clamp((u - reopen) / (1 - reopen)), r = R2 * easeOutQ(v), s = 1 + 0.04 * (1 - easeOutQ(v));
      put(to, { x: x2 * (1 - s), y: y2 * (1 - s), s, css: { transformOrigin: '0px 0px' } });
      draw(x2, y2, r);
    };
  };

  // ---- burnAway
  const BURN_N = 168, EMBERS = 46;
  BUILD.burnAway = (o) => {
    const x = o.x ?? W / 2, y = o.y ?? H * 0.78, seed = o.seed ?? 'burn';
    // seeded tables: circular value noise lobes (5, 11, 27) for the front and its width, a jitter per sample, ember params
    const tab = (sd) => { const r = rng(sd); return [5, 11, 27].map((fq) => Array.from({ length: fq }, () => r())); };
    const N1 = tab(`${seed}b`), N2 = tab(`${seed}w`), rj = rng(`${seed}j`), JIT = Array.from({ length: BURN_N }, () => rj());
    const circ = (T, a) => { let sum = 0; [[5, 0.5], [11, 0.3], [27, 0.2]].forEach(([fq, w], j) => { const q = a * fq, kk = Math.floor(q), fr = q - kk, sm = fr * fr * (3 - 2 * fr); const r0 = T[j][((kk % fq) + fq) % fq], r1 = T[j][(kk + 1) % fq]; sum += w * (r0 + (r1 - r0) * sm); }); return sum; };
    const rmax = Math.max(Math.hypot(x, y), Math.hypot(W - x, y), Math.hypot(x, H - y), Math.hypot(W - x, H - y)) + 20;
    const edge = (a, v, i) => {
      const n = circ(N1, a), lag = 0.6, local = clamp(v * (1 + lag) - lag * n), e = local * (0.55 + 0.45 * local);
      const rc = (rmax + 140) * e, wc = (36 + 74 * circ(N2, a)) * clamp(local * 7);
      return { rc, rb: Math.max(0, rc - wc - (JIT[i] - 0.5) * 12) };
    };
    const re = rng(`${seed}e`), EM = Array.from({ length: EMBERS }, (_, j) => ({ j, a: re(), vb: 0.06 + 0.82 * re(), life: 0.2 + 0.14 * re(), ins: re(), dx: re() - 0.5, up: 90 + 230 * re(), size: 3 + 5 * re(), rot: re() * 360, ash: j % 3 === 0 }));
    const glow = ov(1);
    const box = ov(46), svg = svgEl(box);
    const cid = `pc-burn-${hash(o.key || seed) >>> 0}`, clipP = svgK(svgK(svgK(svg, 'defs'), 'clipPath', { id: cid }), 'path');
    const light = svgK(svgK(svg, 'g', { 'clip-path': `url(#${cid})` }), 'path', { fill: 'none', stroke: '#FF7A22', 'stroke-width': 80, filter: 'url(#pc-b28)' });
    const scorch = svgK(svg, 'path', { 'fill-rule': 'evenodd', fill: '#331503', opacity: 0.75, filter: 'url(#pc-b14)' });
    const charP = svgK(svg, 'path', { 'fill-rule': 'evenodd', fill: '#19120E' });
    const ash = svgK(svg, 'path', { 'fill-rule': 'evenodd', fill: '#5A4E44', opacity: 0.75 });
    const heat = svgK(svg, 'path', { 'fill-rule': 'evenodd', fill: '#8A2208', filter: 'url(#pc-b6)' });
    const dash = '210 26 120 18 300 34 90 20';
    const fr1 = svgK(svg, 'path', { fill: 'none', stroke: '#FF5A14', 'stroke-width': 10, 'stroke-linejoin': 'round', 'stroke-dasharray': dash, filter: 'url(#pc-b3)' });
    const fr2 = svgK(svg, 'path', { fill: 'none', stroke: '#FF9A2E', 'stroke-width': 6, 'stroke-linejoin': 'round', 'stroke-dasharray': dash });
    const fr3 = svgK(svg, 'path', { fill: 'none', stroke: '#FFE08A', 'stroke-width': 2.4, 'stroke-linejoin': 'round', 'stroke-dasharray': '150 40 100 30 220 50' });
    const bits = EM.map((b) => {
      const g = svgK(svg, 'g');
      if (b.ash) svgK(g, 'rect', { x: -b.size, y: -b.size * 0.6, width: b.size * 2, height: b.size * 1.2, fill: '#2B231D' });
      else { svgK(g, 'circle', { r: b.size * 2.4, fill: '#FF7A22', opacity: 0.35, filter: 'url(#pc-b3)' }); b.core = svgK(g, 'circle', { r: b.size }); }
      return { b, g };
    });
    const pathOf = (r) => r.map((d, i) => { const th = (i / BURN_N) * Math.PI * 2; return `${i ? 'L' : 'M'}${f1(x + Math.cos(th) * d)} ${f1(y + Math.sin(th) * d)}`; }).join(' ') + ' Z';
    const off = (r, d) => r.map((q) => Math.max(0, q + d));
    return (t, from, to, u) => {
      const v = clamp(u / (1 - 0.5 / (o.dur * F))), fr = Math.floor(t * F), flick = 0.82 + 0.18 * r01(seed, fr);
      const E = Array.from({ length: BURN_N }, (_, i) => edge(i / BURN_N, v, i)), rc = E.map((e) => e.rc), rb = E.map((e) => e.rb);
      const hole = pathOf(rb), ring = (a, b) => `${pathOf(a)} ${pathOf(b)}`;
      put(from, { clip: `path(evenodd, '${`M0 0 H${W} V${H} H0 Z ${hole}`}')`, css: { zIndex: '2' } });
      put(glow, { hide: false, css: { background: `radial-gradient(circle at ${f1(x)}px ${f1(y)}px, rgba(255,120,30,${(0.2 * (1 - v)).toFixed(3)}) 0px, rgba(255,90,20,${(0.08 * (1 - v)).toFixed(3)}) ${f1(900 * K)}px, rgba(255,90,20,0) ${f1(1700 * K)}px)` } });
      put(box, { hide: false });
      setA(clipP, 'd', hole); setA(light, 'd', hole); setA(light, 'opacity', (0.34 * flick * (1 - 0.5 * v)).toFixed(3));
      setA(scorch, 'd', ring(off(rc, 56), off(rc, -6))); setA(charP, 'd', ring(rc, rb)); setA(ash, 'd', ring(off(rb, 7), rb));
      setA(heat, 'd', ring(rc, off(rc, -30))); setA(heat, 'opacity', (0.85 * flick).toFixed(3));
      const front = pathOf(rc);
      setA(fr1, 'd', front); setA(fr2, 'd', pathOf(off(rc, -2))); setA(fr3, 'd', pathOf(off(rc, -3)));
      setA(fr1, 'stroke-dashoffset', f1(t * F * 17)); setA(fr2, 'stroke-dashoffset', f1(t * F * 17)); setA(fr3, 'stroke-dashoffset', f1(t * F * 23));
      setA(fr1, 'opacity', (0.9 * flick).toFixed(3)); setA(fr2, 'opacity', flick.toFixed(3)); setA(fr3, 'opacity', flick.toFixed(3));
      for (const { b, g } of bits) {
        const s = (v - b.vb) / b.life;
        if (s < 0 || s >= 1) { setA(g, 'display', 'none'); continue; }
        const ed = edge(b.a, b.vb, Math.floor(b.a * BURN_N)), th = b.a * Math.PI * 2, r0 = ed.rc - b.ins * (ed.rc - ed.rb);
        const bx = x + Math.cos(th) * r0 + b.dx * 150 * s + Math.sin(s * 9 + b.j) * 14 * s, by = y + Math.sin(th) * r0 - b.up * s;
        setA(g, 'display', 'inline'); setA(g, 'opacity', (1 - s * s).toFixed(3));
        setA(g, 'transform', `translate(${f1(bx)} ${f1(by)})${b.ash ? ` rotate(${(b.rot + s * 200).toFixed(0)})` : ''}`);
        if (b.core) { setA(b.core, 'r', (b.size * (1 - 0.5 * s)).toFixed(2)); setA(b.core, 'fill', s < 0.45 ? '#FFD27A' : '#FF6A1C'); }
      }
    };
  };

  // ---- pageTurn: 'fold' and 'curl'
  const PAGE_EASE = bez(0.4, 0.05, 0.8, 0.8);
  const ovc = (v) => (v < 1 ? `rgba(52,34,14,${((1 - v) * 0.85).toFixed(3)})` : `rgba(255,255,255,${Math.min(0.8, (v - 1) * 1.6).toFixed(3)})`);
  const foldAt = (u, angle, dir) => {
    const e = 0.05 + 0.95 * PAGE_EASE(u), phi = (angle * (1 - 0.65 * e) * dir * Math.PI) / 180, n = [Math.cos(phi), Math.sin(phi)];
    const dots = PAGE.map(([px, py]) => px * n[0] + py * n[1]), dmax = Math.max(...dots), dmin = Math.min(...dots);
    const d = dmax - (dmax - dmin) * Math.min(1, e * 1.04);
    const front = clipHalf(PAGE, n, d, -1);
    const flap = clipHalf(PAGE, n, d, 1).map(([px, py]) => { const k = 2 * (px * n[0] + py * n[1] - d); return [px - k * n[0], py - k * n[1]]; });
    return { e, n, d, front, flap, R: 36 + 84 * e };
  };
  const chordFn = (cs) => (s) => {
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < cs.length; i++) {
      const [s0, t0] = cs[i], [s1, t1] = cs[(i + 1) % cs.length];
      if (s0 === s1) { if (s0 === s) { lo = Math.min(lo, t0, t1); hi = Math.max(hi, t0, t1); } continue; }
      if ((s0 - s) * (s1 - s) <= 0) { const k = t0 + ((t1 - t0) * (s - s0)) / (s1 - s0); lo = Math.min(lo, k); hi = Math.max(hi, k); }
    }
    return lo <= hi ? [lo, hi] : null;
  };
  const curlAt = (u, angle, dir) => {
    const e = 0.04 + 0.96 * PAGE_EASE(u), phi = (angle * (1 - 0.55 * e) * dir * Math.PI) / 180;
    const n = [Math.cos(phi), Math.sin(phi)], tt = [-n[1], n[0]];
    const cs = PAGE.map(([px, py]) => [px * n[0] + py * n[1], px * tt[0] + py * tt[1]]);
    const sMax = Math.max(...cs.map((c) => c[0])), sMin = Math.min(...cs.map((c) => c[0]));
    const R = (64 + 126 * e) * K, a0 = sMax - 210 * K, a1 = sMin - 250 * K, a = a0 + (a1 - a0) * Math.min(1, e * 1.03);
    const chord = chordFn(cs), kinks = cs.map((c) => c[0]);
    const spanTo = (fr, to, k) => { const out = new Set(); for (let i = 0; i <= k; i++) out.add(fr + ((to - fr) * i) / k); kinks.forEach((v) => { if (v > fr && v < to) out.add(v); }); return [...out].sort((p, q) => p - q); };
    const strip = (ss, map) => {
      const hi = [], lo = [];
      for (const s of ss) { const c = chord(Math.min(sMax, Math.max(sMin, s))); if (!c) continue; const sp = map(s); hi.push([sp * n[0] + c[1] * tt[0], sp * n[1] + c[1] * tt[1]]); lo.push([sp * n[0] + c[0] * tt[0], sp * n[1] + c[0] * tt[1]]); }
      return [...hi, ...lo.reverse()];
    };
    const wrap = (s) => (s <= a ? s : s <= a + Math.PI * R ? a + R * Math.sin((s - a) / R) : 2 * a + Math.PI * R - s);
    const thExt = Math.max(0, (sMax - a) / R), thM = Math.min(thExt, Math.PI / 2), xs = a + R * Math.sin(thM);
    // one live sheet, no copy: the bending front is the flat page up to the roll's silhouette (xs), shaded toward it
    const front = clipHalf(PAGE, n, xs, -1);
    const curve = thM > 0.02 ? strip(spanTo(a, a + R * thM, 12), wrap) : [];
    const back = thExt > Math.PI / 2 ? strip(spanTo(a + (Math.PI / 2) * R, Math.min(sMax, a + Math.PI * R), 14).concat(sMax > a + Math.PI * R ? spanTo(a + Math.PI * R, sMax, 1) : []), wrap) : [];
    return { e, n, a, R, thM, front, curve, back, xs };
  };
  const rollStops = (a, R) => {
    const st = [[a - 3200, ovc(0.95)], [a, ovc(0.97)]];
    for (let i = 1; i <= 22; i++) {
      const q = i / 22, th = Math.PI - Math.asin(Math.min(1, q)), dif = Math.max(0, Math.sin(th) * 0.3 + -Math.cos(th) * 0.95);
      let v = 0.5 + 0.5 * dif + 0.24 * Math.exp(-(((q - 0.5) / 0.2) ** 2)) - 0.5 * Math.pow(q, 4);
      if (q > 0.955) v += 0.38 * ((q - 0.955) / 0.045);
      st.push([a + q * R, ovc(v)]);
    }
    st.push([a + R + 0.5, 'rgba(0,0,0,0)']);
    return st;
  };
  BUILD.pageTurn = (o) => {
    const style = o.style || 'curl', angle = o.angle ?? (style === 'fold' ? 34 : 22), dir = (o.from || 'bottom') === 'bottom' ? 1 : -1, back = o.back || '#EFE7D8';
    const shadow = ov(1), curveShade = ov(46), flapBox = ov(47, 'filter:drop-shadow(-4px 5px 10px rgba(15,8,0,0.5))');
    const flap = reg(kid(flapBox, `inset:0;background:${back}`)), flapShade = reg(kid(flap, 'inset:0'));
    return (t, from, to, u) => {
      if (style === 'fold') {
        const f = foldAt(u, angle, dir), S = 170 + 190 * f.e, A = 0.58 * (1 - 0.35 * f.e), R = f.R, u2 = [-f.n[0], -f.n[1]];
        put(shadow, { hide: false, css: { background: along(f.n, [[f.d - 4, `rgba(20,12,4,${A.toFixed(3)})`], [f.d + S * 0.25, `rgba(20,12,4,${(A * 0.5).toFixed(3)})`], [f.d + S, 'rgba(20,12,4,0)']]) } });
        put(from, { clip: polyStr(f.front), css: { zIndex: '2' } });
        put(flapBox, { hide: f.flap.length < 3 });
        put(flap, { clip: polyStr(f.flap) });
        put(flapShade, { css: { background: along(u2, [[-f.d, 'rgba(60,40,20,0.55)'], [-f.d + 2, 'rgba(255,250,240,0.75)'], [-f.d + 5, 'rgba(60,40,20,0.32)'], [-f.d + R * 0.55, 'rgba(255,255,255,0)'], [-f.d + R * 0.95, 'rgba(255,255,255,0.42)'], [-f.d + R * 1.7, 'rgba(255,255,255,0)'], [-f.d + R * 3.2, 'rgba(60,40,20,0.10)'], [-f.d + 2400, 'rgba(60,40,20,0.14)']]) } });
        return;
      }
      const g = curlAt(u, angle, dir), S = 120 + 2.6 * g.R, A = 0.66;
      put(shadow, { hide: false, css: { background: along(g.n, [[g.xs - 8, `rgba(20,12,4,${A})`], [g.xs + S * 0.28, `rgba(20,12,4,${A * 0.5})`], [g.xs + S, 'rgba(20,12,4,0)']]) } });
      put(from, { clip: polyStr(g.front), css: { zIndex: '2' } });
      const band = clipHalf(clipHalf(PAGE, g.n, g.xs, -1), g.n, g.a, 1);
      put(curveShade, { hide: band.length < 3 || g.thM <= 0.02, clip: polyStr(band), css: { background: along(g.n, [[g.a, 'rgba(30,18,6,0)'], [g.a + g.R * Math.sin(g.thM) * 0.6, 'rgba(30,18,6,0.14)'], [g.xs, 'rgba(30,18,6,0.6)']]) } });
      put(flapBox, { hide: g.back.length < 3 });
      put(flap, { clip: polyStr(g.back) });
      put(flapShade, { css: { background: along(g.n, rollStops(g.a, g.R)) } });
    };
  };

  // ---- popUpBook (the incoming shot from a plate, cut into three cards)
  BUILD.popUpBook = (o) => {
    const k = o.style === 'kraft' ? 1 : 0, sY = H / 1920, GUT = 1420 * sY;
    const LAYERS = [{ top: 0, bottom: GUT, hinge: GUT, a: 0.08, b: 0.52, z: 0 }, { top: 640 * sY, bottom: 1500 * sY, hinge: 1500 * sY, a: 0.16, b: 0.62, z: 130 }, { top: 1060 * sY, bottom: 1580 * sY, hinge: 1580 * sY, a: 0.24, b: 0.72, z: 260 }];
    const POP = backOut(1.7), COVER = '#7B5636', CREAM = '#EFE6D4';
    const dim = ov(45, `background:${k ? '#CDBFA6' : '#150C04'}`); dim.setAttribute('data-fade', '');
    const stageEl = ov(46, 'transform-origin:50% 72%');
    const imgs = [];
    const base = kid(stageEl, `inset:0;clip-path:inset(${f1(GUT)}px 0px 0px 0px)`); imgs.push(plateImg(base, o.plate));
    const page = reg(kid(stageEl, 'inset:0'));
    kid(page, `left:-44px;right:-44px;top:${f1(GUT - 30)}px;height:${f1(1200 * sY)}px;background:${COVER};box-shadow:0 -6px 30px rgba(15,8,0,0.5)`);
    kid(page, `left:0;right:0;top:${f1(GUT)}px;height:${f1(1200 * sY)}px;background:${CREAM}`);
    for (let i = 0; i < 11; i++) kid(page, `left:${i % 5 === 4 ? 150 : 110}px;top:${f1(GUT + (250 + i * 46) * sY)}px;width:${520 + ((i * 97) % 330)}px;height:${f1(12 * sY)}px;border-radius:6px;background:rgba(90,70,48,0.2)`);
    kid(page, `left:0;right:0;top:${f1(GUT)}px;height:${f1(200 * sY)}px;background:linear-gradient(rgba(60,38,14,0.36), rgba(60,38,14,0))`);
    const folds = LAYERS.map((L) => reg(kid(page, `left:0;right:0;top:${f1(L.hinge)}px;height:240px;transform-origin:0 0`)));
    const cards = LAYERS.map((L) => {
      const c = reg(kid(stageEl, `inset:0;clip-path:inset(${f1(L.top)}px 0px ${f1(H - L.bottom)}px 0px);transform-origin:50% ${f1(L.hinge)}px`));
      imgs.push(plateImg(c, o.plate));
      return { c, dark: reg(kid(c, 'inset:0;background:#0F0800')) };
    });
    return (t, from, to, u) => {
      imgs.forEach(waitImg);
      put(to, { hide: true });
      put(dim, { hide: false, o: (k ? 1 : 0.62) * smooth(u / 0.14) * (1 - smooth((u - 0.78) / 0.2)) });
      const e = clamp(u / 0.93), drop = smooth((e - 0.56) / 0.3), slide = (1 - ease.out(clamp(e / 0.26))) * 560 * sY, sc = 0.86 + 0.14 * ease.inOut(clamp(e / 0.85));
      put(stageEl, { hide: false, y: slide, s: sc, css: { transformOrigin: '50% 72%' } });
      put(page, { y: drop * 900 * sY });
      LAYERS.forEach((L, i) => {
        const th = 90 * (1 - POP(clamp((e - L.a) / (L.b - L.a)))), sn = Math.sin((Math.max(0, th) * Math.PI) / 180);
        // a card standing up from its hinge: rotateX(th) seen from the front = a squash toward the hinge (2D, verify-safe),
        // and its lift toward the lens a touch bigger
        const z = L.z * clamp(th / 90), sz = 2100 / (2100 - z * sY);
        put(cards[i].c, { sy: Math.max(0.001, Math.cos((th * Math.PI) / 180)), s: sz, css: { transformOrigin: `50% ${f1(L.hinge)}px` } });
        put(cards[i].dark, { o: 0.42 * sn });
        put(folds[i], { sy: (40 + 190 * sn) / 240, css: { background: `linear-gradient(rgba(15,8,0,${(0.5 * sn).toFixed(3)}), rgba(15,8,0,0))` } });
      });
    };
  };

  // the runner shared by every kind: u from at/dur, the helper DOM per key, the overlays hidden outside the cut
  const HANDLES = new Map();
  function handle(kind, o) {
    const key = o.key ?? `${kind}@${String(o.at)}`;
    let h = HANDLES.get(key);
    if (!h) { const oo = { ...o, dur: o.dur ?? CUTS[kind].dur }; h = { o: oo, run: BUILD[kind](oo) }; HANDLES.set(key, h); }
    return h;
  }
  function runCut(kind, t, from, to, o = {}) {
    const h = handle(kind, o), t0 = bt(h.o.at ?? 0), dur = h.o.dur, u = (t - t0) / dur;
    if (u < 0 || u >= 1) {
      // past the cut the outgoing shot is gone even if its window runs a hair longer (beats vs seconds)
      if (u >= 1 && u < 1 + 1 / (dur * F) && from && h.o.hideAfter !== false) put(from, { hide: true });
      return null;
    }
    h.run(t, from, to, clamp(u));
    return u;
  }
  const kinds = Object.fromEntries(Object.keys(BUILD).map((k) => [k, (t, from, to, o) => runCut(k, t, from, to, o)]));

  // PAPERCUT.cut(kind, fromScene, toScene, o): wire a cut between two scene() objects, before C.start()
  function cut(kind, A, B, o = {}) {
    if (!BUILD[kind]) throw new Error(`PAPERCUT.cut: unknown kind "${kind}" (${Object.keys(BUILD)})`);
    const at = o.at ?? B.from, dur = o.dur ?? CUTS[kind].dur, oo = { ...o, at, dur, key: o.key ?? `${kind}:${A.name}>${B.name}` };
    const endBeat = C.beatAt(bt(at) + dur);
    A.post = Math.max(A.post || 0, endBeat - C.beatOf(A.to) + 1e-6);
    if (C.beatOf(B.from) > C.beatOf(at)) B.pre = Math.max(B.pre || 0, C.beatOf(B.from) - C.beatOf(at));
    if (B.cut == null) B.cut = false;              // not a hard cut: the cut itself is the seam (render --seams, blur samples)
    handle(kind, oo);
    C.hooks.after.push((t) => runCut(kind, t, A.root, B.root, oo));
    return oo;
  }

  // ------------------------------------------------------------------ look
  function filmWeave(t, o = {}) {
    const amp = o.amp ?? 1, fl = o.flicker ?? 1, seed = o.seed ?? 'weave', step = Math.floor(t * F / 2), f = t * F;
    const r = (k) => r01(`${seed}${k}`, step) * 2 - 1;
    const dx = (Math.sin(f / 37) * 0.9 + r('x') * 0.8) * amp, dy = (Math.cos(f / 29) * 0.8 + r('y') * 0.7) * amp, rot = (Math.sin(f / 53) * 0.05 + r('r') * 0.045) * amp;
    const ex = 1 + fl * (r('e') * 0.02 + Math.sin(f / 6.5) * 0.008), over = 1 + 0.012 * Math.max(1, amp);
    const m = CAM.about(W / 2, H / 2, over, rot, W / 2 + dx, H / 2 + dy);
    m.filter = `brightness(${ex.toFixed(4)})`;
    return m;
  }
  function flickerAt(f, seed = 'lamp', depth = 0.4, every = 42) {
    let v = 1 + 0.02 * Math.sin(f / 4.3 + r01(`${seed}ph`, 0) * 6) + 0.012 * Math.sin(f / 1.7);
    const slot = Math.floor(f / every);
    for (let s = slot - 1; s <= slot; s++) {
      if (r01(`${seed}p`, s) > 0.6) continue;
      const u = f - (s * every + r01(`${seed}t`, s) * (every - 12));
      if (u >= 0 && u < 16) v -= depth * (u < 2 ? u / 2 : Math.exp(-(u - 2) / 4.5)) * (0.8 + 0.2 * Math.cos(u * 1.7));
    }
    return Math.max(0.3, v);
  }
  function lampFlicker(t, o = {}) {
    const v = flickerAt(t * F, o.seed ?? 'lamp', o.depth ?? 0.4, (o.every ?? 42 / F) * F);
    return { v, o: Math.min(1, v), filter: v < 0.99 ? `brightness(${(0.82 + 0.18 * v).toFixed(3)})` : undefined };
  }
  // a texture as alpha, drawn once into a canvas (cover-fit): 'light' = screen (white, alpha = luminance),
  // 'dark' = multiply (black, alpha = 1 − luminance). For a grey texture both are exact.
  function alphaTexture(parent, name, mode, z, css = '') {
    const cv = el('canvas', { width: W, height: H, 'data-fade': '', style: `position:absolute;left:0;top:0;width:${W}px;height:${H}px;z-index:${z};pointer-events:none;${css}` }, parent);
    reg(cv, { o: 0 });
    const img = new Image();
    C.gates.push(new Promise((res) => { img.onload = res; img.onerror = () => { console.error(`PAPERCUT: texture ${name} is missing (assets/textures; init.sh copies library/assets/textures)`); res(); }; img.src = TEX(name); })
      .then(() => {
        if (!img.naturalWidth) return;
        const ctx = cv.getContext('2d'), k = Math.max(W / img.naturalWidth, H / img.naturalHeight), w = img.naturalWidth * k, h = img.naturalHeight * k;
        ctx.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
        const d = ctx.getImageData(0, 0, W, H), p = d.data;
        for (let i = 0; i < p.length; i += 4) {
          const l = (0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2]) / 255;
          if (mode === 'light') { p[i] = p[i + 1] = p[i + 2] = 255; p[i + 3] = Math.round(l * 255); } else { p[i] = p[i + 1] = p[i + 2] = 0; p[i + 3] = Math.round((1 - l) * 255); }
        }
        ctx.putImageData(d, 0, 0);
      }));
    return cv;
  }
  function lensDirt(parent, o = {}) {
    const mask = o.x != null && o.y != null ? `-webkit-mask-image:radial-gradient(circle at ${o.x}px ${o.y}px, #000 0px, rgba(0,0,0,0.5) ${(o.r ?? 560) * 0.5}px, transparent ${o.r ?? 560}px)` : '';
    const e = alphaTexture(parent, 'lens-dirt.jpg', 'light', o.z ?? 35, mask);
    return { el: e, run(t) { const k = clamp((t - bt(o.at ?? 0)) / (10 / F)); put(e, { o: (o.opacity ?? 0.35) * k }); } };
  }
  function halftone(parent, o = {}) {
    const e = alphaTexture(parent, 'halftone-scan.jpg', 'dark', o.z ?? 35);
    const k = (t) => clamp((t - bt(o.at ?? 0)) / (6 / F));
    return {
      el: e,
      run(t) { put(e, { o: (o.opacity ?? 0.2) * k(t) }); },
      tone(t) { const q = k(t), tone = o.tone ?? 0.45; return q > 0 ? `grayscale(${(tone * q).toFixed(3)}) sepia(${(0.25 * q).toFixed(3)}) contrast(${(1 + 0.08 * q).toFixed(3)})` : undefined; },
    };
  }
  function graphPaper(parent, o = {}) {
    const card = o.w && o.h;
    const root = el('div', { class: 'abs', style: card ? `left:${o.x}px;top:${o.y}px;width:${o.w}px;height:${o.h}px;transform:rotate(${o.rot || 0}deg);filter:url(#pc-rough) drop-shadow(4px 8px 16px rgba(0,0,0,0.38))` : `width:${W}px;height:${H}px` }, parent);
    const inner = kid(root, `inset:0;overflow:hidden;border-radius:${card ? 4 : 0}px;${card ? 'box-shadow:inset 1.5px 1.5px 0 rgba(255,255,255,0.22)' : ''}`);
    gateImg(el('img', { src: TEX('graph-paper.jpg'), style: `position:absolute;left:0;top:0;width:${card ? o.w : W}px;height:${card ? o.h : H}px;object-fit:cover;display:block` }, inner), 'assets/textures/graph-paper.jpg');
    if (o.tint) kid(inner, `inset:0;background:${o.tint};opacity:${o.tintAmount ?? 0.3}`);
    if (o.dim) kid(inner, `inset:0;background:#000;opacity:${Math.min(1, o.dim)}`);
    return reg(root);
  }
  // the 24 sets: floor line in px of the 1080 x 1920 source and the mood (library/assets/backdrops/backdrops.json has bestFor)
  const BACKDROPS = { 'gamer-bedroom': [1379, 'night'], 'server-room': [1435, 'cool'], 'home-office-day': [1432, 'day'], cafe: [1481, 'warm'],
    'startup-office': [1289, 'day'], 'rooftop-day': [1501, 'day'], 'city-street-night': [1430, 'night'], 'garage-workshop': [1452, 'warm'],
    library: [1414, 'warm'], classroom: [1519, 'day'], lab: [1469, 'cool'], 'stage-spotlight': [1438, 'warm'], kitchen: [1530, 'day'],
    'park-day': [1419, 'day'], 'art-gallery': [1420, 'day'], 'gallery-lobby': [1420, 'cool'], courtroom: [1450, 'warm'], 'bank-vault': [1450, 'cool'],
    warehouse: [1450, 'warm'], 'mission-control': [1440, 'night'], 'airport-gate': [1440, 'day'], 'subway-platform': [1440, 'night'], diner: [1440, 'warm'], 'bedroom-day': [1450, 'day'] };
  function backdrop(parent, name, o = {}) {
    const B = BACKDROPS[name];
    if (!B) throw new Error(`PAPERCUT.backdrop: unknown set "${name}" (${Object.keys(BACKDROPS).join(', ')})`);
    const k = Math.max(W / 1080, H / 1920), w = 1080 * k, h = 1920 * k;
    const top = clamp((o.floor ?? 0.8) * H - B[0] * k, H - h, 0), left = (W - w) / 2;
    const box = el('div', { class: 'abs', style: `width:${W}px;height:${H}px;overflow:hidden` }, parent);
    gateImg(el('img', { src: `../assets/backdrops/${name}.jpg`, 'data-crop': 'edge', style: `position:absolute;left:${f1(left)}px;top:${f1(top)}px;width:${f1(w)}px;height:${f1(h)}px;display:block` }, box), `assets/backdrops/${name}.jpg`);
    if (o.dim) kid(box, `inset:0;background:#000;opacity:${Math.min(1, o.dim)}`);
    return { el: reg(box), floorY: B[0] * k + top, mood: B[1], k };
  }

  // ------------------------------------------------------------------ titles
  const TAG = '#C9573C', TAG_TEXT = '#F3E6D3', HOT = '#F5C542', INK = '#1C1B17', CREAM = '#DACEC0', TAPE = '#C3B284';
  const tagCss = (hot, size, font) => `display:inline-block;background:${hot ? HOT : TAG};color:${hot ? INK : TAG_TEXT};font-family:${font};font-weight:900;font-size:${size}px;line-height:1;padding:${f1(size * 0.16)}px ${f1(size * 0.26)}px ${f1(size * 0.24)}px;white-space:nowrap;filter:url(#pc-torn) drop-shadow(3px 8px 9px rgba(0,0,0,0.42))`;
  function tornTitle(parent, lines, o = {}) {
    const size = o.size ?? C.pick(112, 104, 108), seed = o.seed ?? 'cover', hot = o.hot || [], font = o.font || "'Display', 'UI', sans-serif", center = o.align === 'center';
    const root = reg(el('div', { class: 'abs', style: `left:${o.x ?? (center ? 0 : C.pick(140, 100, 72))}px;top:${o.y ?? C.pick(160, 160, 300)}px;${center ? `width:${W}px;` : ''}display:flex;flex-direction:column;align-items:${center ? 'center' : 'flex-start'};gap:${f1(size * 0.2)}px` }, parent));
    const tags = [];
    lines.forEach((ln, i) => {
      const row = el('div', { style: `display:flex;gap:${f1(size * 0.14)}px` }, root);
      ln.forEach((w, j) => {
        const s = `${seed}-${i}-${j}-${w}`, rr = rng(s), rot = (rr() - 0.5) * 9, dy = (rr() - 0.5) * 14;
        const tg = reg(el('div', { style: tagCss(hot.includes(w), size, font) }, row, ''), { r: rot, y: dy });
        tg.textContent = w;
        tags.push({ el: tg, rot, dy, s, i: tags.length });
      });
    });
    return {
      el: root, tags,
      run(t) {
        const out = o.out != null ? backIn(1.6)(clamp((t - bt(o.out) + 7 / F) / (7 / F))) : 0;
        put(root, { y: -out * 640 * (H / 1920), r: out * -4, hide: out >= 1 });
        const boil = Math.floor(t * F / 3);
        for (const g of tags) {
          const t0 = o.at != null ? bt(o.at) + C.stagger(g.i, o.stagger ?? 0.06) : -1;
          const u = clamp((t - t0) / 0.2), sq = t >= t0 + 0.2 ? 0.08 * Math.exp(-(t - t0 - 0.2) / 0.04) : 0;
          put(g.el, { hide: t < t0, s: 1 + 0.35 * (1 - u * u), sx: 1 + sq, sy: 1 - sq, r: g.rot + (r01(g.s, boil) - 0.5) * 1.4, y: g.dy });
        }
      },
    };
  }
  function tapeBanner(parent, text, o = {}) {
    const size = o.size ?? C.pick(56, 54, 62), w = o.w ?? W * C.pick(0.62, 0.8, 0.88), seed = o.seed ?? 'banner', rr = rng(seed);
    const root = reg(el('div', { class: 'abs', style: `left:${f1(o.x ?? (W - w) / 2)}px;top:${f1(o.y ?? H * C.pick(0.1, 0.12, 0.14))}px;width:${f1(w)}px;transform-origin:50% 50%` }, parent), { r: -1 + (rr() - 0.5) * 0.8 });
    el('div', { style: `background:${CREAM};padding:${f1(size * 0.48)}px ${f1(size * 0.58)}px ${f1(size * 0.52)}px;text-align:center;font-family:${o.font || "'Display', 'UI', sans-serif"};font-size:${size}px;line-height:1.05;color:${INK};letter-spacing:-0.01em;text-transform:${o.upper === false ? 'none' : 'uppercase'};white-space:nowrap;filter:url(#pc-torn) drop-shadow(2px 6px 8px rgba(0,0,0,0.38))` }, root).textContent = text;
    for (const side of ['left:-34px;transform:rotate(-35deg)', 'right:-34px;transform:rotate(35deg)']) el('div', { style: `position:absolute;top:-16px;width:124px;height:46px;background:${TAPE};opacity:.8;filter:url(#pc-torn);${side}` }, root);
    const base = root._base.r;
    return {
      el: root,
      run(t) {
        const t0 = bt(o.at ?? 0), s = C.sp(t, o.at ?? 0, 'snappy'), step = Math.floor(t * F / 2);
        put(root, { hide: t < t0, s: 0.94 + 0.06 * s, x: (r01(`${seed}x`, step) - 0.5) * 3, y: (r01(`${seed}y`, step) - 0.5) * 3, r: base + (r01(`${seed}r`, step) - 0.5) * 0.4 });
      },
    };
  }
  function wordTags(parent, words, o = {}) {
    const size = o.size ?? C.pick(64, 62, 70), max = o.max ?? 3, seed = o.seed ?? 'tags', font = o.font || "'Display', 'UI', sans-serif";
    const W2 = words.map(([m, text]) => ({ t: bt(m), text: String(text).trim() }));
    const pages = []; let cur = [];
    W2.forEach((w, i) => {
      cur.push(w);
      const next = W2[i + 1], punct = /[.,!?:;…]$/.test(w.text), gap = next ? next.t - w.t > 0.9 : true;
      if (cur.length >= max || punct || gap) { pages.push({ words: cur, t0: cur[0].t, t1: next ? next.t : w.t + 0.8 }); cur = []; }
    });
    const ww = o.w ?? W - 2 * C.pick(140, 80, 60);
    const root = el('div', { class: 'abs', style: `left:${f1(o.x ?? (W - ww) / 2)}px;top:${f1(o.y ?? H * C.pick(0.74, 0.72, 0.66))}px;width:${f1(ww)}px;z-index:${o.z ?? 55}` }, parent);
    pages.forEach((p) => {
      p.el = reg(el('div', { style: `position:absolute;left:0;top:0;width:${f1(ww)}px;display:flex;justify-content:center;flex-wrap:wrap;gap:12px` }, root), { hide: true });
      p.tags = p.words.map((w) => {
        const key = `${seed}${w.t.toFixed(3)}${w.text}`, rr = rng(key);
        const e = reg(el('div', { style: tagCss(false, size, font).replace(/filter:[^;]*$/, 'filter:url(#pc-torn) drop-shadow(2px 5px 6px rgba(0,0,0,0.38))') }, p.el), { hide: true });
        e.textContent = w.text.replace(/[.,:…]+$/, '');
        return { e, t: w.t, rot: (rr() - 0.5) * 10, dy: (rr() - 0.5) * 12, ph: rr() * 40 };
      });
    });
    return {
      el: root, pages,
      run(t) {
        const ft = C.frameTime ?? t, p = pages.find((q) => ft >= q.t0 - 1 / F && ft < q.t1);
        if (!p) return;
        put(p.el, { hide: false });
        for (const g of p.tags) {
          if (ft < g.t - 1 / F) continue;
          const s = Motion.step(t - (g.t - 1 / F), 'snappy');
          put(g.e, { hide: false, r: g.rot, y: g.dy + (1 - s) * -10 + Math.sin((t * F + g.ph) / 9) * 1.2, s: 0.6 + 0.4 * s });
        }
      },
    };
  }
  // ---- marker strokes: a filled ribbon around the centre line, revealed along its length; canvas, redrawn whole every frame
  const MARK = '#DE3B2D', MARK_DARK = '#8A1A12';
  function marker(parent, kind, o = {}) {
    const seed = o.seed ?? kind, rr = rng(seed), color = o.color || MARK, width = (o.width ?? (kind === 'underline' ? 11 : 13)) * Math.max(K, 0.8);
    const ph = Array.from({ length: 24 }, () => rr() * 6.28);
    let pi = 0; const wobF = () => { const a = ph[pi++ % 24], b = ph[pi++ % 24], c = ph[pi++ % 24]; return (t) => Math.sin(t * 11 + a) * 0.5 + Math.sin(t * 23 + b) * 0.3 + Math.sin(t * 41 + c) * 0.2; };
    const strokes = [];   // [{ pts, width, from, to }] — from/to: the share of the drawing time
    if (kind === 'circle') {
      const { x, y, w, h } = o, loops = o.loops ?? 1.15, N = Math.ceil(80 * loops), th0 = -2.5 + (rr() - 0.5) * 0.7, spiral = width * 3.3;
      const wx = wobF(), wy = wobF(), wcx = wobF(), wcy = wobF();
      strokes.push({ pts: Array.from({ length: N + 1 }, (_, i) => { const k = i / N, th = th0 + k * loops * Math.PI * 2, g = -spiral / 2 + k * spiral; const rx = w / 2 + g + wx(k) * w * 0.018, ry = h / 2 + g + wy(k) * h * 0.03; return [x + rx * Math.cos(th) + wcx(k) * 3, y + ry * Math.sin(th) + wcy(k) * 3]; }), width, from: 0, to: 1 });
    } else if (kind === 'underline') {
      const { x, y, w } = o, slope = (rr() - 0.5) * 14, line = (yy, dir, wb) => Array.from({ length: 40 }, (_, i) => { const k = i / 39, u = dir === 1 ? k : 1 - k; return [x + w * u, yy + slope * u + wb(k) * 3.2]; });
      if (o.double) { strokes.push({ pts: line(y, 1, wobF()), width, from: 0, to: 0.55 }); strokes.push({ pts: line(y + width * 1.9, -1, wobF()), width: width * 0.9, from: 0.55, to: 1 }); }
      else strokes.push({ pts: line(y, 1, wobF()), width, from: 0, to: 1 });
    } else if (kind === 'arrow') {
      const { x, y, tx, ty } = o, bend = o.bend ?? 0.14, dx = tx - x, dy = ty - y, len = Math.hypot(dx, dy), nx = -dy / len, ny = dx / len;
      const cx = (x + tx) / 2 + nx * len * bend, cy = (y + ty) / 2 + ny * len * bend, ws = wobF(), wt = wobF();
      strokes.push({ pts: Array.from({ length: 36 }, (_, i) => { const k = i / 35, a = (1 - k) ** 2, b = 2 * (1 - k) * k, c = k * k; return [a * x + b * cx + c * tx + ws(k) * 2.5, a * y + b * cy + c * ty + wt(k) * 2.5]; }), width, from: 0, to: 0.7 });
      const ang = Math.atan2(ty - cy, tx - cx), bl = Math.min(64 * Math.max(K, 0.8), len * 0.3);
      [[0.5, 0.7, 0.85], [-0.5, 0.85, 1]].forEach(([da, a0, a1]) => { const w1 = wobF(), w2 = wobF(); strokes.push({ pts: Array.from({ length: 12 }, (_, i) => { const k = i / 11, a = ang + Math.PI + da; return [tx + Math.cos(a) * bl * k + w1(k) * 1.5, ty + Math.sin(a) * bl * k + w2(k) * 1.5]; }), width: width * 0.92, from: a0, to: a1 }); });
    } else throw new Error(`PAPERCUT.marker: kind "${kind}" (circle | underline | arrow)`);
    for (const s of strokes) { s.ww = wobF(); s.caps = [0.7 + rr() * 0.7, 0.7 + rr() * 0.7]; s.L = [0]; for (let i = 1; i < s.pts.length; i++) s.L.push(s.L[i - 1] + Math.hypot(s.pts[i][0] - s.pts[i - 1][0], s.pts[i][1] - s.pts[i - 1][1])); s.edge = Array.from({ length: s.pts.length }, () => (rr() - 0.5)); }
    const all = strokes.flatMap((s) => s.pts), pad = width * 3 + 20, res = o.res ?? 1;
    const bx = Math.min(...all.map((p) => p[0])) - pad, by = Math.min(...all.map((p) => p[1])) - pad;
    const bw = Math.max(...all.map((p) => p[0])) - bx + pad, bh = Math.max(...all.map((p) => p[1])) - by + pad;
    const cv = el('canvas', { width: Math.ceil(bw * res), height: Math.ceil(bh * res), style: `position:absolute;left:${f1(bx)}px;top:${f1(by)}px;width:${f1(bw)}px;height:${f1(bh)}px;z-index:${o.z ?? 20};pointer-events:none` }, parent);
    const ctx = cv.getContext('2d'), DRAW = bez(0.35, 0, 0.5, 1), dur = o.dur ?? (kind === 'arrow' ? 12 : kind === 'circle' ? 10 : o.double ? 16 : 9) / F;
    const taper = (k) => Math.min(1, 0.32 + (k / 0.05) * 0.68, 0.4 + ((1 - k) / 0.07) * 0.6);
    const ribbon = (s, p, scale) => {
      const n = s.pts.length, Lend = s.L[n - 1] * p, P = [];
      for (let i = 0; i < n && s.L[i] <= Lend; i++) P.push([...s.pts[i], i / (n - 1), s.edge[i]]);
      const j = P.length; if (j < n && j > 0) { const a = s.pts[j - 1], b = s.pts[j], f = (Lend - s.L[j - 1]) / Math.max(1e-6, s.L[j] - s.L[j - 1]); P.push([lerp(a[0], b[0], f), lerp(a[1], b[1], f), (j - 1 + f) / (n - 1), s.edge[j]]); }
      if (P.length < 2) return null;
      const hw = (k, e) => (s.width / 2) * (0.8 + 0.2 * s.ww(k)) * taper(k) * scale * (o.bleed === false ? 1 : 1 + 0.12 * e);
      const Lp = [], Rp = [];
      P.forEach((q, i) => { const a = P[Math.max(0, i - 1)], b = P[Math.min(P.length - 1, i + 1)], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1, h = hw(q[2], q[3]); Lp.push([q[0] - dy / l * h, q[1] + dx / l * h]); Rp.push([q[0] + dy / l * h, q[1] - dx / l * h]); });
      const cap = (i, dir, c) => { const q = P[i], r = P[i + dir] || q, l = Math.hypot(q[0] - r[0], q[1] - r[1]) || 1, k = hw(q[2], q[3]) * c; return [q[0] + (q[0] - r[0]) / l * k, q[1] + (q[1] - r[1]) / l * k]; };
      return [...Lp, cap(P.length - 1, -1, s.caps[1]), ...Rp.reverse(), cap(0, 1, s.caps[0])];
    };
    const fill = (poly, col, a) => { ctx.globalAlpha = a; ctx.fillStyle = col; ctx.beginPath(); poly.forEach(([x, y], i) => (i ? ctx.lineTo(x - bx, y - by) : ctx.moveTo(x - bx, y - by))); ctx.closePath(); ctx.fill(); };
    const dot = (x, y, r, col, a) => { ctx.globalAlpha = a; ctx.fillStyle = col; ctx.beginPath(); ctx.arc(x - bx, y - by, r, 0, Math.PI * 2); ctx.fill(); };
    reg(cv);
    return {
      el: cv, end: bt(o.at ?? 0) + dur,
      run(t) {
        ctx.setTransform(res, 0, 0, res, 0, 0); ctx.clearRect(0, 0, bw, bh);
        const p = DRAW(clamp((t - bt(o.at ?? 0)) / dur));
        put(cv, { hide: p <= 0.001 });
        if (p <= 0.001) return;
        for (const s of strokes) {
          const q = clamp((p - s.from) / (s.to - s.from)); if (q <= 0.001) continue;
          const body = ribbon(s, q, 1); if (!body) continue;
          fill(body, color, 0.93);
          if (o.bleed !== false) {
            const core = ribbon(s, q, 0.5); if (core) fill(core, MARK_DARK, 0.3 * 0.93);
            const a = s.pts[0], hw0 = (s.width / 2) * taper(0.04);
            dot(a[0], a[1], hw0 * 1.5, MARK_DARK, 0.5 * 0.93);
            const pool = clamp((q - 0.96) / 0.04), z = s.pts[s.pts.length - 1];
            if (pool > 0) dot(z[0], z[1], (s.width / 2) * taper(0.97) * 1.6, MARK_DARK, 0.55 * pool * 0.93);
          }
        }
        ctx.globalAlpha = 1;
      },
    };
  }

  window.PAPERCUT = { ...kinds, cut, CUTS, filmWeave, lampFlicker, flickerAt, lensDirt, halftone, graphPaper, backdrop, BACKDROPS, tornTitle, tapeBanner, wordTags, marker };
})();
