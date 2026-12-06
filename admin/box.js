/* OG Box — identity helper (identical in storefront & admin).
   Mounts the signature 3D box and keeps the topbar edge state. Scroll progress is owned
   by motion.js (one bar, one loop), so it is not duplicated here. */
(() => {
  'use strict';
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  function boxMarkup() {
    return '<div class="ogbox3d" aria-hidden="true">' +
      '<div class="ogbox-orbit ogbox-orbit-a"><i></i></div>' +
      '<div class="ogbox-orbit ogbox-orbit-b"><i></i></div>' +
      '<span class="ogbox-core"></span>' +
      '<div class="cube">' +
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
  // The cube opens on its own; the celebration sequence (motion.js) supplies the confetti once.
  window.OGBOX.open = () => {
    const cube = document.querySelector('.float-layer .cube');
    if (cube && !reduce) {
      cube.classList.remove('open'); void cube.offsetWidth; cube.classList.add('open');
      setTimeout(() => cube.classList.remove('open'), 1400);
    }
  };

  function topbar() {
    const tb = document.getElementById('topbar');
    if (!tb) return;
    const on = () => tb.classList.toggle('scrolled', (window.scrollY || 0) > 8);
    addEventListener('scroll', on, { passive: true });
    on();
  }

  function init() { mountBox(); topbar(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
