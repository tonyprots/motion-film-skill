// Motion-reel engine. The film is a pure function of time: window.seek(t) paints frame t.
//
// Frame lifecycle:  begin() → every live scene's run() calls put(el, props) → commit() → after() hooks → commit()
// Every animated element is registered once with reg(el, base). On every frame commit() writes base ⊕ this
// frame's overrides to every registered element that can be seen: scene roots, elements outside scenes, and elements
// of live scenes. A dead scene's root is hidden, so its children are skipped; when the scene comes back, its children
// get their full state again. No state survives between frames and any frame can be painted in any order. No timers, no CSS transitions, no Math.random; seeded noise only (mulberry32).
//
// Loads after lib/motion.js and film/data.js (window.TL timeline, window.BEATS grid, window.VO phrases).
(() => {
  const TL = window.TL || {}, BEATS = window.BEATS || {};
  const qs = new URLSearchParams(location.search);
  const FORMATS = { '16x9': [1920, 1080], '1x1': [1080, 1080], '4x5': [1080, 1350], '9x16': [1080, 1920] };
  const FMT = qs.get('fmt') || (TL.formats || ['16x9'])[0];
  // styleframe variants (SKILL.md step 7): ?variant= from render.mjs --frames, otherwise the pick in timeline "variant"
  const VARIANT = qs.get('variant') || TL.variant || 'a';
  const [W, H] = FORMATS[FMT];
  const FPS = TL.fps || 60, DUR = TL.duration || 15;
  const { step, track } = window.Motion;
  window.Motion.configure(TL.motion);   // motion tokens: roles and brand presets (lib/motion.js)

  // ------------------------------------------------------------------ time (beats are the unit)
  // bt(n): beat n → seconds on the MEASURED grid (beats.json), linear between measured beats,
  // extrapolated with the period outside it. Marks in timeline.json are beats; mark names work anywhere a beat does.
  const GRID = BEATS.beats && BEATS.beats.length > 1 ? BEATS.beats : null;
  const PERIOD = BEATS.beat || 60 / (TL.bpm || 120);
  const B0 = GRID ? GRID[0] : (BEATS.offset || 0);
  const beatOf = (m) => (typeof m === 'string' ? (TL.marks && m in TL.marks ? TL.marks[m] : err(`unknown mark "${m}"`)) : m);
  function err(m) { throw new Error(m); }
  function bt(x) {
    const n = beatOf(x);
    if (!GRID) return B0 + n * PERIOD;
    if (n <= 0) return GRID[0] + n * PERIOD;
    const i = Math.floor(n), L = GRID.length;
    if (i >= L - 1) return GRID[L - 1] + (n - (L - 1)) * PERIOD;
    return GRID[i] + (n - i) * (GRID[i + 1] - GRID[i]);
  }
  function beatAt(t) {
    if (!GRID || t <= GRID[0]) return (t - B0) / PERIOD;
    const L = GRID.length;
    if (t >= GRID[L - 1]) return L - 1 + (t - GRID[L - 1]) / PERIOD;
    let lo = 0, hi = L - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (GRID[m] <= t) lo = m; else hi = m; }
    return lo + (t - GRID[lo]) / (GRID[lo + 1] - GRID[lo]);
  }
  // Visual hits lead the beat so they READ on it (audio stays on the grid). A masked word only becomes visible part-way
  // through its spring, so the lead is the larger of 3 frames and the time the preset needs to cover half its travel.
  const LEAD = 3 / FPS;
  const halfCache = {};
  function leadFor(preset = 'snappy') {
    const key = typeof preset === 'string' ? preset : JSON.stringify(preset);
    if (!(key in halfCache)) { let tau = 0; while (step(tau, preset) < 0.5 && tau < 2) tau += 0.001; halfCache[key] = tau; }
    return Math.max(LEAD, halfCache[key]);
  }

  // ------------------------------------------------------------------ math
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const lerp = (a, b, x) => a + (b - a) * x;
  const seg = (t, b0, b1) => clamp((t - bt(b0)) / (bt(b1) - bt(b0)));   // linear 0→1 across beats (typing, scrolls, slow pushes)
  const ease = {
    inOut: (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2),
    out: (x) => 1 - Math.pow(1 - x, 3),
    expoOut: (x) => (x >= 1 ? 1 : 1 - Math.pow(2, -10 * x)),
    expoIn: (x) => (x <= 0 ? 0 : Math.pow(2, 10 * x - 10)),
  };
  // Cubic-bezier as an easing x → y (CSS cubic-bezier, AE speed graph, Blender handles: the same four numbers).
  // Newton on x(u), bisection fallback. Curves by name: CURVES below (reference/RULES.md, curves by name).
  function bez(x1, y1, x2, y2) {
    const B = (a, b, u) => 3 * a * u * (1 - u) * (1 - u) + 3 * b * u * u * (1 - u) + u * u * u;
    const dB = (a, b, u) => 3 * a * (1 - u) * (1 - u) + 6 * (b - a) * u * (1 - u) + 3 * (1 - b) * u * u;
    return (x) => {
      if (x <= 0) return 0;
      if (x >= 1) return 1;
      let u = x;
      for (let k = 0; k < 8; k++) {
        const d = dB(x1, x2, u);
        if (Math.abs(d) < 1e-6) break;
        const nu = u - (B(x1, x2, u) - x) / d;
        if (nu < 0 || nu > 1) break;
        u = nu;
      }
      if (Math.abs(B(x1, x2, u) - x) > 1e-5) {
        let lo = 0, hi = 1;
        for (let k = 0; k < 40; k++) { u = (lo + hi) / 2; if (B(x1, x2, u) < x) lo = u; else hi = u; }
      }
      return B(y1, y2, u);
    };
  }
  // kit.* — motion-kit (hughminhphan/motion-kit, MIT, LICENSE-motion-kit); m3.* — Material 3; carbon.* — IBM Carbon.
  const CURVES = {
    'kit.land': [0.1, 0.75, 0.15, 1], 'kit.heavy': [0.75, 0, 0.18, 1], 'kit.whip': [0.85, 0, 0.15, 1],
    'kit.reveal': [0.22, 1, 0.36, 1], 'kit.leave': [0.55, 0, 0.9, 0.35], 'kit.wind': [0.45, 0, 0.55, 1],
    'kit.drift': [0.4, 0, 0.6, 1],
    'm3.standard': [0.2, 0, 0, 1], 'm3.emphasizedDecelerate': [0.05, 0.7, 0.1, 1], 'm3.emphasizedAccelerate': [0.3, 0, 0.8, 0.15],
    'carbon.productive.entrance': [0, 0, 0.38, 0.9], 'carbon.productive.exit': [0.2, 0, 1, 0.9],
    'carbon.expressive.entrance': [0, 0, 0.3, 1], 'carbon.expressive.exit': [0.4, 0.14, 1, 1],
  };
  const curveCache = {};
  const curve = (name) => curveCache[name] ||= (CURVES[name] ? bez(...CURVES[name]) : err(`unknown curve "${name}" (${Object.keys(CURVES)})`));
  ease.leave = curve('kit.leave');   // exits: accelerate out, never settle

  // springs released on beats (lib/motion.js). presets: snappy | default | heavy   (playful: mascots only)
  // or roles: enter | exit | ui | text | accent | hero | camera — retuned per film in timeline.json "motion"
  // Cascade = a lead and its reactions, not an even line: offsets in steps 0, 0.8, 1.8, 3, 4.4, 6, then +1.6 a step
  // (motion-kit's 0/4/9/15/22/30 frames scaled to the step). An even line reads as a loop, not a chain of causes.
  // timeline.json "motion": {"cascade": "even"} restores i·s where mechanical rhythm is the point (riso, on twos).
  const REACT = [0, 0.8, 1.8, 3, 4.4, 6];
  const react = (i, s = 1) => s * (i < REACT.length ? REACT[i] : REACT[REACT.length - 1] + 1.6 * (i - REACT.length + 1));
  const stagger = (i, s = (TL.motion && TL.motion.stagger) ?? 0.05) =>
    (TL.motion && TL.motion.cascade === 'even' ? i * s : react(i, s));   // seconds; ≤ 8 a wave, wave ≤ 0.6 s
  // Duration from distance and weight, not habit (motion-kit dur: (9 + 1.15·√px)·weight frames at 60 fps): a chip and a
  // full-screen panel must not take the same time. Returns the preset with its response scaled against a 300 px move,
  // so springs keep their character. weight 0.7 light, 1 normal, 1.35 heavy. C.sp(t, b, C.byDist(900, 'enter')).
  const DIST_REF = 9 + 1.15 * Math.sqrt(300);
  function byDist(px, preset = 'default', weight = 1) {
    const p = window.Motion.resolve(preset), k = ((9 + 1.15 * Math.sqrt(Math.abs(px))) / DIST_REF) * weight;
    return { ...p, response: p.response * k, ...(p.soft ? { soft: p.soft * k } : {}) };
  }
  const sp = (t, beat, preset = 'default') => step(t - bt(beat), preset);
  const spHit = (t, beat, preset = 'snappy', lead = leadFor(preset)) => step(t - (bt(beat) - lead), preset);   // reads ON the beat
  // keys: [[beat, value, preset?], ...]; first key = initial value. Retargets keep velocity (superposition).
  const trk = (t, keys, preset = 'default') => track(t, keys.map(([b, v, p]) => [bt(b), v, p]), preset);
  function trkObj(t, keys, preset = 'default') {
    const out = {};
    for (const k of Object.keys(keys[0][1])) out[k] = trk(t, keys.map(([b, v, p]) => [b, v[k] ?? keys[0][1][k], p]), preset);
    return out;
  }
  // Physics as a function of t (lib/motion.js sim): dominoes, a falling stack, a swarm. from = a beat or mark (default 0).
  //   const fall = C.sim({ from: 'drop', init: () => ({ y: 3, v: 0 }), tick: (s, dt) => { s.v -= 9.8 * dt; s.y += s.v * dt; } });
  //   fall.at(t).y        — any frame, any order, any worker: replayed from a checkpoint, never carried between frames
  // events(t1 = DUR) → [{ t, name, ... }] from tick's emit(): print them (C.simEvents()) and put the sound cues there.
  const SIMS = [];
  function sim(o) {
    const from = o.from == null ? 0 : bt(o.from);
    const S = window.Motion.sim({ ...o, from });
    const api = { at: S.at, raw: S.raw, events: (t1 = DUR) => S.events(t1), get steps() { return S.steps; }, name: o.name || `sim${SIMS.length + 1}` };
    SIMS.push(api);
    return api;
  }
  const simEvents = () => SIMS.flatMap((S) => S.events().map((e) => ({ sim: S.name, ...e })));
  // A smooth path through beat-timed keys, C¹, through every key, at rest at both ends (lib/motion.js path):
  //   const cam = C.path(t, [['fly', { x: 0, y: 2, z: 12 }], ['tower', { x: 3, y: 9, z: 6 }], ['top', { x: 0, y: 40, z: 3 }]]);
  // A camera flight is a path, not a chain of springs: springs settle on each key, a path flows through it.
  const path = (t, keys, o) => window.Motion.path(t, keys.map(([b, v]) => [bt(b), v]), o);
  // A frame of the film itself as an image (render.mjs renders timeline.json "plates" before every frame render):
  // the source of a material transition — the outgoing shot tears, folds or falls as a sheet (lib/gl.js materialCut).
  const plate = (name) => `assets/plates/${name}_${FMT}.png`;
  // 1 inside [b0, b1) with spring edges
  const win = (t, b0, b1, pin = 'snappy', pout = 'snappy') => sp(t, b0, pin) - (b1 == null ? 0 : sp(t, b1, pout));

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  // smooth seeded 1D noise in [-1, 1] (drift, micro camera moves)
  function noise1(seed) {
    const r = mulberry32(seed), v = Array.from({ length: 256 }, () => r() * 2 - 1);
    return (x) => { const i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f); return lerp(v[i & 255], v[(i + 1) & 255], u); };
  }
  // pick a value per format: pick(wide, square, tall)  (4x5 uses square)
  const pick = (a, b = a, c = b) => (FMT === '16x9' ? a : FMT === '9x16' ? c : b);

  // ------------------------------------------------------------------ DOM registry
  const stage = document.getElementById('stage');
  stage.style.width = W + 'px'; stage.style.height = H + 'px';
  const REG = [];
  let OVER = new Map(), LIVE = null;   // LIVE: roots of the scenes painted this frame (null = commit everything)
  function el(tag, attrs = {}, parent = null, html = '') {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'style') e.style.cssText = v; else if (k === 'class') e.className = v; else e.setAttribute(k, v);
    }
    if (html) e.innerHTML = html;
    if (parent) parent.appendChild(e);
    return e;
  }
  // anchor(el, target, where, {gap, inset}): place a label, chip, badge or stamp by its OBJECT, not by box coordinates — the
  // reason labels ended up glued to the left edge and stamps landed mid-word. Both must share the offset parent (build()
  // time, layout coordinates). where: 'below' | 'above' (centred on the target, gap px away), 'left' | 'right' (vertically
  // centred), 'tl' | 'tr' | 'bl' | 'br' (the label's centre sits on that corner, moved `inset` px inwards), 'center'.
  // A zero-size holder at the anchor point centres the element whatever its final width (fonts may still be loading), so
  // put() keeps animating the element itself.
  function anchor(e, target, where = 'below', o = {}) {
    const gap = o.gap ?? 16, ins = o.inset ?? 0, L = target.offsetLeft, T = target.offsetTop, Wd = target.offsetWidth, Hd = target.offsetHeight;
    const pt = { below: [L + Wd / 2, T + Hd + gap, 'center', 'flex-start'], above: [L + Wd / 2, T - gap, 'center', 'flex-end'],
      left: [L - gap, T + Hd / 2, 'flex-end', 'center'], right: [L + Wd + gap, T + Hd / 2, 'flex-start', 'center'],
      tl: [L + ins, T + ins, 'center', 'center'], tr: [L + Wd - ins, T + ins, 'center', 'center'],
      bl: [L + ins, T + Hd - ins, 'center', 'center'], br: [L + Wd - ins, T + Hd - ins, 'center', 'center'], center: [L + Wd / 2, T + Hd / 2, 'center', 'center'] }[where];
    if (!pt) throw new Error(`C.anchor: unknown position "${where}"`);
    const [x, y, jx, jy] = pt;
    const h = el('div', { style: `position:absolute;left:${x}px;top:${y}px;width:0;height:0;display:flex;justify-content:${jx};align-items:${jy};overflow:visible` });
    target.parentElement.insertBefore(h, e.parentElement === target.parentElement ? e : null);
    h.appendChild(e);
    Object.assign(e.style, { position: 'relative', left: 'auto', top: 'auto', flex: 'none' });
    return e;
  }
  const frag = (html) => { const d = document.createElement('div'); d.innerHTML = html.trim(); return d.firstElementChild; };

  // Live component (capture.mjs --components → assets/ui/, bundled into data.js by sync.mjs): the product's real
  // markup with its computed styles, so a scene can change its state (type, toggle, add a row) instead of swapping
  // screenshots. Returns { root, w, h, q(text), all(sel), fields }: q finds the innermost element whose text contains
  // `text`; fields = text inputs as { box, value, placeholder } spans — type with TYPE.type(t, f.value, …), hide the placeholder.
  function ui(parent, id, { x = 0, y = 0, scale = 1 } = {}) {
    const U = (window.UI || {})[id];
    if (!U) throw new Error(`no live component "${id}": run capture.mjs --components, then node scripts/sync.mjs`);
    // registered at x, y, scale: put(U.root, { y, s, o }) moves it like any other element
    const root = reg(el('div', { class: 'abs', 'data-ui': id, style: `width:${U.w}px;height:${U.h}px;` }, parent, U.html), { x, y, s: scale });
    const q = (text) => {
      const hit = [...root.querySelectorAll('*')].filter((e) => e.textContent.includes(text));
      const leaf = hit.find((e) => ![...e.children].some((c) => c.textContent.includes(text)));
      if (!leaf) throw new Error(`live component "${id}": no element with text "${text}"`);
      return leaf;
    };
    const fields = [...root.querySelectorAll('[data-field]')].map((box) => ({ box, name: box.dataset.field,
      value: box.querySelector('[data-value]'), placeholder: box.querySelector('[data-placeholder]') }));
    return { root, w: U.w, h: U.h, q, all: (sel) => [...root.querySelectorAll(sel)], fields };
  }

  /** Register an animated element. base = its props on frames where nobody put() it. Hidden things: {o: 0}. */
  function reg(e, base = {}) {
    if (e._reg) { Object.assign(e._base, base); return e; }
    e._reg = true; e._base = { o: 1, ...base }; e._last = {}; e._orig = {};
    REG.push(e);
    return e;
  }
  /** Override props for this frame: x y (px) s sx sy r (deg) o hide clip filter css{} text html. Later calls merge. */
  function put(e, props) {
    if (!e) return;
    if (!e._reg) reg(e);
    const cur = OVER.get(e);
    OVER.set(e, cur ? Object.assign(cur, props) : { ...props });
  }
  // 2D transforms only, and no will-change: a composited layer (translate3d / will-change / 3D rotate) keeps a cached
  // raster whose pixels depend on which frame was painted before, which breaks seek(t) determinism (render --verify).
  const TF = ['x', 'y', 's', 'sx', 'sy', 'r'];
  // the scene root an element belongs to (null: a scene root itself, or outside every scene); fixed once it is in the page
  function ownerOf(e) {
    if (e._owner === undefined && e.isConnected) e._owner = (e.parentElement && e.parentElement.closest('[data-scene]')) || null;
    return e._owner;
  }
  function commit() {
    for (const e of REG) {
      const own = LIVE && ownerOf(e);
      if (own && !LIVE.has(own)) continue;
      const p = Object.assign({}, e._base, OVER.get(e) || {});
      const st = {};
      if (TF.some((k) => p[k] != null)) {
        const s = p.s ?? 1;
        st.transform = `translate(${(p.x || 0).toFixed(2)}px, ${(p.y || 0).toFixed(2)}px) rotate(${(p.r || 0).toFixed(3)}deg) scale(${(s * (p.sx ?? 1)).toFixed(5)}, ${(s * (p.sy ?? 1)).toFixed(5)})`;
      }
      if (p.o < 0.999) st.opacity = String(Math.max(0, p.o).toFixed(4));
      if (p.o <= 0.001 || p.hide) st.visibility = 'hidden';
      if (p.clip) st.clipPath = p.clip;
      if (p.filter) st.filter = p.filter;
      if (p.css) Object.assign(st, p.css);
      // any style ever written but not set this frame returns to its original inline value
      for (const k of Object.keys(e._orig)) if (!(k in st)) st[k] = e._orig[k];
      for (const [k, v] of Object.entries(st)) {
        const custom = k.startsWith('--');
        if (!(k in e._orig)) e._orig[k] = custom ? e.style.getPropertyValue(k) : e.style[k];
        if (e._last[k] !== v) { custom ? e.style.setProperty(k, v) : (e.style[k] = v); e._last[k] = v; }
      }
      for (const key of ['text', 'html']) {
        const orig = '__' + key + '0';
        if (key in p || e[orig] != null) {
          if (e[orig] == null) e[orig] = key === 'text' ? e.textContent : e.innerHTML;
          const v = key in p ? p[key] : e[orig];
          if (e._last['__' + key] !== v) { key === 'text' ? (e.textContent = v) : (e.innerHTML = v); e._last['__' + key] = v; }
        }
      }
    }
  }
  const inset = (top, right, bottom, left, r = 0) => `inset(${top}% ${right}% ${bottom}% ${left}%${r ? ` round ${r}px` : ''})`;
  /** Live rect of an element in STAGE px. Reads layout: call only in after() hooks. */
  function rectOf(e) {
    const r = e.getBoundingClientRect(), s = stage.getBoundingClientRect(), k = s.width / W;
    return { x: (r.left - s.left) / k, y: (r.top - s.top) / k, w: r.width / k, h: r.height / k,
      cx: (r.left - s.left + r.width / 2) / k, cy: (r.top - s.top + r.height / 2) / k };
  }

  // ------------------------------------------------------------------ scenes
  // scene({ name, from, to, pre, post, cut, build(root, S), run(t, b, S), after(t, b, S) })
  //   from/to: beats or mark names. The root is visible on [from - pre, to + post) beats and run() is only called then.
  //   cut: true (default when pre === 0) → from is a hard cut: motion-blur samples never straddle it.
  //   S = { root, name, from, to } plus anything build() stores on it.
  const SCENES = [];
  function scene(def) {
    const S = { pre: 0, post: 0, ...def };
    S.root = el('div', { class: 'scene', 'data-scene': S.name }, stage);
    reg(S.root, { hide: true });
    SCENES.push(S);
    return S;
  }
  const canvas = (parent) => {
    const c = el('canvas', { width: W, height: H, style: `position:absolute;left:0;top:0;width:${W}px;height:${H}px` }, parent);
    return c.getContext('2d');
  };
  const hooks = { before: [], after: [] };      // global per-frame hooks (camera, cursor, overlays)

  function paint(t) {
    OVER = new Map();
    const b = beatAt(t);
    for (const h of hooks.before) h(t, b);
    // a scene starting at beat <= 0 owns frame 0 even when the measured beat 0 sits a hair after t = 0
    const live = SCENES.filter((S) => (beatOf(S.from) <= 0 || b >= beatOf(S.from) - S.pre) && b < beatOf(S.to) + S.post);
    LIVE = new Set(live.map((S) => S.root));
    for (const S of live) { put(S.root, { hide: false }); S.run && S.run(t, b, S); }
    commit();
    if (hooks.after.length || live.some((S) => S.after)) {
      for (const S of live) S.after && S.after(t, b, S);
      for (const h of hooks.after) h(t, b);
      commit();
    }
  }

  /** Before → after in one live frame: a thin line crosses it left to right and B opens behind the line. A, B: two full-frame
   *  containers of one scene, or two layer()s driven by one camera; B lies above A. at: beat or mark, dur 1.6 s, line: colour
   *  or null. Containers: call the returned fn from run(t). Layers call it themselves and are not drawn while covered.
   *  Returns the split 0..1. Several steps: wipe(A, B, …), then wipe(B, C, …). */
  function wipe(A, B, { at, dur = 1.6, line = '#fff' }) {
    const dom = (x) => (x.renderer ? x.renderer.domElement : x), a = dom(A), b = dom(B), t0 = bt(at);
    const bar = line && el('div', { style: `position:absolute;left:-3px;top:0;width:6px;height:${H}px;background:${line};z-index:${(+b.style.zIndex || 0) + 1}` }, b.parentNode);
    const run = (t) => {
      const k = ease.inOut(clamp((t - t0) / dur)), on = k > 0 && k < 1;
      if (k >= 1) put(a, { hide: true });          // only ever hides: in a chain the next wipe must not show what this one covers
      if (k <= 0) put(b, { hide: true }); else if (on) put(b, { clip: inset(0, (1 - k) * 100, 0, 0) });
      if (bar) put(bar, { x: k * W, hide: !on });
      return k;
    };
    if (A.frame) A.frame((t) => run(t) < 1);
    if (B.frame) B.frame((t) => run(t) > 0);
    return run;
  }

  window.C = {
    TL, BEATS, FMT, VARIANT, W, H, FPS, DUR, LEAD, leadFor, stage, pick,
    bt, beatAt, beatOf, clamp, lerp, seg, ease, bez, curve, CURVES, sp, spHit, stagger, react, byDist, trk, trkObj, win, mulberry32, noise1,
    sim, simEvents, path, plate,
    el, anchor, frag, ui, reg, put, commit, inset, rectOf, scene, canvas, wipe, hooks, SCENES,
    pending: [],
    gates: [],              // promises frame 0 waits for (pushed in build(): a Lottie file loading, a decoded asset)
    fonts: [],              // film.js: e.g. C.fonts = ['500 100px Display', '400 40px UI'] — awaited before frame 0
    get frameTime() { return window.FRAME_T; }, // output-frame clock for discrete text/pages during shutter sampling
  };

  // ------------------------------------------------------------------ boot (called at the end of film.js)
  // WebGL films (timeline "webgl": true): frame 0 waits until film/gl.js has built its layers and calls C.glDone()
  const glGate = TL.webgl ? new Promise((r) => { C.glDone = r; }) : null;

  C.start = () => {
    for (const S of SCENES) S.build && S.build(S.root, S);
    window.FPS = FPS; window.DURATION = DUR; window.FILM = { W, H, FMT };
    window.CUTS = SCENES.filter((S) => (S.cut ?? S.pre === 0) && beatOf(S.from) > 0).map((S) => bt(S.from)).sort((a, b) => a - b);
    // a hook that needs a file for this frame (footage) pushes its promise to C.pending; the renderer awaits what seek returns
    window.seek = (t, frame = t) => {
      if (!Number.isFinite(t) || !Number.isFinite(frame)) throw new Error('seek needs finite sample and frame times');
      // One-argument seeks always reset the frame clock; a previous renderer sample must not leak into preview/verify.
      window.FRAME_T = Math.max(0, Math.min(DUR - 1e-6, frame));
      paint(Math.max(0, Math.min(DUR - 1e-6, t)));
      return C.pending.length ? Promise.all(C.pending.splice(0)) : undefined;
    };
    window.READY = (async () => {
      // a missing face must be loud (the render logs [page] warnings) but not fatal: the stack falls back
      // the sample text holds Latin, Cyrillic and digits: a face split by unicode-range (cyr/lat files) loads every part,
      // otherwise only the Latin file is fetched and Cyrillic words stay invisible until it arrives mid-render
      await Promise.all(C.fonts.map((f) => document.fonts.load(f, 'AaЯяЁё0$–−').then((r) => { if (!r.length) console.warn(`font not loaded: ${f} (falling back)`); },
        () => console.warn(`font failed: ${f} — check the @font-face url in film/index.html (falling back)`))));
      await document.fonts.ready;
      // preset.mjs writes local('Helvetica Neue') when a preset has no font file: the film then looks finished in the
      // system face and nobody notices (2026-10-26, a whole benchmark round). Say so on every render.
      for (const sheet of document.styleSheets) for (const r of (() => { try { return sheet.cssRules; } catch { return []; } })())
        if (r instanceof CSSFontFaceRule && /local\(/.test(r.style.getPropertyValue('src')) && !/url\(/.test(r.style.getPropertyValue('src')))
          console.warn(`font ${r.style.getPropertyValue('font-family')} is a local system face, not a brand file: put the font in assets/fonts/ and point @font-face at it`);
      const imgs = [...document.images];
      await Promise.all(imgs.map((i) => (i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; }))));
      await Promise.all(imgs.map((i) => i.decode().catch(() => 0)));
      if (glGate) await glGate;
      await Promise.all(C.gates);
      window.seek(0);
      return true;
    })();

    // preview player (?play): NOT used in render mode. Click to play/pause, scaled to fit the window.
    if (qs.has('play')) {
      document.body.classList.add('play');
      const fit = () => { const k = Math.min(innerWidth / W, innerHeight / H); stage.style.transform = `scale(${k})`; };
      fit(); addEventListener('resize', fit);
      const audio = new Audio('../audio/mix.wav');
      document.body.addEventListener('click', () => (audio.paused ? audio.play() : audio.pause()));
      const loop = () => { window.seek(audio.currentTime % DUR); requestAnimationFrame(loop); };
      window.READY.then(loop);
    }
  };
})();
