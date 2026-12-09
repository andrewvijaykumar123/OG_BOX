/* Legacy-browser guard. Plain ES5 on purpose: it must run on engines that cannot parse the rest of the app
   (older smart-TV browsers, Chromium before 80). If the app has not started once the page has loaded,
   it shows a clear message instead of a blank screen. */
(function () {
  /* WebKit's View Transitions implementation crashes the page on tab and theme switches (reproduced 4/4 in WebKit,
     0/4 with the API off). Every caller feature-detects it, so removing it there only drops the cross-fade. */
  try {
    if (document.startViewTransition && !navigator.userAgentData) {
      Document.prototype.startViewTransition = undefined;
      document.startViewTransition = undefined;
    }
  } catch (e) { /* read-only: leave as is */ }
  var syntaxFailed = false;
  window.addEventListener('error', function (e) {
    if (e && e.message && /SyntaxError|Unexpected token|Unexpected identifier|Invalid or unexpected/i.test(e.message)) syntaxFailed = true;
  });
  function show() {
    if (document.getElementById('lhLegacy')) return;
    var box = document.createElement('div');
    box.id = 'lhLegacy';
    box.setAttribute('role', 'alert');
    box.style.cssText = 'position:fixed;top:0;right:0;bottom:0;left:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:5vmin;background:#0b0b0f;color:#fff;font-family:Arial,Helvetica,sans-serif;text-align:center';
    box.innerHTML = '<div style="max-width:36em"><h1 style="font-size:2em;margin:0 0 .5em">Please update your browser</h1>' +
      '<p style="font-size:1.2em;line-height:1.5;margin:0">This browser is too old to run OG Box. Open this page in the latest Chrome, Edge, Firefox or Safari, ' +
      'or update the browser or software on this device (TV, tablet or phone) and try again.</p></div>';
    document.documentElement.appendChild(box);
  }
  window.addEventListener('load', function () {
    setTimeout(function () { if (!window.LH) show(); }, syntaxFailed ? 0 : 6000);
  });
})();
