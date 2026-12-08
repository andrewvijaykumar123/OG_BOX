/* OG Box — motion runtime v2.2. The ONLY animation engine: one owner per element/property.
   Springs, FLIP, particles, fly-to-target, reveal, count-up, number tween, scroll progress,
   wipes, exits (hide), gliders, named sequences (celebrate / arrive / tab / cart-land), splash,
   tilt, parallax, press. Reduced motion and the saved motion preference are honoured everywhere. */
(() => {
  'use strict';
  if (window.LHM && window.LHM.v === 2) return; // never initialise twice
  const mq = matchMedia('(prefers-reduced-motion: reduce)');
  const fine = matchMedia('(hover: hover) and (pointer: fine)');
  const coarse = matchMedia('(pointer: coarse)');
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  /* ---------- Motion preference ----------
     Sources, in order: ?motion=on|off in the URL (saved), the saved choice, then the device.
     Data-saver and very small devices start calm; the OS "reduce motion" setting always wins. */
  let chosen = null;
  try {
    const q = new URLSearchParams(location.search).get('motion');
    if (q === 'on' || q === 'off') { chosen = q; localStorage.setItem('lh.motion', q); }
    else { const saved = localStorage.getItem('lh.motion'); if (saved === 'on' || saved === 'off') chosen = saved; }
  } catch (e) { /* storage blocked: fall back to the device */ }
  const lean = !!(navigator.connection && navigator.connection.saveData);
  let motionPref = chosen || (lean ? 'off' : 'on');
  try { document.documentElement.dataset.motion = motionPref; } catch (e) { /* ignore */ }
  document.documentElement.classList.add('og-js');

  const M = {
    v: 2,
    get reduce() { return motionPref === 'off' || mq.matches; },
    get motion() { return mq.matches ? 'off' : motionPref; },
    /* Turn decorative motion on/off at runtime; the choice survives reloads. */
    setMotion(v) {
      motionPref = v === 'off' ? 'off' : 'on';
      try { localStorage.setItem('lh.motion', motionPref); } catch (e) { /* ignore */ }
      try { document.documentElement.dataset.motion = motionPref; } catch (e) { /* ignore */ }
      return M.motion;
    }
  };

  /* ---------- Ownership registry: one writer per element + property ----------
     Any long-lived effect claims its property first. A second effect asking for the same
     element/property gets false and backs off, so nothing animates twice. */
  const claims = new WeakMap();
  M.own = (el, prop) => {
    if (!el) return false;
    let set = claims.get(el);
    if (!set) { set = new Set(); claims.set(el, set); }
    if (set.has(prop)) return false;
    set.add(prop);
    return true;
  };
  M.release = (el, prop) => { const set = el && claims.get(el); if (set) set.delete(prop); };

  /* ---------- Springs, rendered as CSS linear() easings ---------- */
  const canLinear = typeof CSS !== 'undefined' && CSS.supports && CSS.supports('transition-timing-function', 'linear(0, 1)');
  function springCurve(k, c) {
    const w = Math.sqrt(k), z = c / (2 * w);
    const settle = Math.min(2.2, -Math.log(0.0015) / (z * w));
    const x = z < 1
      ? (t) => { const wd = w * Math.sqrt(1 - z * z); return 1 - Math.exp(-z * w * t) * (Math.cos(wd * t) + (z * w / wd) * Math.sin(wd * t)); }
      : (t) => 1 - Math.exp(-w * t) * (1 + w * t);
    const pts = [];
    for (let i = 0; i <= 48; i++) pts.push(+x((i / 48) * settle).toFixed(4));
    pts[48] = 1;
    return { easing: canLinear ? `linear(${pts.join(',')})` : 'cubic-bezier(.3,1.35,.5,1)', duration: Math.round(settle * 1000) };
  }
  M.springs = { snap: springCurve(420, 30), bounce: springCurve(300, 17), soft: springCurve(170, 26), glide: springCurve(260, 30) };
  const root = document.documentElement.style;
  root.setProperty('--spring', M.springs.bounce.easing);
  root.setProperty('--spring-snap', M.springs.snap.easing);
  root.setProperty('--spring-soft', M.springs.soft.easing);
  M.EXPO = 'cubic-bezier(.16,1,.3,1)';

  // Element.animate with house defaults; does nothing (returns null) for reduced motion or detached nodes.
  // Calm tier: with reduced motion, only the opacity part of an effect plays, as a short fade.
  const calm = (frames) => {
    const f = (Array.isArray(frames) ? frames : []).filter((k) => k && k.opacity !== undefined).map((k) => ({ opacity: k.opacity }));
    return f.length > 1 ? f : null;
  };
  M.play = (el, frames, opts = {}) => {
    if (!el || !el.isConnected || !el.animate) return null;
    if (M.reduce) {
      const f = !opts.pseudoElement && opts.calm !== false && calm(frames);
      return f ? el.animate(f, { duration: 220, delay: opts.delay ? Math.min(opts.delay, 240) : 0, easing: 'ease-out', fill: 'backwards' }) : null;
    }
    const s = M.springs[opts.spring || 'bounce'];
    return el.animate(frames, { duration: s.duration, easing: s.easing, fill: 'backwards', ...opts, spring: undefined });
  };
  M.stagger = (els, frames, opts = {}) => [...els].slice(0, opts.max || 24).map((el, i) => M.play(el, frames, { ...opts, delay: (opts.delay || 0) + i * (opts.gap || 45) }));
  M.pop = (el, amt = 1.22) => M.play(el, [{ transform: 'scale(1)' }, { transform: `scale(${amt})`, offset: 0.25 }, { transform: 'scale(1)' }], { spring: 'snap', duration: 520, easing: 'ease-out' });
  M.rise = (el) => M.play(el, [{ transform: 'translateY(.55em)', opacity: 0, filter: 'blur(3px)' }, { transform: 'none', opacity: 1, filter: 'blur(0)' }], { spring: 'snap' });

  /* ---------- Exit-then-hide: the ONE exit for overlays that toggle the hidden attribute ----------
     Plays a short reverse-of-enter animation, then runs done() (which actually hides the element).
     Code that re-opens the overlay mid-exit must clear el.dataset.ogHiding and cancel the element's
     animations; the pending finished callback then backs off, so the re-open wins. */
  M.hide = (el, done, o = {}) => {
    const run = () => { if (done) done(); };
    if (!el) { run(); return; }
    if (M.reduce || !el.isConnected || !el.animate) { delete el.dataset.ogHiding; run(); return; }
    if (el.dataset.ogHiding === '1') {
      delete el.dataset.ogHiding;
      el.getAnimations().forEach((anim) => { try { anim.cancel(); } catch (e) {} });
      run();
      return;
    } // a second close finishes now
    el.dataset.ogHiding = '1';
    const a = el.animate(o.frames || [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(.6rem) scale(.965)' }], { duration: o.ms || 260, easing: o.ease || M.EXPO, fill: 'forwards' });
    let called = false;
    a.finished.then(() => {
      if (called) return;
      called = true;
      if (el.dataset.ogHiding !== '1') return; // re-opened mid-exit: do not hide
      delete el.dataset.ogHiding;
      run();
      try { a.cancel(); } catch (e) {}
    }, () => { /* cancelled by a re-open: the opener owns the element now */ });
  };

  /* ---------- Number tween: the ONE text animation for values that re-render ----------
     Tweens the numeric part of el.textContent to toText, preserving any prefix/suffix
     (currency symbol, "×", "m"). Writes the exact literal at the end; direct-set when the
     text is not numeric, when reduced motion is on, or when the ownership claim is refused. */
  M.num = (el, toText, o = {}) => {
    if (!el) return;
    const s = String(toText == null ? '' : toText);
    const m = s.match(/^([^\d-]*)(-?[\d.,]+)(.*)$/);
    const to = m ? Number(m[2].replace(/[^\d.-]/g, '')) : NaN;
    const from = Number(String(el.textContent || '').replace(/[^\d.-]/g, '')) || 0;
    const write = () => { el.textContent = s; };
    if (!m || !Number.isFinite(to) || M.reduce || to === from || !M.own(el, 'num')) { write(); return; }
    const ms = o.ms || 700, t0 = performance.now();
    const step = (t) => {
      const p = Math.min(1, (t - t0) / ms);
      if (p >= 1) { write(); return; }
      el.textContent = m[1] + Math.round(from + (to - from) * (1 - Math.pow(1 - p, 3))).toLocaleString('en-IN') + m[3];
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };

  /* ---------- FLIP: things glide to where a re-render puts them ---------- */
  // keyOf(el) names an element across renders; mutate() changes the DOM. New elements fly in, kept ones glide.
  M.flip = (rootEl, selector, keyOf, mutate, opts = {}) => {
    if (M.reduce || !rootEl || !rootEl.getClientRects().length) { mutate(); return { entered: [], moved: [] }; }
    const vh = innerHeight + 200;
    const seen = (r) => r.width && r.bottom > -200 && r.top < vh;
    const before = new Map();
    rootEl.querySelectorAll(selector).forEach((el) => { const k = keyOf(el); if (k && el.getClientRects().length) before.set(k, el.getBoundingClientRect()); });
    mutate();
    const entered = [], moved = [];
    let n = 0;
    rootEl.querySelectorAll(selector).forEach((el) => {
      const k = keyOf(el);
      if (!k) return;
      const b = el.getBoundingClientRect();
      const a = before.get(k);
      if (!a) {
        if (opts.enter !== false && before.size && seen(b)) { entered.push(el); M.play(el, opts.enterFrames || [{ transform: 'translateY(.9rem) scale(.94)', opacity: 0 }, { transform: 'none', opacity: 1 }], { delay: Math.min(n++, 10) * 35 }); }
        return;
      }
      el.classList.add('held');
      const dx = a.left - b.left, dy = a.top - b.top;
      if ((Math.abs(dx) < 1 && Math.abs(dy) < 1) || !(seen(a) || seen(b))) return;
      moved.push(el);
      M.play(el, [{ transform: `translate(${dx}px,${dy}px)` }, { transform: 'none' }], { spring: opts.spring || 'glide', composite: 'add' });
    });
    return { entered, moved };
  };

  /* ---------- Particles: one shared canvas, one loop, nothing left running ----------
     kind 'spark' = glowing dots, 'confetti' = tumbling leaf, 'droplet' = splash,
     'steam' = soft rising wisps. */
  let cv = null, cx = null, parts = [], looping = false;
  const GOLD = ['#ffb199', '#ff7a1a', '#ff3d77', '#f7ecdc', '#ff9d7a'];
  const LEAF = ['#ff7a1a', '#ffb199', '#2fd465', '#a7f3c4', '#f7ecdc'];
  function canvas() {
    if (cv) return cx;
    cv = document.createElement('canvas');
    cv.className = 'lhm-fx';
    cv.setAttribute('aria-hidden', 'true');
    document.body.appendChild(cv);
    cx = cv.getContext('2d');
    return cx;
  }
  function frame() {
    const d = devicePixelRatio || 1;
    if (cv.width !== innerWidth * d || cv.height !== innerHeight * d) { cv.width = innerWidth * d; cv.height = innerHeight * d; }
    cx.setTransform(d, 0, 0, d, 0, 0);
    cx.clearRect(0, 0, innerWidth, innerHeight);
    parts = parts.filter((p) => --p.life > 0);
    parts.forEach((p) => {
      p.vx *= p.drag; p.vy = p.vy * p.drag + p.g; p.x += p.vx; p.y += p.vy; p.r += p.vr;
      const t = p.life / p.max;
      if (p.kind === 'steam') {
        cx.globalAlpha = 0.42 * t;
        cx.fillStyle = p.c;
        cx.beginPath();
        cx.arc(p.x + Math.sin(p.life / 9) * 7, p.y, p.s * (1.2 + (1 - t) * 2.6), 0, 6.283);
        cx.fill();
        return;
      }
      cx.globalAlpha = Math.min(1, p.life / 18);
      cx.fillStyle = p.c;
      if (p.kind === 'spark') { cx.beginPath(); cx.arc(p.x, p.y, p.s * t, 0, 6.283); cx.fill(); }
      else if (p.kind === 'droplet') { cx.beginPath(); cx.ellipse(p.x, p.y, p.s * 0.55 * t, p.s * 1.15 * t, p.r, 0, 6.283); cx.fill(); }
      else { cx.save(); cx.translate(p.x, p.y); cx.rotate(p.r); cx.scale(1, Math.cos(p.r * 2)); cx.fillRect(-p.s / 2, -p.s / 3, p.s, p.s * 0.66); cx.restore(); }
    });
    cx.globalAlpha = 1;
    if (parts.length) requestAnimationFrame(frame);
    else { looping = false; cx.clearRect(0, 0, innerWidth, innerHeight); }
  }
  M.burst = (x, y, o = {}) => {
    if (M.reduce || document.visibilityState !== 'visible') return;
    canvas();
    const n = Math.min(o.count || 18, 160 - parts.length);
    const colors = o.colors || (o.kind === 'steam' ? ['#f7ecdc', '#e9dcc6'] : o.leaf ? LEAF : GOLD);
    for (let i = 0; i < n; i++) {
      const a = (o.angle ?? -Math.PI / 2) + (Math.random() - 0.5) * (o.spread ?? Math.PI * 2);
      const v = (o.speed || 6) * (0.45 + Math.random() * 0.75);
      const max = (o.life || 46) + ((Math.random() * 20) | 0);
      parts.push({ kind: o.kind || 'spark', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, g: o.gravity ?? 0.18, drag: o.drag || 0.95, s: (o.size || 3) * (0.6 + Math.random() * 0.8), r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.35, c: colors[(Math.random() * colors.length) | 0], life: max, max });
    }
    if (!looping) { looping = true; requestAnimationFrame(frame); }
  };
  M.burstAt = (el, o) => { if (!el) return; const r = el.getBoundingClientRect(); M.burst(r.left + r.width / 2, r.top + r.height / 2, o); };
  M.confetti = (x = innerWidth / 2, y = innerHeight * 0.38) => {
    M.burst(x, y, { kind: 'confetti', count: 90, speed: 15, spread: Math.PI * 1.1, gravity: 0.32, drag: 0.965, size: 9, life: 120, leaf: true });
    M.burst(x, y, { count: 30, speed: 9, gravity: 0.05, size: 3.2, life: 50, leaf: true });
  };
  // Brand motifs from the logo: a splash of droplets, and steam rising off a hot dish.
  M.splashAt = (el) => M.burstAt(el, { kind: 'droplet', count: 16, speed: 6.5, spread: Math.PI * 0.9, gravity: 0.3, size: 3.4, life: 44, leaf: true });
  M.steamAt = (el) => M.burstAt(el, { kind: 'steam', count: 10, speed: 1.1, spread: Math.PI * 0.5, gravity: -0.05, drag: 0.99, size: 5, life: 90 });

  /* ---------- Fly to target: the ONE fly (cart adds and the checkout hand-off) ----------
     Accepts an element or a DOMRect as either end, so callers can measure first. */
  const flying = new WeakSet();
  M.fly = (from, to, opts = {}) => {
    if (M.reduce || !from || !to) return null;
    const srcEl = from.nodeType ? from : null;
    if (srcEl && flying.has(srcEl)) return null;
    const a = srcEl ? srcEl.getBoundingClientRect() : from;
    const b = typeof to.getBoundingClientRect === 'function' ? to.getBoundingClientRect() : to;
    if (!a || !a.width || !b || !b.width) return null;
    if (srcEl) { flying.add(srcEl); setTimeout(() => flying.delete(srcEl), 900); }
    const label = (opts.label || (srcEl ? srcEl.textContent || '' : '')).trim().slice(0, 2) || '📦';
    const el = document.createElement('div');
    el.className = 'og-fly';
    el.setAttribute('aria-hidden', 'true');
    const inner = document.createElement('span');
    inner.style.display = 'inline-block';
    inner.textContent = label;
    el.appendChild(inner);
    el.style.left = `${a.left + a.width / 2}px`;
    el.style.top = `${a.top + a.height / 2}px`;
    el.style.fontSize = `${Math.min(a.width || 34, 40)}px`;
    document.body.appendChild(el);
    const dx = b.left + b.width / 2 - (a.left + a.width / 2);
    const dy = b.top + b.height / 2 - (a.top + a.height / 2);
    const lift = Math.min(-70, dy * 0.35 - 110);
    const ms = Math.min(950, 620 + Math.hypot(dx, dy) * 0.25);
    if (opts.burst !== false) M.burst(a.left + a.width / 2, a.top + a.height / 2, { count: 10, speed: 3.6, size: 2.2, life: 28 });
    el.animate([{ transform: 'translate(-50%,-50%)' }, { transform: `translate(calc(-50% + ${dx}px),-50%)` }], { duration: ms, easing: 'cubic-bezier(.35,0,.65,1)', fill: 'forwards' });
    const anim = inner.animate([
      { transform: 'translateY(0) scale(.5) rotate(0deg)', opacity: 0, easing: 'cubic-bezier(.15,.7,.35,1)' },
      { transform: `translateY(${lift}px) scale(1.5) rotate(-14deg)`, opacity: 1, offset: 0.4, easing: 'cubic-bezier(.65,0,.9,.45)' },
      { transform: `translateY(${dy}px) scale(.3) rotate(32deg)`, opacity: 0.7 }
    ], { duration: ms, fill: 'forwards' });
    const land = () => { el.remove(); M.sequence('cart-land', to); };
    anim.finished.then(land, land);
    return anim;
  };

  /* ---------- Reveal: the ONE scroll-reveal (cards, categories, signature, [data-reveal]) ---------- */
  let ro = null, revealSafe = 0;
  const REVEAL = '.reveal:not(.in),.cat:not(.in),.signature:not(.in),[data-reveal]:not(.in)';
  M.reveal = (scope = document) => {
    const els = $$(REVEAL, scope);
    if (els.length) {
      if (M.reduce || !('IntersectionObserver' in window)) { els.forEach((el) => el.classList.add('in')); }
      else {
        if (!ro) ro = new IntersectionObserver((es) => es.forEach((en) => { if (!en.isIntersecting) return; en.target.classList.add('in'); ro.unobserve(en.target); }), { rootMargin: '0px 0px -6% 0px', threshold: 0.06 });
        els.forEach((el) => { if (M.own(el, 'reveal')) ro.observe(el); });
      }
    }
    if (!M._mo && 'MutationObserver' in window && document.body) {
      let t = 0;
      M._mo = new MutationObserver(() => { clearTimeout(t); t = setTimeout(() => M.reveal(), 120); });
      M._mo.observe(document.body, { childList: true, subtree: true });
    }
    clearTimeout(revealSafe);
    revealSafe = setTimeout(() => $$(REVEAL).forEach((el) => el.classList.add('in')), 2600);
  };

  /* ---------- Count-up: the ONE number animation ---------- */
  M.count = (el, ms = 1100) => {
    if (!el) return;
    const to = Number(el.dataset.count) || 0;
    if (el.dataset.counted) { if (el.textContent !== String(to)) el.textContent = String(to); return; }
    el.dataset.counted = '1';
    if (M.reduce || !M.own(el, 'count')) { el.textContent = String(to); return; }
    const t0 = performance.now();
    const step = (t) => { const p = Math.min(1, (t - t0) / ms); el.textContent = String(Math.round(to * (1 - Math.pow(1 - p, 3)))); if (p < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  };
  M.countAll = (scope = document) => $$('[data-count]', scope).forEach((el) => M.count(el));

  /* ---------- Scroll progress: one bar, CSS scroll-timeline where possible ---------- */
  M.progress = () => {
    if (!M.own(document.documentElement, 'progress')) return;
    let el = document.getElementById('ogprogress');
    if (!el) { el = document.createElement('div'); el.id = 'ogprogress'; el.setAttribute('aria-hidden', 'true'); document.body.appendChild(el); }
    if (typeof CSS !== 'undefined' && CSS.supports && CSS.supports('animation-timeline', 'scroll()')) return; // brand.css owns it
    let raf = 0;
    const draw = () => { raf = 0; const d = document.documentElement; const max = d.scrollHeight - d.clientHeight; el.style.transform = `scaleX(${max > 0 ? Math.min(1, d.scrollTop / max) : 0})`; };
    const on = () => { if (!raf) raf = requestAnimationFrame(draw); };
    addEventListener('scroll', on, { passive: true });
    addEventListener('resize', on, { passive: true });
    draw();
  };

  /* ---------- Gliding spring pill: one ink bar for segmented filter controls (.diet / .seg) ---------- */
  M.glider = (box, activeSel = 'button.on') => {
    if (!box) return () => {};
    let ink = $('.glider-ink', box);
    if (!ink) { ink = document.createElement('i'); ink.className = 'glider-ink'; ink.setAttribute('aria-hidden', 'true'); box.appendChild(ink); }
    box.classList.add('has-glider');
    const move = () => {
      const on = $(activeSel, box);
      if (!on || !on.offsetWidth) { ink.classList.remove('on'); return; }
      ink.classList.add('on');
      ink.style.width = `${on.offsetWidth}px`;
      ink.style.height = `${on.offsetHeight}px`;
      ink.style.transform = `translate(${on.offsetLeft}px,${on.offsetTop}px)`;
    };
    if (M.own(box, 'glider')) {
      let t = 0;
      addEventListener('resize', () => { clearTimeout(t); t = setTimeout(move, 160); }, { passive: true });
    }
    requestAnimationFrame(move);
    return move;
  };

  /* ---------- Tilt + spotlight: one pointer writer for .card, .sig and .kpi ---------- */
  M.tilt = () => {
    if (M.reduce || !fine.matches || !M.own(document.documentElement, 'tilt')) return;
    let cur = null;
    const SEL = '.card,.sig,.kpi';
    document.addEventListener('pointermove', (e) => {
      const el = e.target.closest && e.target.closest(SEL);
      if (el !== cur) {
        if (cur) { cur.style.removeProperty('--rx'); cur.style.removeProperty('--ry'); }
        cur = el;
      }
      if (!el) return;
      const r = el.getBoundingClientRect();
      el.style.setProperty('--mx', `${(e.clientX - r.left).toFixed(1)}px`);
      el.style.setProperty('--my', `${(e.clientY - r.top).toFixed(1)}px`);
      if (!el.classList.contains('kpi')) {
        el.style.setProperty('--ry', `${(((e.clientX - r.left) / r.width - 0.5) * 7).toFixed(2)}deg`);
        el.style.setProperty('--rx', `${(-((e.clientY - r.top) / r.height - 0.5) * 7).toFixed(2)}deg`);
      }
    }, { passive: true });
    document.addEventListener('pointerout', (e) => {
      const el = e.target.closest && e.target.closest(SEL);
      if (el && !el.contains(e.relatedTarget)) { el.style.removeProperty('--rx'); el.style.removeProperty('--ry'); }
    }, { passive: true });
  };

  /* ---------- Hero box: levitation parallax + subtle 3D pointer tilt, one loop ---------- */
  M.parallax = () => {
    const box = $('.float-layer .ogbox3d');
    if (!box || M.reduce || !M.own(box, 'parallax')) return;
    let raf = 0, px = 0, py = 0;
    const draw = () => {
      raf = 0;
      box.style.transform = `translate3d(${(px * 18).toFixed(1)}px,${(py * 14).toFixed(1)}px,0) rotateX(${(-py * 10).toFixed(2)}deg) rotateY(${(px * 12).toFixed(2)}deg)`;
      box.style.opacity = String(Math.max(0.35, 0.96 - window.scrollY / 900));
    };
    addEventListener('pointermove', (e) => { px = e.clientX / innerWidth - 0.5; py = e.clientY / innerHeight - 0.5; if (!raf) raf = requestAnimationFrame(draw); }, { passive: true });
    addEventListener('scroll', () => { if (!raf) raf = requestAnimationFrame(draw); }, { passive: true });
    draw();
  };

  /* ---------- Wipe: the ONE circle transition (theme toggle and console tab change) ---------- */
  M.wipe = (target, x, y, mutate) => {
    const el = target || document.documentElement;
    if (M.reduce) { if (mutate) mutate(); return null; }
    const cx = x ?? innerWidth / 2, cy = y ?? innerHeight / 2;
    const r = Math.hypot(Math.max(cx, innerWidth - cx), Math.max(cy, innerHeight - cy));
    if (el === document.documentElement && document.startViewTransition) {
      const t = document.startViewTransition(() => { if (mutate) mutate(); });
      t.ready.then(() => document.documentElement.animate(
        { clipPath: [`circle(0 at ${cx}px ${cy}px)`, `circle(${r}px at ${cx}px ${cy}px)`] },
        { duration: 700, easing: 'cubic-bezier(.22,.8,.24,1)', pseudoElement: '::view-transition-new(root)' }
      )).catch(() => {});
      return t;
    }
    if (mutate) mutate();
    if (el && el.animate) el.animate({ clipPath: [`circle(0 at ${cx}px ${cy}px)`, `circle(${r}px at ${cx}px ${cy}px)`] }, { duration: 700, easing: 'cubic-bezier(.22,.8,.24,1)' });
    return null;
  };

  /* ---------- Named sequences: each element runs each sequence once at a time ---------- */
  const seqs = new WeakMap();
  M.sequence = (name, el, opts = {}) => {
    if (!el || M.reduce) return null;
    if (seqs.get(el) === name) return null;
    seqs.set(el, name);
    setTimeout(() => { if (seqs.get(el) === name) seqs.delete(el); }, 1400);
    if (name === 'cart-land') {
      M.play(el, [{ transform: 'scale(1)' }, { transform: 'scale(1.2,.84)', offset: 0.18 }, { transform: 'scale(.92,1.08)', offset: 0.42 }, { transform: 'scale(1.04,.97)', offset: 0.7 }, { transform: 'scale(1)' }], { duration: 700, easing: 'ease-out' });
      const ring = document.createElement('span');
      ring.className = 'og-ring-hit';
      ring.setAttribute('aria-hidden', 'true');
      if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
      el.appendChild(ring);
      setTimeout(() => ring.remove(), 700);
      return M.splashAt(el); // a splash of droplets, straight from the logo
    }
    if (name === 'celebrate') {
      // The logo comes alive: the cube opens, confetti and a wax seal spark.
      const cube = $('.float-layer .cube');
      if (cube) { cube.classList.remove('open'); void cube.offsetWidth; cube.classList.add('open'); setTimeout(() => cube.classList.remove('open'), 1400); }
      const card = $('#modalCard');
      if (card) M.stagger($$(':scope > :not(.lhm-seal)', card), [{ transform: 'translateY(1.2rem)', opacity: 0 }, { transform: 'none', opacity: 1 }], { delay: 260, gap: 70, spring: 'snap' });
      if (cube) M.splashAt(cube);
      // A soft gold veil pulses once, then a second volley drifts in from the other side.
      let veil = document.getElementById('ogflash');
      if (!veil) { veil = document.createElement('div'); veil.id = 'ogflash'; veil.setAttribute('aria-hidden', 'true'); document.body.appendChild(veil); }
      M.play(veil, [{ opacity: 0 }, { opacity: 0.85, offset: 0.35 }, { opacity: 0 }], { duration: 700, easing: 'ease-out' });
      M.confetti(innerWidth / 2, innerHeight * 0.3);
      setTimeout(() => M.confetti(innerWidth * 0.72, innerHeight * 0.44), 420);
      M.haptic([14, 70, 28]);
      const seal = $('.lhm-seal');
      if (seal) setTimeout(() => { if (seal.isConnected) M.burstAt(seal, { count: 30, speed: 7, size: 3, life: 42 }); }, 900);
      return null;
    }
    if (name === 'arrive') {
      el.classList.add('arrive');
      M.play(el, [{ transform: 'translateY(-3.5rem) scale(.82) rotate(-3deg)', opacity: 0 }, { transform: 'none', opacity: 1 }], { spring: 'bounce' });
      M.haptic([30, 50, 30]);
      setTimeout(() => { if (el.isConnected) M.burstAt(el, { count: 34, speed: 7, size: 3, life: 48 }); }, 260);
      // Hot off the kitchen: steam rises off the card and the New-column counter pulses.
      setTimeout(() => { if (el.isConnected) M.steamAt(el); }, 420);
      if (opts.pulse) setTimeout(() => M.pop(opts.pulse, 1.5), 320);
      return null;
    }
    if (name === 'tab') {
      if (opts.title) M.rise(opts.title);
      return M.stagger(opts.items || $$(':scope > *', el), [{ transform: 'translateY(1.2rem) scale(.98)', opacity: 0 }, { transform: 'none', opacity: 1 }], { delay: 60, gap: 40, max: 12, spring: 'snap' });
    }
    return null;
  };
  M.celebrate = () => M.sequence('celebrate', document.body);

  /* ---------- Haptics (phones only) ---------- */
  M.haptic = (p = 10) => { try { if (coarse.matches && navigator.vibrate) navigator.vibrate(p); } catch (e) { /* unsupported */ } };

  /* ---------- Toasts leave with a flourish and the stack closes up smoothly ---------- */
  M.dismiss = (el, ms = 300) => {
    if (!el || !el.isConnected) return;
    const box = el.parentElement;
    const gone = () => {
      if (!box || M.reduce) { el.remove(); return; }
      M.flip(box, ':scope > *', (x) => x, () => el.remove(), { enter: false, spring: 'snap' });
    };
    const a = M.play(el, [{ transform: 'none', opacity: 1 }, { transform: 'translateX(2.5rem) scale(.92)', opacity: 0 }], { duration: ms, easing: 'cubic-bezier(.5,0,.75,0)', fill: 'forwards' });
    if (a) a.finished.then(gone, gone); else el.remove();
  };

  /* ---------- Launch splash: the cube assembles, once per session ---------- */
  function splash() {
    if (M.reduce) return;
    try { if (sessionStorage.getItem('ogSplash')) return; sessionStorage.setItem('ogSplash', '1'); } catch (e) { return; }
    const el = document.createElement('div');
    el.id = 'ogsplash';
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = '<div style="display:grid;place-items:center">' +
      '<div class="ogbox3d" style="--s:96px"><div class="ogbox-orbit ogbox-orbit-a"><i></i></div><span class="ogbox-core"></span><div class="cube"><span class="f f1"></span><span class="f f2"></span><span class="f f3"></span><span class="f f4"></span><span class="f f5"></span><span class="f f6"></span></div><div class="ogbox-shadow"></div></div>' +
      '<div class="lbl">OG&nbsp;Box</div></div>';
    document.documentElement.appendChild(el);
    setTimeout(() => el.classList.add('hide'), 800);
    setTimeout(() => el.remove(), 2200);
  }

  /* ---------- Pointer feedback: ink ripple + magnetic pull on primary buttons ---------- */
  const PRESS = '.btn,.add,.act,.chip,.cart-btn,.icon-btn,.seg button,.diet button,#nav button,.cp-item,.step button,.cart-bar button,.pay-btn';
  document.addEventListener('pointerdown', (e) => {
    if (M.reduce || e.button > 0) return;
    const t = e.target.closest && e.target.closest(PRESS);
    if (!t || t.disabled) return;
    const r = t.getBoundingClientRect();
    if (getComputedStyle(t).position === 'static') t.style.position = 'relative';
    const ink = document.createElement('span');
    ink.className = 'lhm-ink';
    ink.setAttribute('aria-hidden', 'true');
    const dot = document.createElement('i');
    const size = Math.hypot(r.width, r.height) * 2;
    dot.style.cssText = `width:${size}px;height:${size}px;left:${e.clientX - r.left - size / 2}px;top:${e.clientY - r.top - size / 2}px`;
    ink.appendChild(dot);
    t.appendChild(ink);
    const a = dot.animate([{ transform: 'scale(0)', opacity: 0.38 }, { transform: 'scale(1)', opacity: 0 }], { duration: 650, easing: M.EXPO });
    a.finished.then(() => ink.remove(), () => ink.remove());
  }, { passive: true });
  const MAG = '.btn.primary,.cart-btn,.cart-bar button';
  document.addEventListener('pointermove', (e) => {
    if (M.reduce || !fine.matches) return;
    const t = e.target.closest && e.target.closest(MAG);
    if (!t) return;
    const r = t.getBoundingClientRect();
    t.style.translate = `${((e.clientX - r.left) / r.width - 0.5) * 8}px ${((e.clientY - r.top) / r.height - 0.5) * 6}px`;
  }, { passive: true });
  document.addEventListener('pointerout', (e) => {
    const t = e.target.closest && e.target.closest(MAG);
    if (t && !t.contains(e.relatedTarget)) t.style.translate = '';
  }, { passive: true });

  // Looping CSS animations (marquee, aurora, orbit) rest while the tab is in the background.
  const vis = () => { document.documentElement.toggleAttribute('data-tabhidden', document.visibilityState === 'hidden'); };
  document.addEventListener('visibilitychange', vis);
  vis();

  /* ---------- Start ---------- */
  function init() {
    splash();
    M.reveal();
    M.countAll();
    M.tilt();
    M.parallax();
    M.progress();
    // Order confirmation: the one celebration, fired when a confirmation dialog opens.
    ['#confirmationModal', '#modal'].forEach((sel) => {
      const d = $(sel);
      if (!d || !('MutationObserver' in window)) return;
      let wasOpen = false;
      const check = () => {
        const open = sel === '#modal' ? !d.hidden : !d.classList.contains('hidden');
        if (open && !wasOpen && (sel === '#modal' ? !!$('.lhm-seal', d) : true)) M.celebrate();
        wasOpen = open;
      };
      new MutationObserver(check).observe(d, { attributes: true, attributeFilter: ['class', 'hidden', 'style'] });
      check();
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.LHM = M;
})();





