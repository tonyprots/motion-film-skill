// lib/papercraft.js: a pop-up papercraft world (vendor/papercraft, MIT) as a layer of a motion-film scene.
// The world is its own page, film/paper/<world>/index.html (scripts/papercraft.sh add <world>), loaded in an iframe the
// size of the frame. Every frame the film calls the world's __papercraft.seek(local t): the world steps a fixed clock
// from its restart, so frame t is the same in any order (--verify, parallel chunks, blur sub-frames). The world times
// its rises and camera on the film's marks through film/papercraft/bridge.js (at('s3.2')).
//
//   PAPERCRAFT.film({ world, from, to, ...o })     the whole film (or a long stretch) in one world: makes its own scene
//   const P = PAPERCRAFT.stage(root, { world, from, to, ...o })   inside your scene's build(); call P.seek(t) in run()
//
// o: w, h (the world's frame in px, default the film's: a world in a window of the scene renders at the window's size,
// and its lens reframes for that shape), z (stacking inside the parent, default 0: under the scene's DOM), offset (s: the world starts this far into
// its own clock: a later shot of a world that has already risen), hz (clock steps per second, default 480), query
// (extra URL switches for the world, e.g. 'mood=dusk'). Needs "papercraft": true in timeline.json (render.mjs then renders on the GPU; scripts/papercraft.sh add sets it).
// PAPERCRAFT.audio(): every stage's logged paper flaps rendered offline (scripts/papercraft_audio.mjs → audio/paper.wav).
(function () {
  const stages = [];

  function stage(root, o = {}) {
    const { world, from, to, z = 0, offset = 0, hz = 480, query = '', w = C.W, h = C.H } = o;
    if (!world || from == null || to == null) throw new Error('PAPERCRAFT.stage(root, { world, from, to }): all three are required');
    const t0 = C.bt(from), t1 = C.bt(to);
    if (!(t1 > t0)) throw new Error(`PAPERCRAFT.stage "${world}": to (${to}) must come after from (${from})`);
    const q = new URLSearchParams({ size: `${Math.round(w)}x${Math.round(h)}`, fmt: C.FMT, from: String(t0 - offset), dur: String(t1 - t0 + offset) });
    const src = `paper/${encodeURIComponent(world)}/index.html?film&capture&${q}${query ? '&' + query : ''}`;
    const el = C.el('iframe', { src, scrolling: 'no', style: `position:absolute;left:0;top:0;width:${Math.round(w)}px;height:${Math.round(h)}px;border:0;z-index:${z};pointer-events:none;background:transparent` }, root);
    const S = {
      el, world, t0, t1, offset, hz,
      get kit() { return el.contentWindow && el.contentWindow.__papercraft; },
      local: (t) => Math.max(0, t - t0 + offset),
      /** Paint the world at film time t (call in run(); sub-frames included). */
      seek(t) { S.kit.seek(S.local(t), hz); },
    };
    // frame 0 waits for the world's build (its prints take seconds); a world that throws says so on the film's console
    C.gates.push(new Promise((resolve, reject) => {
      const began = Date.now();
      const poll = () => {
        const w = el.contentWindow;
        if (w && w.__papercraftError) return reject(new Error(`papercraft world "${world}": ${w.__papercraftError}`));
        if (w && w.__papercraft && w.__papercraft.ready) { if (!w.__papercraft.seek) return reject(new Error(`papercraft world "${world}": its harness has no seek(): copy the kit again (scripts/papercraft.sh kit)`)); return resolve(); }
        if (Date.now() - began > 180000) return reject(new Error(`papercraft world "${world}" did not build in 180 s (${src})`));
        setTimeout(poll, 40);
      };
      poll();
    }));
    stages.push(S);
    return S;
  }

  /** One world under the whole stretch [from, to): a scene of its own (define it before the scenes that sit on top). */
  function film(o = {}) {
    let P = null;
    return C.scene({
      name: o.name || `paper-${o.world}`, from: o.from ?? 0, to: o.to ?? 'done', pre: o.pre || 0, post: o.post || 0,
      build(root) { P = stage(root, o); },
      run(t) { P.seek(t); },
    });
  }

  /** The paper flaps each stage logged over its stretch, as WAVs placed on the film clock. */
  async function audio({ sampleRate = 48000 } = {}) {
    const out = [];
    for (const S of stages) {
      const dur = S.t1 - S.t0;
      S.kit.seek(S.offset + dur, S.hz);                          // steps from the restart: every flap of the stretch is logged
      const r = await S.kit.renderAudio(dur, { sampleRate, from: S.offset });
      out.push({ world: S.world, at: S.t0, dur, flaps: r.flapCount, wav: r.paperWavB64 });
    }
    return out;
  }

  window.PAPERCRAFT = { stage, film, audio, stages };
})();
