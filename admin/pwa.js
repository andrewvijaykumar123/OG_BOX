if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  const sw = navigator.serviceWorker;
  const hadCtrl = !!sw.controller;
  let reloading = false, lastChk = 0;
  sw.addEventListener('controllerchange', () => {
    if (!hadCtrl || reloading) return;
    reloading = true;
    location.reload();
  });
  window.addEventListener('load', () => {
    sw.register('sw.js', { scope: './', updateViaCache: 'none' }).then((reg) => {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && Date.now() - lastChk > 60000) {
          lastChk = Date.now();
          reg.update().catch(() => {});
        }
      });
    }).catch(() => {});
  });
}

// Install suggestion: shown only when the app is not already installed on this device.
(() => {
  const APP = 'OG Box Admin', KEY = 'og.pwa.admin', SNOOZE = 7 * 864e5, ls = window.localStorage;
  const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const snoozed = () => Date.now() - Number(ls.getItem(KEY + '.snooze') || 0) < SNOOZE;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) && !window.MSStream;
  let deferred = null, bar = null;
  const btns = () => document.querySelectorAll('[data-pwa-install]');
  const syncBtns = (on) => btns().forEach((b) => { b.hidden = !on; });

  const hide = (snooze) => { if (snooze) ls.setItem(KEY + '.snooze', Date.now()); if (bar) { bar.remove(); bar = null; } };

  const show = (msg, action, force) => {
    if (bar || standalone() || ls.getItem(KEY + '.installed') || (!force && snoozed())) return;
    bar = document.createElement('div');
    bar.setAttribute('role', 'dialog');
    bar.setAttribute('aria-label', 'Install ' + APP);
    bar.style.cssText = 'position:fixed;left:12px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom,0px));max-width:440px;margin:0 auto;z-index:2147483000;display:flex;gap:10px;align-items:center;padding:12px 14px;border-radius:14px;background:var(--card2,#1a1a28);color:var(--text,#fff);border:1px solid var(--accent,#ff6a3d);box-shadow:0 8px 28px rgba(0,0,0,.45);font:14px/1.35 system-ui,sans-serif';
    const text = document.createElement('span');
    text.style.flex = '1';
    text.textContent = msg;
    const btn = (label, primary, fn) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.style.cssText = 'border:0;border-radius:10px;padding:8px 12px;font:inherit;font-weight:600;cursor:pointer;' + (primary ? 'background:var(--accent,#ff6a3d);color:var(--on-gold,#1a0c08)' : 'background:transparent;color:inherit');
      b.onclick = fn;
      return b;
    };
    bar.append(text);
    if (action) bar.append(btn('Install', true, action));
    bar.append(btn(action ? 'Not now' : 'Got it', false, () => hide(true)));
    document.body.append(bar);
  };

  const installed = async () => {
    if (standalone() || ls.getItem(KEY + '.installed')) return true;
    try { return !!(navigator.getInstalledRelatedApps && (await navigator.getInstalledRelatedApps()).length); } catch (e) { return false; }
  };

  const promptInstall = async () => {
    if (deferred) {
      const p = deferred; deferred = null; syncBtns(false); hide(false);
      p.prompt();
      const { outcome } = await p.userChoice;
      if (outcome === 'dismissed') ls.setItem(KEY + '.snooze', Date.now());
    } else if (ios && !standalone()) {
      show('Install ' + APP + ': tap Share, then "Add to Home Screen".', null, true);
    }
  };
  btns().forEach((b) => b.addEventListener('click', promptInstall));

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e;
    installed().then((done) => {
      if (done) return;
      syncBtns(true);
      show('Install ' + APP + ' on this device for faster access.', promptInstall);
    });
  });

  window.addEventListener('appinstalled', () => { ls.setItem(KEY + '.installed', '1'); deferred = null; syncBtns(false); hide(false); });

  // iOS Safari has no install prompt, so explain the manual steps instead.
  if (ios) {
    installed().then((done) => { if (!done) syncBtns(true); });
    window.addEventListener('load', () => setTimeout(() => show('Install ' + APP + ': tap Share, then "Add to Home Screen".'), 3000));
  }
})();
