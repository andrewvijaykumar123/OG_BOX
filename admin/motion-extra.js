/* OG Box — Motion Pack v2 (additive). Identical in storefront & admin. Respects reduced motion. */
(() => {
  'use strict';
  document.documentElement.classList.add('og-js');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  function splash() {
    if (reduce) return;
    try { if (sessionStorage.getItem('ogSplash')) return; sessionStorage.setItem('ogSplash', '1'); } catch (e) { /* ignore */ }
    const el = document.createElement('div');
    el.id = 'ogsplash';
    el.innerHTML = '<div style="display:grid;place-items:center">' +
      '<div class="ogbox3d" style="--s:96px"><div class="cube"><span class="f f1"></span><span class="f f2"></span><span class="f f3"></span><span class="f f4"></span><span class="f f5"></span><span class="f f6"></span></div><div class="ogbox-shadow"></div></div>' +
      '<div class="lbl">OG&nbsp;Box</div></div>';
    document.documentElement.appendChild(el);
    const hide = () => { el.classList.add('hide'); setTimeout(() => el.remove(), 600); };
    setTimeout(hide, 800);
    setTimeout(() => { if (el.parentNode) el.remove(); }, 2200);
  }

  function tilt() {
    if (reduce || matchMedia('(hover: none)').matches) return;
    document.addEventListener('pointermove', (e) => {
      const el = e.target.closest && e.target.closest('.card');
      if (!el) return;
      const r = el.getBoundingClientRect();
      const mx = (e.clientX - r.left) / r.width, my = (e.clientY - r.top) / r.height;
      el.style.setProperty('--mx', (mx * 100).toFixed(1) + '%');
      el.style.setProperty('--my', (my * 100).toFixed(1) + '%');
      el.style.setProperty('--ry', ((mx - 0.5) * 8).toFixed(2) + 'deg');
      el.style.setProperty('--rx', ((0.5 - my) * 8).toFixed(2) + 'deg');
    }, { passive: true });
    document.addEventListener('pointerout', (e) => {
      const el = e.target.closest && e.target.closest('.card');
      if (el && !el.contains(e.relatedTarget)) { el.style.setProperty('--rx', '0deg'); el.style.setProperty('--ry', '0deg'); }
    }, { passive: true });
  }

  function catReveal() {
    const apply = (c) => c.classList.add('og-in');
    const cats = $$('.cat');
    if (reduce) { cats.forEach(apply); return; }
    let io = null;
    if ('IntersectionObserver' in window) {
      io = new IntersectionObserver((es) => { es.forEach((en) => { if (en.isIntersecting) { apply(en.target); io.unobserve(en.target); } }); }, { threshold: 0.12 });
      cats.forEach((c) => io.observe(c));
    } else { cats.forEach(apply); }
    const root = $('#menuRoot');
    if (root && io) {
      const mo = new MutationObserver(() => { $$('.cat', root).forEach((c) => { if (!c.classList.contains('og-in')) io.observe(c); }); });
      mo.observe(root, { childList: true, subtree: true });
    }
    // safety net: never leave categories hidden
    setTimeout(() => { $$('.cat').forEach(apply); }, 2600);
  }

  function heroParallax() {
    const box = $('.float-layer .ogbox3d');
    if (!box || reduce) return;
    addEventListener('pointermove', (e) => {
      const dx = (e.clientX / window.innerWidth - 0.5), dy = (e.clientY / window.innerHeight - 0.5);
      box.style.transform = 'translate3d(' + (dx * 16).toFixed(1) + 'px,' + (dy * 12).toFixed(1) + 'px,0)';
    }, { passive: true });
  }

  function kpiPop() {
    const bs = $$('.kpi b');
    if (!bs.length) return;
    const mo = new MutationObserver((muts) => {
      muts.forEach((m) => {
        let el = m.target; if (el.nodeType === 3) el = el.parentElement;
        if (el && el.classList) { el.classList.remove('og-tick'); void el.offsetWidth; el.classList.add('og-tick'); }
      });
    });
    bs.forEach((el) => mo.observe(el, { childList: true, characterData: true, subtree: true }));
  }

  function celebrate() {
    const modal = document.getElementById('confirmationModal');
    if (!modal) return;
    let wasOpen = false;
    const check = () => {
      const open = !modal.classList.contains('hidden');
      if (open && !wasOpen) {
        const card = modal.querySelector('.modal-card');
        if (card) { card.classList.remove('og-pop'); void card.offsetWidth; card.classList.add('og-pop'); }
        try { if (window.OGBOX && OGBOX.open) OGBOX.open(); } catch (e) { /* ignore */ }
      }
      wasOpen = open;
    };
    new MutationObserver(check).observe(modal, { attributes: true, attributeFilter: ['class', 'hidden', 'style'] });
    check();
  }

  function init() { splash(); tilt(); catReveal(); heroParallax(); kpiPop(); celebrate(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
