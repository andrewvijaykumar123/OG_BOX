/* OG Box — Cinematic layer (shared). Count-up stats, fly-to-cart, cursor box,
   tracker light, hero headline wipe, signature reveal. Reduced-motion + fail-safe. */
(() => {
  'use strict';
  const reduce = !!(window.LHM && window.LHM.reduce) || matchMedia('(prefers-reduced-motion: reduce)').matches;
  const fine = matchMedia('(hover: hover) and (pointer: fine)').matches;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  function countUp() {
    const els = $$('[data-count]');
    if (!els.length) return;
    if (reduce) { els.forEach((e) => { e.textContent = e.dataset.count; }); return; }
    const io = new IntersectionObserver((es) => {
      es.forEach((en) => {
        if (!en.isIntersecting) return;
        const el = en.target; io.unobserve(el);
        if (el.__ogCounted) return; el.__ogCounted = true;
        const to = Number(el.dataset.count) || 0; const t0 = performance.now(); const dur = 1000;
        const step = (t) => { const p = Math.min(1, (t - t0) / dur); el.textContent = Math.round(to * (1 - Math.pow(1 - p, 3))); if (p < 1) requestAnimationFrame(step); };
        requestAnimationFrame(step);
      });
    }, { threshold: 0.5 });
    els.forEach((e) => io.observe(e));
  }

  function flyToCart(e) {
    if (reduce) return;
    const btn = e.target.closest && e.target.closest('[data-act="inc"], .add, [data-sig], [data-sheet="inc"]');
    if (!btn) return;
    const cart = $('#cartBtn') || $('#cartBarBtn');
    if (!cart) return;
    const card = btn.closest('.card');
    const sheet = btn.closest('.sheet');
    const src = (card && card.querySelector('.emoji')) || (sheet && sheet.querySelector('.sheet-ico')) || btn.closest('.sig-card');
    const from = (src || btn).getBoundingClientRect();
    const to = cart.getBoundingClientRect();
    if (!from.width) return;
    const dot = document.createElement('div');
    dot.className = 'og-fly';
    dot.textContent = (src && src.textContent) ? src.textContent.trim() : '📦';
    dot.style.left = from.left + 'px'; dot.style.top = from.top + 'px';
    dot.style.fontSize = Math.min(from.width || 34, 40) + 'px';
    document.body.appendChild(dot);
    const dx = (to.left + to.width / 2) - (from.left + from.width / 2);
    const dy = (to.top + to.height / 2) - (from.top + from.height / 2);
    const anim = dot.animate([
      { transform: 'translate(0,0) scale(1) rotate(0deg)', opacity: 1 },
      { transform: 'translate(' + (dx * 0.5) + 'px,' + (dy * 0.5 - 80) + 'px) scale(.8) rotate(160deg)', opacity: 1, offset: 0.55 },
      { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(.2) rotate(320deg)', opacity: 0.2 }
    ], { duration: 650, easing: 'cubic-bezier(.22,.8,.24,1)' });
    const done = () => { dot.remove(); try { if (window.LHM) { LHM.pop && LHM.pop(cart, 1.3); LHM.burstAt && LHM.burstAt(cart, { count: 14, speed: 5, size: 2.4, life: 32 }); } } catch (err) { /* ignore */ } };
    anim.finished.then(done, done);
  }

  function cursorBox() {
    if (!fine || reduce) return;
    const c = document.createElement('div'); c.className = 'og-cursor'; document.body.appendChild(c);
    let x = innerWidth / 2, y = innerHeight / 2, tx = x, ty = y;
    addEventListener('pointermove', (e) => {
      tx = e.clientX; ty = e.clientY;
      const el = e.target.closest && e.target.closest('a,button,.card,input,select,textarea,[data-act],[data-dish],[data-sig]');
      c.classList.toggle('open', !!el);
    }, { passive: true });
    (function loop() { x += (tx - x) * 0.22; y += (ty - y) * 0.22; c.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0) translate(-50%,-50%)'; requestAnimationFrame(loop); })();
  }

  function heroScroll() {
    const box = $('.float-layer .ogbox3d'); if (!box || reduce) return;
    const on = () => { const y = Math.min(1, (window.scrollY || 0) / 600); box.style.opacity = String(0.92 * (1 - y * 0.6)); };
    addEventListener('scroll', on, { passive: true }); on();
  }

  function signatureReveal() {
    const s = $('.signature'); if (!s) return;
    if (reduce) { s.classList.add('og-in'); return; }
    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver((es) => { es.forEach((en) => { if (en.isIntersecting) { s.classList.add('og-in'); io.disconnect(); } }); }, { threshold: 0.15 });
      io.observe(s);
    } else { s.classList.add('og-in'); }
    setTimeout(() => { if (!s.classList.contains('og-in')) s.classList.add('og-in'); }, 2200);
  }

  // fail-safe: ensure the hero headline is never left clipped
  function heroSafety() {
    setTimeout(() => { const h = $('.hero h1.reveal'); if (h && !h.classList.contains('in')) h.classList.add('in'); }, 1400);
  }

  function init() { countUp(); cursorBox(); heroScroll(); signatureReveal(); heroSafety(); document.addEventListener('click', flyToCart, true); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
