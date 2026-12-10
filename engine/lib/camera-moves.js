// Camera moves for a DOM layer: punch-in, pull-back, rack focus, dolly zoom, crab, crane, dutch tilt, handheld, smear,
// time ramp, tilt-shift, POV mask. Classic script after core.js and lib/camera.js; adds to window.CAM. Pure functions of t:
// no timers, no rAF, no Math.random (seeded noise only), no state between frames.
// Ported from papercut-explainer kit/paper/camera.tsx (MIT, LICENSE-papercut-explainer; UPSTREAM.md). Upstream timings were
// frames at 30 fps; here they are seconds (frames / 30). Upstream drew on 1080 x 1920; here every default follows C.W, C.H.
//
// A move returns props for C.put() on a camera container (an .abs layer inside the scene, NOT the scene root: transitions
// in lib/papercut.js clip the root): { x, y, s, r, css: { transformOrigin: '0px 0px' }, filter? }. Moves compose with
// CAM.chain(inner, outer). `at` is a mark or a beat (C.bt); durations are seconds.
//
//   CAM.snapZoom(t, at, o)        punch-in to (x, y): 1 → to (1.25) in 0.13 s, relaxes to settle (1.17) by 0.6 s, a slow creep after.
//                                 o: x, y (frame centre), to, settle, shake px (0: RULES allow a shake on a physical hit only),
//                                 roll deg (0), smear (true: a blur while the scale moves fast), seed.
//   CAM.pullBack(t, at, o)        starts `from`x (2.8) tight on the detail (x, y) and eases out to the whole frame over dur (1.2 s).
//   CAM.rackFocus(t, at, o)       blur from → to px (0 → 16) over dur (0.47 s); back: a mark to return, or hold: s before returning.
//                                 Returns props for one plane; give the other plane the opposite pair. bleed: overscan the edge.
//   CAM.focusPulse(t, at, o)      the lens hunts on a still shot: soft and back over dur (0.6 s). For a number or a named prop landing.
//   CAM.dollyZoom(t, at, z, o)    props for the layer at depth z (0 backdrop … 0.45 subject … 1 foreground): the subject holds its
//                                 size, near layers swell, the backdrop shrinks. o: dur (1.2 s), strength 1.5 (< 1 reverses), grow,
//                                 focus 0.45, depth 1100, origin [x, y], cover (z <= 0.1: overscan so the edge never shows).
//   CAM.crab(t, stops, z, o)      a side-on track along a set wider than the frame: eases to each world x in `stops`, holds `hold`
//                                 (0.47 s), moves `move` (0.33 s); far layers travel less (parallax 0.5). o: at, focus, blur (true).
//   CAM.crane(t, at, z, o)        a vertical move through a tall set: mode 'drop' (descend `height` px) | 'rise' (climb and tilt up
//                                 `pitch` deg, 14). o: dur, height, parallax 0.35, focus, origin, blur.
//   CAM.dutch(t, at, o)           the frame rolls to deg (10) with a back-ease snap in 0.23 s, then judders on twos; scaled to cover.
//   CAM.handheld(t, o)            seeded drift (x, y, roll) and a faint breathing scale. o: amount px (6), roll deg (0.35), rate s (1.8),
//                                 settle (a mark: eases to a locked-off shot over 0.33 s), seed. Scaled so the edge never shows.
//   CAM.smear(t, move, o)         a filter for the speed of `move` (a function t → props): 'zoom' → blur(px), 'x' / 'y' → one-axis
//                                 SVG blur. o: kind ('auto'), k (1), max (12). The final render adds shutter blur anyway; smear is the
//                                 drawn, stylised streak that also shows on stills and drafts.
//   CAM.timeRamp(t, segs, o)      remaps the clock: segs = [{ until: mark, rate }], rate 0.2 slow-mo, 0 frozen, > 1 fast; 1 after the
//                                 last. Returns { t: inner clock (seconds, feed it to your run), rate, s, css } — a push-in and a
//                                 desaturate while slow. o: from (mark, where the inner clock starts = t), ease s (0.2), push 0.05.
//   CAM.tiltShift(parent, o)      build(): two backdrop-filter bands top and bottom so the set reads as a miniature. o: focus 0..1
//                                 (0.5), band (0.3), blur px (14), sat (1.15). Returns { els, run(t, k = 1) }.
//   CAM.povMask(parent, o)        build(): the shot seen through a keyhole, lens, binoculars or a phone viewfinder in a dark paper
//                                 surround with a rim and a reticle. o: kind, x, y, size, reticle, at (raise), sway, zoom, ink, rim.
//                                 Returns { run(t) → props for the content container }.
//   CAM.chain(a, b, …)            compose moves (a applied first): uniform scale and rotation commute, filters concatenate.
(() => {
  const { bt, clamp, lerp, ease, bez, mulberry32, noise1, el, reg, put, W, H } = C;
  const F = 30;                                    // upstream frame rate: frames / F = seconds
  const RAD = Math.PI / 180;
  const ORIGIN = { transformOrigin: '0px 0px' };
  const smooth = (x) => { const k = clamp(x); return k * k * (3 - 2 * k); };
  const backOut = (s) => (x) => 1 + (s + 1) * Math.pow(x - 1, 3) + s * Math.pow(x - 1, 2);
  const cover = (deg) => { const a = Math.abs(deg) * RAD, c = Math.cos(a), s = Math.sin(a); return Math.max(c + (H / W) * s, c + (W / H) * s); };
  // a rand() per (seed, slot): the same numbers for the same slot in any frame order
  const rnd = (seed, slot) => { const r = mulberry32((seed | 0) * 7919 + (slot | 0) * 104729 + 17); r(); return r() * 2 - 1; };

  // the transform (origin 0 0) that scales by s, rotates by r and puts the point (fx, fy) at (qx, qy)
  function about(fx, fy, s = 1, r = 0, qx = fx, qy = fy) {
    const c = Math.cos(r * RAD), si = Math.sin(r * RAD);
    return { x: qx - s * (c * fx - si * fy), y: qy - s * (si * fx + c * fy), s, r, css: { ...ORIGIN } };
  }
  const ID = { x: 0, y: 0, s: 1, r: 0 };
  function chain(...ms) {
    let o = { ...ID, css: { ...ORIGIN } }; const filters = [];
    for (const m of ms) {
      if (!m) continue;
      const s = m.s ?? 1, r = m.r ?? 0, c = Math.cos(r * RAD), si = Math.sin(r * RAD);
      o = { x: (m.x || 0) + s * (c * o.x - si * o.y), y: (m.y || 0) + s * (si * o.x + c * o.y), s: o.s * s, r: o.r + r, css: { ...o.css, ...(m.css || {}), ...ORIGIN } };
      if (m.filter) filters.push(m.filter);
    }
    if (filters.length) o.filter = filters.join(' ');
    return o;
  }

  // one-axis blur: an SVG filter per key, made once in a hidden <svg> outside the stage; stdDeviation set from t
  let DEFS = null;
  const BL = {};
  function dirBlur(key, ax, ay) {
    if (ax < 0.4 && ay < 0.4) return '';
    if (!DEFS) {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('width', '0'); svg.setAttribute('height', '0'); svg.style.cssText = 'position:absolute;width:0;height:0';
      DEFS = document.createElementNS(svg.namespaceURI, 'defs'); svg.appendChild(DEFS); document.body.appendChild(svg);
    }
    let b = BL[key];
    if (!b) {
      const f = document.createElementNS(DEFS.namespaceURI, 'filter');
      f.setAttribute('id', `camx-${key}`); f.setAttribute('x', '-5%'); f.setAttribute('y', '-5%'); f.setAttribute('width', '110%'); f.setAttribute('height', '110%');
      f.setAttribute('color-interpolation-filters', 'sRGB');
      const g = document.createElementNS(DEFS.namespaceURI, 'feGaussianBlur'); f.appendChild(g); DEFS.appendChild(f);
      b = BL[key] = { g, v: '' };
    }
    const v = `${ax.toFixed(1)} ${ay.toFixed(1)}`;
    if (b.v !== v) { b.g.setAttribute('stdDeviation', v); b.v = v; }
    return `url(#camx-${key})`;
  }

  // ------------------------------------------------------------------ snap zoom (punch-in)
  function snapAt(u, to, settle) {            // u in upstream frames since the hit
    if (u < 0) return 1;
    if (u <= 4) return lerp(1, to, ease.out(clamp(u / 4)));
    return to + (settle - to) * ease.out(clamp((u - 4) / 14)) + clamp((u - 18) / 72) * 0.015;
  }
  function snapZoom(t, at, o = {}) {
    const x = o.x ?? W / 2, y = o.y ?? H / 2, to = o.to ?? 1.25, settle = o.settle ?? 1.17, shake = o.shake ?? 0, roll = o.roll ?? 0, seed = o.seed ?? 3;
    const u = (t - bt(at)) * F, s = snapAt(u, to, settle), k = Math.max(0, u - 2.5);
    const amp = u < 2.5 ? 0 : shake * Math.exp(-k / 1.3);
    const n = (sd) => { const i = Math.floor(u), f = u - i; return lerp(rnd(sd, i), rnd(sd, i + 1), f); };
    const dx = amp ? amp * n(seed) : 0, dy = amp ? amp * 0.8 * n(seed + 1) : 0;
    const rr = u < 2.5 || !roll ? 0 : roll * Math.exp(-k / 2.6) * Math.sin(k * 1.9);
    const pull = (s - 1) * 0.3;                // the focal point drifts a little toward the middle of the frame
    const m = about(x, y, s, rr, x + (W / 2 - x) * pull + dx, y + (H / 2 - y) * pull + dy);
    if (o.smear !== false) {
      const speed = Math.abs(s - snapAt(u - 1, to, settle));
      if (speed > 0.008) m.filter = `blur(${Math.min(8, speed * 85).toFixed(2)}px)`;
    }
    return m;
  }

  // ------------------------------------------------------------------ pull-back reveal
  const PULL = bez(0.16, 0.84, 0.3, 1);
  function pullBack(t, at, o = {}) {
    const from = o.from ?? 2.8, dur = o.dur ?? 1.2, x = o.x ?? W / 2, y = o.y ?? H / 2;
    const sAt = (tt) => lerp(from, 1, PULL(clamp((tt - bt(at)) / dur)));
    // where the detail sits at the start: the middle, clamped so no edge of the set shows
    const t0x = Math.min(0, Math.max(W * (1 - from), W / 2 - from * x));
    const t0y = Math.min(0, Math.max(H * (1 - from), H * 0.46 - from * y));
    const s = sAt(t), u = (s - 1) / Math.max(0.001, from - 1);
    const m = { x: t0x * u, y: t0y * u, s, r: 0, css: { ...ORIGIN } };
    if (o.smear !== false) {
      const speed = Math.abs(s - sAt(t - 1 / F)) / 2;
      if (speed > 0.008) m.filter = `blur(${Math.min(8, speed * 85).toFixed(2)}px)`;
    }
    return m;
  }

  // ------------------------------------------------------------------ rack focus, focus pulse
  function rackFocus(t, at, o = {}) {
    const from = o.from ?? 0, to = o.to ?? 16, dur = o.dur ?? 14 / F, t0 = bt(at);
    let u = ease.inOut(clamp((t - t0) / dur));
    if (o.back != null || o.hold != null) {
      const rs = o.back != null ? bt(o.back) : t0 + dur + o.hold;
      u *= 1 - ease.inOut(clamp((t - rs) / dur));
    }
    const b = lerp(from, to, u), s = 1 + b * 0.0006 + (o.bleed ? b * 0.0045 : 0);
    const m = about(W / 2, H / 2, s);
    if (b > 0.05) m.filter = `blur(${b.toFixed(2)}px)`;
    return m;
  }
  const HUNT = [[0, 0], [4 / 18, 8], [8 / 18, 18], [13 / 18, 5], [1, 0]];
  const huntBlur = (k) => {
    for (let i = 1; i < HUNT.length; i++) if (k <= HUNT[i][0]) return 0.7 * lerp(HUNT[i - 1][1], HUNT[i][1], (k - HUNT[i - 1][0]) / (HUNT[i][0] - HUNT[i - 1][0]));
    return 0;
  };
  function focusPulse(t, at, o = {}) {
    const b = huntBlur(clamp((t - bt(at)) / (o.dur ?? 18 / F)));
    const m = about(W / 2, H / 2, 1 + b * 0.0045);
    if (b > 0.05) m.filter = `blur(${b.toFixed(2)}px)`;
    return m;
  }

  // ------------------------------------------------------------------ dolly zoom (per depth layer, 2D: a layer in perspective
  // moved along the axis is exactly a uniform scale about the perspective origin)
  const PERSP = 1600, DOLLY = bez(0.5, 0, 0.25, 1);
  function dollyZoom(t, at, z, o = {}) {
    const dur = o.dur ?? 1.2, strength = o.strength ?? 1.5, grow = o.grow ?? 0.04, focus = o.focus ?? 0.45, depth = o.depth ?? 1100;
    const [ox, oy] = o.origin || [W / 2, H * 0.57];
    const e = DOLLY(clamp((t - bt(at)) / dur));
    const Z = 1 + (strength - 1) * e, dolly = PERSP * (1 - 1 / Z), zoom = (1 + grow * e) / Z;
    const tz = (z - focus) * depth, comp = (PERSP - tz) / PERSP;
    let bleed = 1;
    if (o.cover ?? z <= 0.1) {
      const end = ((PERSP - tz) / Math.max(60, PERSP - tz - PERSP * (1 - 1 / strength))) * ((1 + grow) / strength);
      if (end < 1) bleed = 1.03 / end;           // overscan from the start for the shrink it will reach: the edge never shows
    }
    const d = Math.min(tz + dolly, PERSP - 60);
    return about(ox, oy, (PERSP / (PERSP - d)) * comp * zoom * bleed);
  }

  // ------------------------------------------------------------------ crab track and crane (per depth layer)
  const CRAB = bez(0.6, 0, 0.2, 1);
  function crab(t, stops, z = 0.45, o = {}) {
    const hold = o.hold ?? 14 / F, move = o.move ?? 10 / F, par = o.parallax ?? 0.5, focus = o.focus ?? 0.45, t0 = bt(o.at ?? 0);
    const side = (tt) => {
      const k = Math.max(0, tt - t0), period = hold + move, i = Math.min(stops.length - 1, Math.floor(k / period));
      if (i >= stops.length - 1) return stops[stops.length - 1] - W / 2;
      const u = CRAB(clamp((k - i * period - hold) / move));
      return lerp(stops[i], stops[i + 1], u) - W / 2;   // each stop puts its item on the frame's centre line
    };
    const trav = 1 + (z - focus) * par;
    const m = { x: -side(t) * trav, y: 0, s: 1, r: 0, css: { ...ORIGIN } };
    if (o.blur !== false) {
      const f = dirBlur(o.key || `crab${Math.round(z * 100)}`, Math.min(18, Math.abs(side(t) - side(t - 1 / F)) * trav * 0.13), 0);
      if (f) m.filter = f;
    }
    return m;
  }
  const CRANE = bez(0.45, 0, 0.2, 1);
  function crane(t, at, z = 0.45, o = {}) {
    const dur = o.dur ?? 1.6, height = o.height ?? H, mode = o.mode || 'drop', par = o.parallax ?? 0.35, focus = o.focus ?? 0.45;
    const [ox, oy] = o.origin || [W / 2, H * 0.52];
    const e = (tt) => CRANE(clamp((tt - bt(at)) / dur));
    const lift = (tt) => (mode === 'drop' ? height * e(tt) : height * (1 - e(tt)));
    const trav = 1 + (z - focus) * par;
    // a rise tilts up: foreshortening only (2D), a layer squashes toward the pivot line by cos(pitch)
    const tilt = mode === 'rise' ? (o.pitch ?? 14) * e(t) : 0;
    const sy = Math.cos(tilt * RAD);
    const m = { x: 0, y: -lift(t) * trav * sy + oy * (1 - sy), s: 1, sy, r: 0, css: { ...ORIGIN } };
    if (o.blur !== false) {
      const f = dirBlur(o.key || `crane${Math.round(z * 100)}`, 0, Math.min(20, Math.abs(lift(t) - lift(t - 1 / F)) * trav * 0.1));
      if (f) m.filter = f;
    }
    void ox;
    return m;
  }

  // ------------------------------------------------------------------ dutch tilt, handheld
  const DUTCH = backOut(2.2);
  function dutch(t, at, o = {}) {
    const deg = o.deg ?? 10, judder = o.judder ?? 1, seed = o.seed ?? 5, t0 = bt(at);
    const k = t < t0 ? 0 : DUTCH(clamp((t - t0) / (7 / F)));
    const live = clamp(k), step = Math.floor(t * F / 2);
    const j = rnd(seed, step) * judder, j2 = rnd(seed + 1, step) * judder, j3 = rnd(seed + 2, step) * judder;
    const c = cover(Math.abs(deg) + 1.2 * judder);
    return about(W / 2, H / 2, 1 + (c - 1) * live, deg * k + j * 0.9 * live, W / 2 + j2 * 6 * live, H / 2 + j3 * 5 * live);
  }
  function handheld(t, o = {}) {
    const amount = o.amount ?? 6, roll = o.roll ?? 0.35, rate = o.rate ?? 54 / F, seed = o.seed ?? 9;
    const k = o.settle == null ? 1 : 1 - ease.inOut(clamp((t - bt(o.settle)) / (10 / F)));
    const N = (handheld._n ||= {})[seed] ||= [0, 1, 2, 3].map((i) => noise1(seed * 31 + i));
    // seeded value noise in three octaves (≈ the upstream multi-sine drift, but not periodic)
    const w = (n) => (0.6 * n(t / rate * 2) + 0.3 * n(t / (rate * 0.47) * 2 + 37) + 0.15 * n(t / (rate * 0.23) * 2 + 91)) / 1.05;
    const dx = amount * w(N[0]) * k, dy = amount * 0.8 * w(N[1]) * k, dr = roll * w(N[2]) * k;
    const breathe = 0.004 * N[3](t / (rate * 1.6) * 2) * k;
    const need = Math.max(1.012, cover(roll) + (2 * amount) / Math.min(W, H) + 0.004);
    return about(W / 2, H / 2, 1 + (need - 1) * k + breathe, dr, W / 2 + dx, H / 2 + dy);
  }

  // ------------------------------------------------------------------ smear
  function smear(t, move, o = {}) {
    const a = move(t - 1 / F), b = move(t), k = o.k ?? 1, max = o.max ?? 12;
    const zs = Math.abs(Math.log((b.s ?? 1) / (a.s ?? 1))), dx = Math.abs((b.x || 0) - (a.x || 0)), dy = Math.abs((b.y || 0) - (a.y || 0));
    const kind = o.kind && o.kind !== 'auto' ? o.kind : zs * 600 > Math.max(dx, dy) ? 'zoom' : dx >= dy ? 'x' : 'y';
    if (kind === 'zoom') { const px = Math.min(max, zs * 85 * k); return px > 0.3 ? `blur(${px.toFixed(2)}px)` : ''; }
    return dirBlur(o.key || 'smear', kind === 'x' ? Math.min(max, dx * 0.13 * k) : 0, kind === 'y' ? Math.min(max, dy * 0.13 * k) : 0);
  }

  // ------------------------------------------------------------------ time ramp
  function timeRamp(t, segs, o = {}) {
    const E = o.ease ?? 6 / F, push = o.push ?? 0.05, t0 = bt(o.from ?? 0);
    const U = segs.map((s) => ({ at: bt(s.until), rate: s.rate }));
    const rateAt = (x) => {
      let r = U[0]?.rate ?? 1;
      for (let j = 0; j < U.length; j++) r += ((U[j + 1]?.rate ?? 1) - U[j].rate) * smooth((x - U[j].at) / E + 0.5);
      return r;
    };
    // the inner clock: a fixed-step integral from the start, so it is the same number for t in any frame order
    const dt = 1 / 240; let g = t0;
    for (let x = t0; x < t; x += dt) g += rateAt(x + Math.min(dt, t - x) / 2) * Math.min(dt, t - x);
    const r = rateAt(t), slow = clamp(1 - r), m = about(W / 2, H * 0.55, 1 + push * slow);
    if (slow > 0.05) m.filter = `saturate(${(1 - 0.25 * slow).toFixed(3)})`;
    return { ...m, t: Math.max(t0, g), rate: r };
  }

  // ------------------------------------------------------------------ tilt-shift (backdrop-filter bands, no copies of the scene)
  function tiltShift(parent, o = {}) {
    const focus = o.focus ?? 0.5, band = o.band ?? 0.3, blur = o.blur ?? 14, sat = o.sat ?? 1.15, z = o.z ?? 30;
    const pct = (v) => `${(clamp(v) * 100).toFixed(1)}%`, lo = focus - band / 2, hi = focus + band / 2;
    const mask = (soft, edge) => `linear-gradient(to bottom, #000 0%, #000 ${pct(lo - edge)}, transparent ${pct(lo + soft)}, transparent ${pct(hi - soft)}, #000 ${pct(hi + edge)}, #000 100%)`;
    const mk = (b, m) => reg(el('div', { class: 'abs', 'data-camx': 'tiltshift', style: `width:${W}px;height:${H}px;z-index:${z};pointer-events:none;-webkit-mask-image:${m};mask-image:${m}` }, parent), { o: 0, b });
    const els = [mk(blur * 0.45, mask(0.03, 0.14)), mk(blur, mask(0, 0.07))];
    return {
      els,
      run(t, k = 1) {
        for (const e of els) {
          if (k <= 0.001) { put(e, { hide: true }); continue; }
          const v = `blur(${(e._base.b * k).toFixed(2)}px) saturate(${lerp(1, sat, k).toFixed(3)})`;
          put(e, { o: 1, css: { backdropFilter: v, webkitBackdropFilter: v } });
        }
      },
    };
  }

  // ------------------------------------------------------------------ POV mask
  const circleD = (cx, cy, r) => `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;
  const keyholeD = (x, y, s) => {
    const r = 200 * s, cy = y - 110 * s, a = 66 * s, yi = cy + Math.sqrt(r * r - a * a), yb = yi + 560 * s;
    return `M${x - a} ${yi}A${r} ${r} 0 1 1 ${x + a} ${yi}L${x + 170 * s} ${yb}L${x - 170 * s} ${yb}Z`;
  };
  const binoD = (x, y, s) => {
    const r = 320 * s, d = 205 * s, h = Math.sqrt(r * r - d * d);
    return `M${x} ${y - h}A${r} ${r} 0 1 0 ${x} ${y + h}A${r} ${r} 0 1 0 ${x} ${y - h}Z`;
  };
  const roundRectD = (x, y, w, h, r) =>
    `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`;
  const FRAME = `M-4000 -4000H${W + 4000}V${H + 4000}H-4000Z`;
  const fx = (d) => d.replace(/-?\d+\.\d{3,}/g, (n) => (+n).toFixed(1));
  function povMask(parent, o = {}) {
    const kind = o.kind || 'binoculars', X = o.x ?? W / 2, Y = o.y ?? H / 2, size = o.size ?? C.pick(0.72, 0.7, 1), at = o.at ?? 0;
    const sway = o.sway ?? 1, zoom = o.zoom ?? 1.12, ink = o.ink || '#15131B', z = o.z ?? 30;
    const rimC = o.rim || (kind === 'keyhole' || kind === 'lens' ? '#C89B4A' : '#2B2833');
    const box = `width:${W}px;height:${H}px;pointer-events:none`;
    const wrapR = el('div', { class: 'abs', style: `${box};z-index:${z};filter:drop-shadow(0px 5px 7px rgba(0,0,0,0.55))` }, parent);
    const rim = reg(el('div', { class: 'abs', style: `${box};background:${rimC}` }, wrapR));
    const wrapS = el('div', { class: 'abs', style: `${box};z-index:${z + 1};filter:drop-shadow(0px 7px 12px rgba(0,0,0,0.6))` }, parent);
    const sur = reg(el('div', { class: 'abs', style: `${box};background:${ink}` }, wrapS));
    const ret = o.reticle === false ? null : reg(el('div', { class: 'abs', style: `${box};z-index:${z + 2}` }, parent));
    const c = kind === 'phone' ? '#F5C542' : '#E8DFD3', bar = 'position:absolute;border-radius:2px;opacity:0.9;box-shadow:1px 2px 3px rgba(0,0,0,.35);background:' + c;
    const arms = ret ? (kind === 'phone' ? [0, 1, 2, 3] : [0, 1, 2, 3, 4]).map(() => el('div', { style: bar }, ret)) : [];
    const shapes = (cx, cy, s) => {
      if (kind === 'keyhole') return [keyholeD(cx, cy, s), keyholeD(cx, cy, s * 1.16)];
      if (kind === 'lens') return [circleD(cx, cy, 360 * s), circleD(cx, cy, 384 * s)];
      if (kind === 'binoculars') return [binoD(cx, cy, s), binoD(cx, cy, s * 1.06)];
      return [roundRectD(cx - 430 * s, cy - 640 * s, 860 * s, 1280 * s, 64 * s), roundRectD(cx - 430 * s - 16, cy - 640 * s - 16, 860 * s + 32, 1280 * s + 32, 76 * s)];
    };
    return {
      run(t) {
        const f = (t - bt(at)) * F;
        const k = lerp(2.4, 1, ease.out(clamp(f / 10)));           // raising it: the hole shrinks onto the view
        const s = size * k, on = k > 1.05 ? 0 : 1;
        const sx = Math.sin(t * F / 11) * 9 * sway * on, sy = Math.cos(t * F / 13) * 7 * sway * on, cx = X + sx, cy = Y + sy;
        const [inner, outer] = shapes(cx, cy, s);
        put(rim, { clip: `path(evenodd, "${fx(outer + inner)}")` });
        put(sur, { clip: `path(evenodd, "${fx(FRAME + outer)}")` });
        if (ret) {
          const L = 110 * s, g = 34 * s, th = 6, b = 130 * s;
          const R = kind === 'phone'
            ? [[cx - b, cy - b, 2 * b, th], [cx - b, cy + b - th, 2 * b, th], [cx - b, cy - b, th, 2 * b], [cx + b - th, cy - b, th, 2 * b]]
            : [[cx - g - L, cy - th / 2, L, th], [cx + g, cy - th / 2, L, th], [cx - th / 2, cy - g - L, th, L], [cx - th / 2, cy + g, th, L], [cx - 5, cy - 5, 10, 10]];
          R.forEach(([x, y, w, h], i) => put(arms[i], { css: { left: `${x.toFixed(1)}px`, top: `${y.toFixed(1)}px`, width: `${w.toFixed(1)}px`, height: `${h.toFixed(1)}px`, borderRadius: i === 4 ? '50%' : '2px' } }));
        }
        return about(X, Y, lerp(zoom, 1, clamp((k - 1) / 1.4)), 0, X - sx * 0.7, Y - sy * 0.7);
      },
    };
  }

  Object.assign(window.CAM, { about, chain, snapZoom, pullBack, rackFocus, focusPulse, dollyZoom, crab, crane, dutch, handheld, smear, timeRamp, tiltShift, povMask, dirBlur });
})();
