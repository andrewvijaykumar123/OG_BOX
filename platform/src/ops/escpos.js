/** ESC/POS command builder for 58 mm (32 columns) and 80 mm (48 columns) thermal printers. */
const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

/** Printers use single-byte code pages; keep ASCII and spell out the rupee sign. */
export function toPrintable(text) {
  return String(text)
    .replace(/₹/g, 'Rs.')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7e\n]/g, '?');
}

export class EscPos {
  /** @param {{ width?: number }} [o] */
  constructor(o = /** @type {any} */ ({})) {
    this.width = o.width ?? 80;
    this.cols = this.width === 58 ? 32 : 48;
    /** @type {number[]} */
    this.buf = [ESC, 0x40]; // initialise
  }

  #raw(...b) {
    this.buf.push(...b);
    return this;
  }

  text(t) {
    for (const ch of new TextEncoder().encode(toPrintable(t))) this.buf.push(ch);
    return this;
  }

  line(t = '') {
    return this.text(t).#raw(LF);
  }

  align(a) {
    return this.#raw(ESC, 0x61, { l: 0, c: 1, r: 2 }[a] ?? 0);
  }

  bold(on) {
    return this.#raw(ESC, 0x45, on ? 1 : 0);
  }

  /** Character size multiplier 1-8 (width, height). */
  size(w = 1, h = 1) {
    return this.#raw(GS, 0x21, ((Math.min(w, 8) - 1) << 4) | (Math.min(h, 8) - 1));
  }

  feed(n = 1) {
    return this.#raw(ESC, 0x64, n);
  }

  rule(ch = '-') {
    return this.line(ch.repeat(this.cols));
  }

  /** Left and right aligned text on one row; the left side is truncated to fit. */
  row(left, right) {
    const r = toPrintable(right);
    const l = toPrintable(left).slice(0, Math.max(0, this.cols - r.length - 1));
    return this.line(l + ' '.repeat(Math.max(1, this.cols - l.length - r.length)) + r);
  }

  /** Native QR code (model 2). */
  qr(data, size = 6) {
    const bytes = [...new TextEncoder().encode(toPrintable(data))];
    const n = bytes.length + 3;
    return this.#raw(GS, 0x28, 0x6b, 4, 0, 49, 65, 50, 0)
      .#raw(GS, 0x28, 0x6b, 3, 0, 49, 67, size)
      .#raw(GS, 0x28, 0x6b, 3, 0, 49, 69, 49)
      .#raw(GS, 0x28, 0x6b, n & 0xff, n >> 8, 49, 80, 48, ...bytes)
      .#raw(GS, 0x28, 0x6b, 3, 0, 49, 81, 48);
  }

  /** Pulse the cash-drawer kick-out on pin 2. */
  drawer() {
    return this.#raw(ESC, 0x70, 0, 25, 250);
  }

  cut() {
    return this.feed(3).#raw(GS, 0x56, 66, 0);
  }

  bytes() {
    return Uint8Array.from(this.buf);
  }
}

export const toBase64 = (u8) => {
  let s = '';
  for (const b of u8) s += String.fromCharCode(b);
  return btoa(s);
};
export const fromBase64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
