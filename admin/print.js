/* OG Box thermal printing: one receipt model (ops) rendered three ways: ESC/POS bytes (Bluetooth, USB, RawBT), HTML (browser print and preview) and plain text (tests).
   Paper: 58 mm (384 dots) and 80 mm (576 dots, RETSOL RTP-81). Font A is 12 dots wide (32/48 columns), font B 9 dots wide (42/64 columns). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LHPrint = factory();
})(typeof self !== 'undefined' ? self : this, () => {
  'use strict';

  const PAPER = { 58: { a: 32, b: 42, dots: 384, printMm: 48 }, 80: { a: 48, b: 64, dots: 576, printMm: 72 } };
  const DEFAULTS = {
    preset: 'desk80', paper: 80, cols: 0, font: 'a', layout: 'standard', cur: 'Rs.', codepage: 'pc437', cut: 'partial', feed: 3, copies: 1,
    drawer: false, logo: false, qr: true, kitchen: true, transport: 'auto', margin: 0, spacing: 0, words: false
  };
  /* Starting points for the common Indian printers; every value can still be changed afterwards. */
  const PRESETS = {
    mobile58: { label: 'Mobile 58 mm (Bluetooth), compact', paper: 58, font: 'a', layout: 'compact', cut: 'none', feed: 4, transport: 'auto' },
    mobile58b: { label: 'Mobile 58 mm, small font (42 columns)', paper: 58, font: 'b', layout: 'standard', cut: 'none', feed: 4, transport: 'auto' },
    mobile80: { label: 'Mobile 80 mm (Bluetooth)', paper: 80, font: 'a', layout: 'standard', cut: 'none', feed: 4, transport: 'auto' },
    desk80: { label: 'Counter 80 mm (RETSOL RTP-81 and similar)', paper: 80, font: 'a', layout: 'standard', cut: 'partial', feed: 3, transport: 'auto' },
    desk80b: { label: 'Counter 80 mm, detailed (64 columns)', paper: 80, font: 'b', layout: 'detailed', cut: 'partial', feed: 3, transport: 'auto' }
  };
  const CODEPAGES = { pc437: 0, pc858: 19, wpc1252: 16 };

  const clampInt = (v, lo, hi, d) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
  function normCfg(c) {
    const m = { ...DEFAULTS, ...(c || {}) };
    return {
      ...m, paper: m.paper === 58 ? 58 : 80, font: m.font === 'b' ? 'b' : 'a', layout: ['compact', 'standard', 'detailed'].includes(m.layout) ? m.layout : 'standard',
      cols: m.cols ? clampInt(m.cols, 16, 80, 0) : 0, cur: ['Rs.', '₹', ''].includes(m.cur) ? m.cur : 'Rs.', codepage: Object.hasOwn(CODEPAGES, m.codepage) ? m.codepage : 'pc437',
      cut: ['none', 'partial', 'full'].includes(m.cut) ? m.cut : 'partial', feed: clampInt(m.feed, 0, 12, 3), copies: clampInt(m.copies, 1, 5, 1),
      margin: clampInt(m.margin, 0, 10, 0), spacing: clampInt(m.spacing, 0, 40, 0), transport: ['auto', 'bt', 'usb', 'rawbt', 'browser'].includes(m.transport) ? m.transport : 'auto'
    };
  }
  const colsOf = (cfg) => cfg.cols || PAPER[cfg.paper][cfg.font];

  /* ---------- Text helpers (pure) ---------- */
  const num = (n) => (Number.isInteger(n) ? n.toLocaleString('en-IN') : n.toFixed(2));
  function wrap(s, w) {
    const out = [];
    let line = '';
    for (let word of String(s ?? '').trim().split(/\s+/).filter(Boolean)) {
      while (word.length > w) {
        if (line) { out.push(line); line = ''; }
        out.push(word.slice(0, w)); word = word.slice(w);
      }
      if (!line) line = word;
      else if (line.length + 1 + word.length <= w) line += ` ${word}`;
      else { out.push(line); line = word; }
    }
    if (line) out.push(line);
    return out.length ? out : [''];
  }
  const two = (l, r, w) => {
    r = String(r);
    l = String(l);
    if (l.length + r.length + 1 > w) l = l.slice(0, Math.max(0, w - r.length - 1));
    return l + ' '.repeat(Math.max(1, w - l.length - r.length)) + r;
  };
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function stamp(ts) {
    const d = new Date(ts + 330 * 60000);
    const h = d.getUTCHours();
    return `${String(d.getUTCDate()).padStart(2, '0')} ${MON[d.getUTCMonth()]} ${String(d.getUTCFullYear()).slice(2)} ${String(h % 12 || 12).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
  }
  const serveOf = (o) => (o.svc === 'take' ? 'Takeaway' : o.svc === 'deliver' ? 'Delivery' : `Dine-in${o.tbl ? ` T${o.tbl}` : ''}`);
  const payOf = (o) => (o.src === 'counter' ? { cash: 'Cash', upi: 'UPI', card: 'Card' }[o.pm] || 'Cash' : o.pay === 'upi' ? 'UPI' : o.svc === 'deliver' ? 'Cash on delivery' : 'Pay at counter');

  /* Totals rows [label, value] for a bill, in rupees (numbers). */
  function totalsRows(LH, o) {
    const sub = o.it.reduce((s, [id, q]) => s + LH.unit(o, id) * q, 0);
    if (o.src !== 'counter') return { rows: [['Subtotal', sub], ...(o.svc === 'deliver' ? [['Delivery', o.fee || 0]] : [])], total: o.total };
    const t = LH.counterTotals(sub, o.disc, o.gr, o.gx);
    const rows = [['Subtotal', sub]];
    if (t.disc) rows.push([o.cp ? `Coupon ${o.cp}` : 'Discount', -t.disc]);
    if (t.rate) rows.push(['Taxable', t.base], [`CGST ${t.rate / 2}%`, t.cgst], [`SGST ${t.rate / 2}%`, t.sgst]);
    return { rows, total: o.total };
  }

  /* ---------- Receipt model ---------- */
  // kind 'escpos' always prints "Rs." (most printers have no rupee glyph); 'html' may use the real symbol.
  function receiptOps(LH, o, ctx = {}) {
    const cfg = normCfg(ctx.cfg);
    const B = ctx.biz || {};
    const kind = ctx.kind || 'html';
    const cols = colsOf(cfg);
    const cur = cfg.cur === '₹' && kind !== 'html' ? 'Rs.' : cfg.cur;
    const money = (n) => `${n < 0 ? '-' : ''}${cur}${cur === 'Rs.' ? ' ' : ''}${num(Math.abs(n))}`;
    const L = [];
    const half = Math.floor(cols / 2);
    const t = (s, p = {}) => wrap(s, p.z === 2 ? half : cols).forEach((x) => L.push({ k: 't', s: x, a: p.a || 'l', b: !!p.b, z: p.z || 1 }));
    const row = (l, r, p = {}) => L.push({ k: 't', s: two(l, r, p.z === 2 ? half : cols), a: 'l', b: !!p.b, z: p.z || 1 });
    const sep = (ch = '-') => L.push({ k: 't', s: ch.repeat(cols), a: 'l', b: false, z: 1 });
    const counter = o.src === 'counter';
    const gst = counter && o.gr;

    if (cfg.logo) L.push({ k: 'logo' });
    const name = B.name || 'OG Box';
    t(name, { a: 'c', b: true, z: name.length <= half ? 2 : 1 });
    if (B.addr) t(B.addr, { a: 'c' });
    if (B.ph) t(`Ph: ${B.ph}`, { a: 'c' });
    if (gst && B.gstin) t(`GSTIN: ${B.gstin}`, { a: 'c' });
    if (B.fssai) t(`FSSAI: ${B.fssai}`, { a: 'c' });
    sep();
    t(gst ? 'TAX INVOICE' : 'BILL', { a: 'c', b: true });
    row('Bill no:', o.bn || o.id);
    row('Date:', stamp(o.ts));
    row('Type:', serveOf(o));
    if (o.p || (o.n && o.n !== 'Walk-in')) t(`Customer: ${[o.n, o.p].filter(Boolean).join(' ')}`);
    sep();

    const amtW = cols >= 40 ? 9 : 7;
    const qtyW = 3;
    if (cfg.layout === 'standard') {
      row('Item' + ' '.repeat(Math.max(0, cols - 4 - qtyW - amtW - 2)), `${'Qty'.padStart(qtyW)} ${'Amt'.padStart(amtW)}`, { b: true });
    }
    o.it.forEach(([id, q]) => {
      const nm = LH.ITEMS.get(id).name;
      const rate = LH.unit(o, id);
      const amt = num(rate * q);
      if (cfg.layout === 'compact') {
        const lines = wrap(`${q} ${nm}`, cols - amtW - 1);
        lines.forEach((x, i) => L.push({ k: 't', s: i === 0 ? two(x, amt, cols) : `  ${x}`, a: 'l', b: false, z: 1 }));
      } else if (cfg.layout === 'standard') {
        const nameW = cols - qtyW - amtW - 2;
        wrap(nm, nameW).forEach((x, i) => L.push({ k: 't', s: i === 0 ? `${x.padEnd(nameW)} ${String(q).padStart(qtyW)} ${amt.padStart(amtW)}` : x, a: 'l', b: false, z: 1 }));
      } else {
        wrap(nm, cols).forEach((x) => L.push({ k: 't', s: x, a: 'l', b: false, z: 1 }));
        row(`  ${q} x ${num(rate)}`, amt);
      }
    });
    sep();
    const tt = totalsRows(LH, o);
    tt.rows.forEach(([l, v]) => row(l, money(v)));
    const totalTxt = money(tt.total);
    const big = 'TOTAL'.length + totalTxt.length + 1 <= half;
    sep('=');
    row('TOTAL', totalTxt, { b: true, z: big ? 2 : 1 });
    sep('=');
    if (gst && !o.gx) t('GST included in prices', { a: 'c' });
    row(ctx.paid === false ? 'Payment due' : 'Paid by', payOf(o));
    if (o.tn) { row('Cash given', money(o.tn)); row('Change', money(o.tn - o.total)); }
    if (cfg.words && LH.rupeesInWords) t(LH.rupeesInWords(o.total));
    if (o.nt) t(`Note: ${o.nt}`);
    sep();
    if (B.ft) t(B.ft, { a: 'c' });
    if (cfg.qr && B.upi && ctx.paid === false) {
      t('Scan to pay', { a: 'c' });
      L.push({ k: 'qr', d: `upi://pay?pa=${B.upi}&pn=${encodeURIComponent(name)}&am=${o.total}&cu=INR&tn=${encodeURIComponent(o.bn || o.id)}` });
    }
    return finish(L, cfg, ctx);
  }

  /* Kitchen ticket: big token, service and items with quantities, no prices. */
  function kitchenOps(LH, o, ctx = {}) {
    const cfg = normCfg(ctx.cfg);
    const cols = colsOf(cfg);
    const half = Math.floor(cols / 2);
    const L = [];
    const t = (s, p = {}) => wrap(s, p.z === 2 ? half : cols).forEach((x) => L.push({ k: 't', s: x, a: p.a || 'l', b: !!p.b, z: p.z || 1 }));
    t('KITCHEN ORDER', { a: 'c', b: true });
    t((o.bn || o.id).replace(/^OGC\/\d+\//, '#'), { a: 'c', b: true, z: 2 });
    t(`${serveOf(o)}  ${stamp(o.ts)}`, { a: 'c' });
    if (o.svc === 'deliver') { t(`${o.n} ${o.p}`); t(o.addr); }
    L.push({ k: 't', s: '-'.repeat(cols), a: 'l', b: false, z: 1 });
    o.it.forEach(([id, q]) => t(`${q} x ${LH.ITEMS.get(id).name}`, { b: true }));
    if (o.nt) { L.push({ k: 't', s: '-'.repeat(cols), a: 'l', b: false, z: 1 }); t(`Note: ${o.nt}`); }
    return finish(L, cfg, { ...ctx, drawer: false });
  }

  function finish(L, cfg, ctx) {
    L.push({ k: 'feed', n: cfg.feed });
    if (cfg.cut !== 'none') L.push({ k: 'cut', full: cfg.cut === 'full' });
    if (cfg.drawer && ctx.drawer) L.push({ k: 'drawer' });
    return L;
  }

  /* A one-page test: ruler for the column count, alignment, sizes and a QR, to choose paper width, font and layout. */
  function testOps(ctx = {}) {
    const cfg = normCfg(ctx.cfg);
    const cols = colsOf(cfg);
    const L = [];
    const t = (s, a = 'l', b = false, z = 1) => L.push({ k: 't', s, a, b, z });
    t('PRINTER TEST', 'c', true, 2);
    t(`${cfg.paper} mm, ${cols} columns, font ${cfg.font.toUpperCase()}`, 'c');
    t('1234567890'.repeat(8).slice(0, cols));
    t('|' + ' '.repeat(Math.max(0, cols - 2)) + '|');
    t('Left'); t('Centre', 'c'); t('Right', 'r');
    t('Bold text', 'l', true);
    t(two('Item', 'Rs. 100', cols));
    t('Rs. 1,250', 'c', true, 2);
    t('Rupee sign: \u20B9', 'l');
    L.push({ k: 'qr', d: 'https://ayini-1q7.pages.dev/' });
    t('If the ruler wraps, pick fewer columns or the other font.', 'l');
    return finish(L, cfg, { drawer: false });
  }

  /* ---------- Renderers ---------- */
  const escHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function toText(ops, cols = 48) {
    return ops.map((x) => {
      if (x.k === 't') return x.a === 'c' ? x.s.padStart(Math.floor((cols * (x.z === 2 ? 0.5 : 1) + x.s.length) / 2)) : x.a === 'r' ? x.s.padStart(cols) : x.s;
      return x.k === 'qr' ? `[QR ${x.d}]` : x.k === 'cut' ? '--8<--' : x.k === 'feed' ? '' : x.k === 'logo' ? '[LOGO]' : '';
    }).join('\n');
  }

  /* qrSrc(text) returns an image data URL (window.LH_QR in the console). preview: scaled for the settings screen instead of the paper. */
  function toHtml(ops, cfgIn, opt = {}) {
    const cfg = normCfg(cfgIn);
    const cols = colsOf(cfg);
    const p = PAPER[cfg.paper];
    const mm = Math.max(20, p.printMm - 2 * cfg.margin);
    const size = opt.preview ? '11px' : `${(mm / cols / 0.6).toFixed(3)}mm`;
    const width = opt.preview ? `${(cols * 0.6 * 11).toFixed(1)}px` : `${mm}mm`;
    const qr = opt.qrSrc || ((typeof window !== 'undefined' && window.LH_QR) || null);
    const out = ops.map((x) => {
      if (x.k === 't') {
        const style = `text-align:${x.a === 'c' ? 'center' : x.a === 'r' ? 'right' : 'left'};${x.b ? 'font-weight:700;' : ''}${x.z === 2 ? 'font-size:2em;line-height:1.1;' : ''}`;
        return `<div style="${style}">${escHtml(x.s) || '&nbsp;'}</div>`;
      }
      if (x.k === 'qr') return qr ? `<div style="text-align:center"><img alt="QR" src="${escHtml(qr(x.d))}" style="width:${opt.preview ? 90 : Math.min(30, mm - 4)}${opt.preview ? 'px' : 'mm'};image-rendering:pixelated"></div>` : '';
      if (x.k === 'logo') return '<div style="text-align:center"><img alt="" src="assets/icon-192.png" style="width:16mm;filter:grayscale(1) contrast(2)"></div>';
      if (x.k === 'feed') return `<div style="height:${x.n * 1.2}em"></div>`;
      if (x.k === 'cut') return opt.preview ? '<div style="border-top:1px dashed #888;margin:4px 0"></div>' : '<div class="rc-cut"></div>';
      return '';
    }).join('');
    return `<div class="rc" style="width:${width};margin:0 auto;font:${size}/1.25 'Courier New',Courier,monospace;white-space:pre;color:#000;overflow:hidden">${out}</div>`;
  }

  const FOLD = { '\u20B9': 'Rs.', '\u00D7': 'x', '\u2013': '-', '\u2014': '-', '\u2018': "'", '\u2019': "'", '\u201C': '"', '\u201D': '"', '\u00B7': '.', '\u2022': '*', '\u2026': '...' };
  function encodeText(s, cp) {
    const out = [];
    for (const ch of String(s)) {
      const c = ch.codePointAt(0);
      if (c >= 32 && c < 127) { out.push(c); continue; }
      if (cp === 'wpc1252' && c >= 160 && c < 256) { out.push(c); continue; }
      const f = FOLD[ch] ?? ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      for (const g of f) out.push(g.codePointAt(0) >= 32 && g.codePointAt(0) < 127 ? g.codePointAt(0) : 63);
    }
    return out;
  }
  const needsRaster = (s) => /[\u0900-\u1FFF\u3000-\uFFEF]/.test(String(s));

  // 1-bit raster (GS v 0) from RGBA pixels: dark pixels print.
  function rasterBytes(rgba, w, h) {
    const rb = Math.ceil(w / 8);
    const out = [0x1d, 0x76, 0x30, 0, rb & 255, rb >> 8, h & 255, h >> 8];
    for (let y = 0; y < h; y++) {
      for (let bx = 0; bx < rb; bx++) {
        let byte = 0;
        for (let k = 0; k < 8; k++) {
          const x = bx * 8 + k;
          if (x >= w) continue;
          const i = (y * w + x) * 4;
          const a = rgba[i + 3] / 255;
          const lum = (0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]) * a + 255 * (1 - a);
          if (lum < 150) byte |= 0x80 >> k;
        }
        out.push(byte);
      }
    }
    return out;
  }
  const canvasOk = () => typeof document !== 'undefined' && !!document.createElement;
  function textRaster(s, dots, bold, z) {
    const px = z === 2 ? 44 : 24;
    const c = document.createElement('canvas');
    c.width = dots; c.height = px + 8;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = '#000'; g.font = `${bold ? 'bold ' : ''}${px}px "Noto Sans Tamil","Nirmala UI",sans-serif`; g.textBaseline = 'top';
    g.fillText(s, 0, 2);
    return rasterBytes(g.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
  }
  async function logoRaster(dots) {
    const img = new Image();
    img.src = 'assets/icon-192.png';
    await img.decode();
    const w = Math.min(160, dots);
    const h = Math.round((img.naturalHeight / img.naturalWidth) * w);
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); g.drawImage(img, 0, 0, w, h);
    return rasterBytes(g.getImageData(0, 0, w, h).data, w, h);
  }

  const ESC = 0x1b; const GS = 0x1d;
  const qrCmd = (data) => {
    const d = [...encodeText(data, 'pc437')];
    const n = d.length + 3;
    return [GS, 0x28, 0x6b, 4, 0, 0x31, 0x41, 0x32, 0, GS, 0x28, 0x6b, 3, 0, 0x31, 0x43, 6, GS, 0x28, 0x6b, 3, 0, 0x31, 0x45, 0x31,
      GS, 0x28, 0x6b, n & 255, n >> 8, 0x31, 0x50, 0x30, ...d, GS, 0x28, 0x6b, 3, 0, 0x31, 0x51, 0x30];
  };

  /* ESC/POS bytes for a list of ops. Async only because Indian-script lines and the logo are drawn to a canvas. */
  async function toEscPos(ops, cfgIn) {
    const cfg = normCfg(cfgIn);
    const dots = PAPER[cfg.paper].dots;
    const b = [ESC, 0x40, ESC, 0x74, CODEPAGES[cfg.codepage], ESC, 0x4d, cfg.font === 'b' ? 1 : 0];
    if (cfg.spacing) b.push(ESC, 0x33, cfg.spacing);
    let align = 0;
    const setAlign = (a) => { if (a !== align) { align = a; b.push(ESC, 0x61, a); } };
    for (const x of ops) {
      if (x.k === 't') {
        setAlign(x.a === 'c' ? 1 : x.a === 'r' ? 2 : 0);
        if (canvasOk() && needsRaster(x.s)) { b.push(...textRaster(x.s, dots, x.b, x.z)); continue; }
        b.push(ESC, 0x45, x.b ? 1 : 0, GS, 0x21, x.z === 2 ? 0x11 : 0, ...encodeText(x.s, cfg.codepage), 0x0a, ESC, 0x45, 0, GS, 0x21, 0);
      } else if (x.k === 'qr') { setAlign(1); b.push(...qrCmd(x.d), 0x0a); setAlign(0); }
      else if (x.k === 'logo') { if (canvasOk()) { try { setAlign(1); b.push(...(await logoRaster(dots))); setAlign(0); } catch (e) { /* no logo */ } } }
      else if (x.k === 'feed') { setAlign(0); if (x.n) b.push(ESC, 0x64, x.n); }
      else if (x.k === 'cut') b.push(GS, 0x56, x.full ? 0x41 : 0x42, 0);
      else if (x.k === 'drawer') b.push(ESC, 0x70, 0, 25, 250);
    }
    return Uint8Array.from(b);
  }

  /* ---------- Transports (browser only) ---------- */
  const BT_SERVICES = ['000018f0-0000-1000-8000-00805f9b34fb', 'e7810a71-73ae-499d-8c15-faa9aef0c3f2', '49535343-fe7d-4ae5-8fa9-9fafd205e455', '0000ff00-0000-1000-8000-00805f9b34fb', '0000ffe0-0000-1000-8000-00805f9b34fb', '0000fee7-0000-1000-8000-00805f9b34fb', '00001101-0000-1000-8000-00805f9b34fb'];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const bt = { device: null, ch: null };
  const usb = { device: null, ep: 0 };
  const hasBt = () => typeof navigator !== 'undefined' && !!navigator.bluetooth;
  const hasUsb = () => typeof navigator !== 'undefined' && !!navigator.usb;

  async function btConnect(pick) {
    if (!hasBt()) throw new Error('Bluetooth printing needs Chrome or Edge on Android or desktop (HTTPS).');
    if (bt.ch && bt.device && bt.device.gatt.connected) return bt.ch;
    if (!bt.device && navigator.bluetooth.getDevices) {
      try { const known = await navigator.bluetooth.getDevices(); bt.device = known[0] || null; } catch (e) { /* needs the Chrome flag */ }
    }
    if (!bt.device) {
      if (!pick) throw new Error('No Bluetooth printer paired on this device. Pair it in Settings, Printing.');
      bt.device = await navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: BT_SERVICES });
    }
    const server = await bt.device.gatt.connect();
    for (const s of await server.getPrimaryServices()) {
      for (const c of await s.getCharacteristics()) {
        if (c.properties.write || c.properties.writeWithoutResponse) { bt.ch = c; return c; }
      }
    }
    throw new Error('This Bluetooth device has no printable channel. Try the RawBT option for classic Bluetooth printers.');
  }
  async function btSend(bytes, pick) {
    const ch = await btConnect(pick);
    for (let i = 0; i < bytes.length; i += 100) {
      const part = bytes.slice(i, i + 100);
      if (ch.properties.writeWithoutResponse && ch.writeValueWithoutResponse) await ch.writeValueWithoutResponse(part); else await ch.writeValue(part);
      await sleep(25);
    }
  }
  async function usbConnect(pick) {
    if (!hasUsb()) throw new Error('USB printing needs Chrome or Edge (HTTPS).');
    if (!usb.device) {
      usb.device = (await navigator.usb.getDevices())[0] || null;
      if (!usb.device) {
        if (!pick) throw new Error('No USB printer paired on this device. Pair it in Settings, Printing.');
        usb.device = await navigator.usb.requestDevice({ filters: [{ classCode: 7 }, {}] });
      }
    }
    const d = usb.device;
    if (!d.opened) await d.open();
    if (!d.configuration) await d.selectConfiguration(1);
    for (const i of d.configuration.interfaces) {
      const alt = i.alternates.find((a) => a.endpoints.some((e) => e.direction === 'out' && e.type === 'bulk'));
      if (!alt) continue;
      if (!i.claimed) await d.claimInterface(i.interfaceNumber);
      usb.ep = alt.endpoints.find((e) => e.direction === 'out' && e.type === 'bulk').endpointNumber;
      return d;
    }
    throw new Error('No printer endpoint found on this USB device. On Windows the printer needs the WinUSB driver (Zadig) for browser USB printing.');
  }
  async function usbSend(bytes, pick) {
    const d = await usbConnect(pick);
    for (let i = 0; i < bytes.length; i += 4096) await d.transferOut(usb.ep, bytes.slice(i, i + 4096));
  }
  function rawbtSend(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    location.href = `rawbt:base64,${btoa(s)}`;
  }

  function browserPrint(ops, cfg) {
    const area = document.getElementById('printArea');
    const style = document.createElement('style');
    const p = PAPER[cfg.paper];
    style.textContent = `@page{size:${cfg.paper}mm auto;margin:0}@media print{#printArea.rcpt{padding:0 ${Math.max(0, (cfg.paper - p.printMm) / 2)}mm}.rc-cut{page-break-after:always;height:0}}`;
    document.head.appendChild(style);
    area.className = 'rcpt';
    area.innerHTML = toHtml(ops, cfg);
    const done = () => { style.remove(); window.removeEventListener('afterprint', done); };
    window.addEventListener('afterprint', done);
    window.print();
    setTimeout(done, 60000);
  }

  /* ---------- Settings, pairing and the print entry point ---------- */
  const KEY = 'print';
  let storeApi = null;
  const getCfg = (extra) => normCfg({ ...(storeApi ? storeApi.get(KEY, {}) : {}), ...(extra || {}) });
  const setCfg = (patch) => { const next = normCfg({ ...getCfg(), ...patch }); if (storeApi) storeApi.set(KEY, next); return next; };
  const applyPreset = (id) => (PRESETS[id] ? setCfg({ ...PRESETS[id], preset: id, cols: 0 }) : getCfg());
  const init = (store) => { storeApi = store; };

  async function pair(kind) {
    if (kind === 'bt') { bt.device = null; bt.ch = null; await btConnect(true); return bt.device.name || 'Bluetooth printer'; }
    usb.device = null; await usbConnect(true); return usb.device.productName || 'USB printer';
  }
  const paired = () => ({ bt: !!bt.device, usb: !!usb.device });

  /* makeOps(kind) builds the receipt for 'escpos' or 'html'. Returns { via, note } where note explains a fallback to the browser dialog. */
  async function print(makeOps, opt = {}) {
    const cfg = getCfg(opt.cfg);
    const chain = cfg.transport === 'auto' ? ['bt', 'usb', 'browser'] : cfg.transport === 'browser' ? ['browser'] : [cfg.transport, 'browser'];
    const reps = (ops) => Array.from({ length: cfg.copies }, () => ops).flat();
    let note = '';
    let bytes = null;
    for (const via of chain) {
      try {
        if (via === 'browser') { browserPrint(reps(makeOps('html')), cfg); return { via, note }; }
        if (via === 'bt' && cfg.transport === 'auto' && !(hasBt() && (bt.device || navigator.bluetooth.getDevices))) continue;
        if (via === 'usb' && cfg.transport === 'auto' && !(hasUsb() && (usb.device || (await navigator.usb.getDevices()).length))) continue;
        bytes = bytes || (await toEscPos(reps(makeOps('escpos')), cfg));
        if (via === 'bt') await btSend(bytes, cfg.transport === 'bt');
        else if (via === 'usb') await usbSend(bytes, cfg.transport === 'usb');
        else rawbtSend(bytes);
        return { via, note };
      } catch (e) {
        if (cfg.transport === 'auto' && /No (Bluetooth|USB) printer paired/.test(String(e.message))) continue;
        note = `${via === 'bt' ? 'Bluetooth' : via === 'usb' ? 'USB' : 'RawBT'} printing failed (${String((e && e.message) || e).slice(0, 80)}). Using the browser print dialog.`;
      }
    }
    return { via: 'none', note };
  }

  const printBill = (LH, o, ctx = {}) => print((kind) => [
    ...receiptOps(LH, o, { ...ctx, kind, cfg: getCfg(ctx.cfg), drawer: o.src === 'counter' && o.pm === 'cash' }),
    ...(ctx.kitchen ? kitchenOps(LH, o, { cfg: getCfg(ctx.cfg) }) : [])
  ], { cfg: ctx.cfg });
  const printKitchen = (LH, o, ctx = {}) => print(() => kitchenOps(LH, o, { cfg: getCfg(ctx.cfg) }), { cfg: ctx.cfg });
  const printTest = (ctx = {}) => print(() => testOps({ cfg: getCfg(ctx.cfg) }), { cfg: ctx.cfg });

  return {
    PAPER, DEFAULTS, PRESETS, CODEPAGES, normCfg, colsOf, wrap, two, stamp, totalsRows, receiptOps, kitchenOps, testOps, toText, toHtml, toEscPos, encodeText, rasterBytes,
    init, getCfg, setCfg, applyPreset, pair, paired, print, printBill, printKitchen, printTest, hasBt, hasUsb
  };
});
