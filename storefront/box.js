/* OG Box — motion & identity helper (identical in storefront & admin).
   Adds the signature 3D box, scroll progress, card spotlight and topbar state.
   All effects are additive, guarded, and respect prefers-reduced-motion. */
(() => {
  'use strict';
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  function boxMarkup() {
    return '<div class="ogbox3d" aria-hidden="true"><div class="cube">' +
      '<span class="f f1"></span><span class="f f2"></span><span class="f f3"></span>' +
      '<span class="f f4"></span><span class="f f5"></span><span class="f f6"></span>' +
      '</div><div class="ogbox-shadow"></div></div>';
  }

  function mountBox() {
    const fl = document.getElementById('floaters');
    if (fl && !fl.querySelector('.ogbox3d')) {
      const t = document.createElement('div');
      t.innerHTML = boxMarkup();
      fl.appendChild(t.firstChild);
    }
  }

  window.OGBOX = window.OGBOX || {};
  window.OGBOX.open = (x, y) => {
    const cube = document.querySelector('.float-layer .cube');
    if (cube && !reduce) {
      cube.classList.remove('open'); void cube.offsetWidth; cube.classList.add('open');
      setTimeout(() => cube.classList.remove('open'), 1400);
    }
    try { if (window.LHM && LHM.confetti) LHM.confetti(x, y); } catch (e) { /* ignore */ }
  };

  function progress() {
    let el = document.getElementById('ogprogress');
    if (!el) { el = document.createElement('div'); el.id = 'ogprogress'; document.body.appendChild(el); }
    const doc = document.documentElement;
    let raf = 0;
    const draw = () => {
      raf = 0;
      const max = doc.scrollHeight - doc.clientHeight;
      el.style.transform = 'scaleX(' + (max > 0 ? Math.min(1, doc.scrollTop / max) : 0) + ')';
    };
    const on = () => { if (!raf) raf = requestAnimationFrame(draw); };
    addEventListener('scroll', on, { passive: true });
    addEventListener('resize', on, { passive: true });
    draw();
  }

  function spotlight() {
    if (matchMedia('(hover: none)').matches) return;
    document.addEventListener('pointermove', (e) => {
      const el = e.target && e.target.closest && e.target.closest('.card');
      if (!el) return;
      const r = el.getBoundingClientRect();
      el.style.setProperty('--mx', ((e.clientX - r.left) / r.width * 100).toFixed(1) + '%');
      el.style.setProperty('--my', ((e.clientY - r.top) / r.height * 100).toFixed(1) + '%');
    }, { passive: true });
  }

  function topbar() {
    const tb = document.getElementById('topbar');
    if (!tb) return;
    const on = () => tb.classList.toggle('scrolled', (window.scrollY || 0) > 8);
    addEventListener('scroll', on, { passive: true });
    on();
  }

  function init() { mountBox(); progress(); spotlight(); topbar(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
