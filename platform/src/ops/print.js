import { formatINR } from '../kernel/money.js';
import { EscPos, toBase64 } from './escpos.js';
import { newId } from '../kernel/util.js';
import { conflict } from '../kernel/errors.js';
import { requirePerm } from '../iam/rbac.js';

const rs = (m) => formatINR(m).replace('₹', '');

/** @param {any} outlet */
export function buildReceipt(outlet, order, invoice, width = 80) {
  const p = new EscPos({ width });
  p.align('c').bold(true).size(2, 2).line(outlet.tax.legalName).size(1, 1).bold(false).line(outlet.tax.address);
  if (outlet.tax.gstin) p.line(`GSTIN ${outlet.tax.gstin}`);
  p.rule().align('l').row(`Invoice ${invoice.number}`, invoice.date).row(`Order ${order.number}`, order.channel).rule();
  for (const l of invoice.lines) p.row(`${l.qty} x ${l.name}`, rs(l.taxable + l.tax));
  p.rule();
  p.row('Taxable', rs(invoice.totals.taxable));
  if (invoice.totals.cgst) p.row('CGST', rs(invoice.totals.cgst)).row('SGST', rs(invoice.totals.sgst));
  if (invoice.totals.igst) p.row('IGST', rs(invoice.totals.igst));
  if (invoice.totals.roundOff) p.row('Round off', rs(invoice.totals.roundOff));
  p.bold(true).size(1, 2).row('TOTAL', rs(invoice.totals.payable)).size(1, 1).bold(false).rule();
  p.align('c').line('Thank you!').cut();
  return p.bytes();
}

export function buildKot(kot, order, { duplicate = false, width = 80 } = /** @type {any} */ ({})) {
  const p = new EscPos({ width });
  p.align('c').bold(true).size(2, 2).line(`KOT #${kot.number}`).size(1, 1);
  if (duplicate) p.line('*** DUPLICATE ***');
  p.bold(false)
    .align('l')
    .rule()
    .row(`Station ${kot.station}`, order.tableCode ? `Table ${order.tableCode}` : order.channel)
    .line(order.number)
    .rule();
  p.bold(true);
  for (const i of kot.items) {
    p.size(1, 2).line(`${i.qty} x ${i.name}`).size(1, 1);
    if (i.notes) p.line(`   > ${i.notes}`);
  }
  p.bold(false).rule().cut();
  return p.bytes();
}

export function buildZReport(outlet, z, width = 80) {
  const p = new EscPos({ width });
  p.align('c').bold(true).line('Z REPORT').bold(false).line(outlet.tax.legalName).align('l').rule();
  p.row('Shift', z.shiftId).row('Cashier', z.cashierId).row('Opened', z.openedAt).row('Closed', z.closedAt).rule();
  p.row('Orders', String(z.orders))
    .row('Gross sales', rs(z.gross))
    .row('Discounts', rs(z.discounts))
    .row('Tax', rs(z.tax))
    .row('Refunds', rs(z.refunds));
  for (const [m, v] of Object.entries(z.byMethod)) p.row(`  ${m}`, rs(/** @type {number} */ (v)));
  p.rule()
    .row('Expected cash', rs(z.expectedCash))
    .row('Counted cash', rs(z.countedCash))
    .bold(true)
    .row('Variance', rs(z.variance))
    .bold(false)
    .cut();
  return p.bytes();
}

/** In-memory printer for tests and local development. */
export class MemoryPrinter {
  constructor() {
    this.jobs = [];
  }

  async print(job) {
    this.jobs.push(job);
  }
}

/**
 * Posts raw ESC/POS bytes to a local print agent (LAN bridge, Raspberry Pi or desktop app) that owns the
 * physical printer. Workers cannot open raw TCP sockets, so the agent pulls or receives jobs over HTTPS.
 */
export class HttpBridgePrinter {
  /** @param {{ url: string, token: string, fetch?: typeof fetch }} o */
  constructor(o) {
    this.o = o;
  }

  async print(job) {
    const res = await (this.o.fetch ?? fetch)(this.o.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.o.token}` },
      body: JSON.stringify({ id: job.id, printer: job.printer, width: job.width, data: job.data }),
    });
    if (!res.ok) throw new Error(`print bridge responded ${res.status}`);
  }
}

/** Durable print queue with retry; adapters deliver the bytes. */
export class Printing {
  /** @param {import('../kernel/repo.js').Repo} repo @param {Record<string, { print(job: any): Promise<void> }>} adapters */
  constructor(repo, adapters = {}) {
    this.repo = repo;
    this.adapters = adapters;
  }

  /** Stage a print job inside the caller's transaction so it exists exactly when the document does. */
  stage(tx, outletId, { printer = 'default', kind, width = 80, bytes, ref }) {
    return tx.insert(
      'print_job',
      { printer, kind, width, data: toBase64(bytes), ref, status: 'queued', attempts: 0 },
      { id: newId('PRT'), outletId },
    );
  }

  /** Deliver queued jobs for an outlet through the adapter registered for each printer name. */
  async flush(ctx, outletId) {
    requirePerm(ctx, 'print.use', outletId);
    const { items } = await this.repo.list(ctx, 'print_job', {
      outletId,
      where: { status: 'queued' },
      limit: 100,
      dir: 'asc',
    });
    const out = { printed: 0, failed: 0 };
    for (const job of items) {
      const adapter = this.adapters[job.data.printer] ?? this.adapters.default;
      const tx = this.repo.tx(ctx);
      try {
        if (!adapter) throw conflict('No printer adapter configured', { printer: job.data.printer });
        await adapter.print({ id: job.id, ...job.data });
        tx.update(job, { status: 'printed', attempts: job.data.attempts + 1 });
        out.printed++;
      } catch (e) {
        const attempts = job.data.attempts + 1;
        tx.update(job, {
          status: attempts >= 5 ? 'failed' : 'queued',
          attempts,
          error: String(e.message).slice(0, 200),
        });
        out.failed++;
      }
      await tx.commit();
    }
    return out;
  }
}
