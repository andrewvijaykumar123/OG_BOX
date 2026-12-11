import { validation } from '../kernel/errors.js';
import { requirePerm } from '../iam/rbac.js';

/** Paise to a rupee decimal string without floating point. */
export const rupees = (paise) =>
  `${paise < 0 ? '-' : ''}${Math.floor(Math.abs(paise) / 100)}.${String(Math.abs(paise) % 100).padStart(2, '0')}`;
const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

/** Ledger names used in exports; every tenant can rename them to match its chart of accounts. */
export const DEFAULT_LEDGERS = {
  control: 'Sales Control',
  sales: 'Sales Revenue',
  salesReturn: 'Sales Returns',
  roundOff: 'Round Off',
  purchases: 'Purchases - Food',
  cgst: (bps) => `Output CGST ${bps / 200}%`,
  sgst: (bps) => `Output SGST ${bps / 200}%`,
  igst: (bps) => `Output IGST ${bps / 100}%`,
  tender: {
    cash: 'Cash in Hand',
    card: 'Card Receipts',
    upi_qr: 'UPI Receipts',
    counter: 'Counter Receipts',
    online: 'Online Payment Gateway',
    cod: 'COD in Transit',
  },
};

/**
 * @typedef {{ id: string, type: 'Sales' | 'Receipt' | 'Credit Note' | 'Payment' | 'Purchase', date: string, narration: string, lines: { ledger: string, amount: number, dr: boolean }[] }} Voucher
 */

const balanced = (v) => v.lines.reduce((a, l) => a + (l.dr ? l.amount : -l.amount), 0) === 0;

/**
 * Accounting vouchers for a date range. The model is deliberately simple and reconcilable:
 *   Sales:        Dr control (payable) / Cr sales (taxable), Cr output taxes, Dr/Cr round off      [per day, from invoices]
 *   Credit note:  Dr sales returns + taxes / Cr control                                              [per day, from credit notes]
 *   Receipt:      Dr tender ledger / Cr control                                                      [per day and tender, from payments]
 *   Payment:      Dr control / Cr tender ledger                                                      [per day and tender, from refunds]
 *   Purchase:     Dr purchases / Cr supplier                                                         [from supplier invoices]
 * The control ledger therefore shows what is still unpaid or in transit (COD, unsettled gateway money).
 */
export class Accounting {
  /** @param {import('../kernel/repo.js').Repo} repo @param {{ ledgers?: typeof DEFAULT_LEDGERS }} [o] */
  constructor(repo, o = /** @type {any} */ ({})) {
    this.repo = repo;
    this.ledgers = o.ledgers ?? DEFAULT_LEDGERS;
  }

  /** @returns {Promise<Voucher[]>} */
  async vouchers(ctx, outletId, from, to) {
    requirePerm(ctx, 'accounting.export', outletId);
    const L = this.ledgers;
    /** @type {[string, (bps: number) => string][]} */
    const taxLedgers = [
      ['cgst', L.cgst],
      ['sgst', L.sgst],
      ['igst', L.igst],
    ];
    const outlet = await this.repo.require(ctx, 'outlet', outletId);
    const code = outlet.data.code;
    /** @type {Voucher[]} */
    const out = [];
    const invoices = await this.repo.listAll(ctx, 'invoice', {
      outletId,
      where: { businessDate: { gte: from, lte: to } },
    });
    const days = new Map();
    for (const i of invoices) {
      const d = days.get(i.data.businessDate) ?? { payable: 0, taxable: 0, roundOff: 0, tax: new Map() };
      d.payable += i.data.totals.payable;
      d.taxable += i.data.totals.taxable;
      d.roundOff += i.data.totals.roundOff;
      for (const l of i.data.lines) {
        for (const [k, name] of taxLedgers)
          if (l[k]) d.tax.set(name(l.rateBps), (d.tax.get(name(l.rateBps)) ?? 0) + l[k]);
      }
      days.set(i.data.businessDate, d);
    }
    for (const [date, d] of [...days].sort()) {
      const lines = [
        { ledger: L.control, amount: d.payable, dr: true },
        { ledger: L.sales, amount: d.taxable, dr: false },
        ...[...d.tax].sort().map(([ledger, amount]) => ({ ledger, amount, dr: false })),
      ];
      // `extra` charges are part of payable but not of any line; round-off settles any remaining difference
      const diff = lines.reduce((a, l) => a + (l.dr ? l.amount : -l.amount), 0);
      if (diff) lines.push({ ledger: L.roundOff, amount: Math.abs(diff), dr: diff < 0 });
      out.push({
        id: `${code}-SALES-${date}`,
        type: 'Sales',
        date,
        narration: `Daily sales ${date} (${invoices.filter((i) => i.data.businessDate === date).length} invoices)`,
        lines,
      });
    }
    const notes = await this.repo.listAll(ctx, 'credit_note', {
      outletId,
      where: { businessDate: { gte: from, lte: to } },
    });
    const cdays = new Map();
    for (const n of notes) {
      if (n.data.status === 'voided') continue;
      const d = cdays.get(n.data.businessDate) ?? { amount: 0, taxable: 0, tax: new Map() };
      d.amount += n.data.amount;
      d.taxable += n.data.taxable;
      const hsn = Array.isArray(n.data.hsn) && n.data.hsn.length ? n.data.hsn : [{ rateBps: 0 }];
      for (const [k, name] of taxLedgers) {
        const totalTax = n.data[k] ?? 0;
        if (!totalTax) continue;
        const weights = hsn.map((h) => Number(h[k] ?? 0));
        const sumW = weights.reduce((a, b) => a + b, 0);
        if (sumW > 0) {
          let rem = totalTax;
          hsn.forEach((h, idx) => {
            if (!weights[idx]) return;
            const share = idx === hsn.length - 1 ? rem : Math.round((totalTax * weights[idx]) / sumW);
            rem -= share;
            if (share) d.tax.set(name(h.rateBps ?? 0), (d.tax.get(name(h.rateBps ?? 0)) ?? 0) + share);
          });
        } else {
          d.tax.set(name(hsn[0].rateBps ?? 0), (d.tax.get(name(hsn[0].rateBps ?? 0)) ?? 0) + totalTax);
        }
      }
      cdays.set(n.data.businessDate, d);
    }
    for (const [date, d] of [...cdays].sort()) {
      out.push({
        id: `${code}-CN-${date}`,
        type: 'Credit Note',
        date,
        narration: `Credit notes ${date}`,
        lines: [
          { ledger: L.salesReturn, amount: d.taxable, dr: true },
          ...[...d.tax].sort().map(([ledger, amount]) => ({ ledger, amount, dr: true })),
          { ledger: L.control, amount: d.amount, dr: false },
        ],
      });
    }
    const pays = await this.repo.listAll(ctx, 'payment', {
      outletId,
      where: { status: 'succeeded', businessDate: { gte: from, lte: to } },
    });
    const rec = new Map();
    for (const p of pays)
      rec.set(
        `${p.data.businessDate}|${p.data.method}`,
        (rec.get(`${p.data.businessDate}|${p.data.method}`) ?? 0) + p.data.amount,
      );
    for (const [key, amount] of [...rec].sort()) {
      const [date, method] = key.split('|');
      out.push({
        id: `${code}-RCPT-${date}-${method}`,
        type: 'Receipt',
        date,
        narration: `${method} receipts ${date}`,
        lines: [
          { ledger: L.tender[method] ?? `${method} Receipts`, amount, dr: true },
          { ledger: L.control, amount, dr: false },
        ],
      });
    }
    const refunds = (
      await this.repo.listAll(ctx, 'refund', { outletId, where: { businessDate: { gte: from, lte: to } } })
    ).filter((r) => r.data.status === 'completed' || r.data.status === 'pending');
    const pm = new Map(pays.map((p) => [p.id, p.data.method]));
    const ref = new Map();
    for (const r of refunds) {
      const m = pm.get(r.data.paymentId) ?? r.data.method;
      ref.set(`${r.data.businessDate}|${m}`, (ref.get(`${r.data.businessDate}|${m}`) ?? 0) + r.data.amount);
    }
    for (const [key, amount] of [...ref].sort()) {
      const [date, method] = key.split('|');
      out.push({
        id: `${code}-PMT-${date}-${method}`,
        type: 'Payment',
        date,
        narration: `${method} refunds ${date}`,
        lines: [
          { ledger: L.control, amount, dr: true },
          { ledger: L.tender[method] ?? `${method} Receipts`, amount, dr: false },
        ],
      });
    }
    for (const pi of await this.repo.listAll(ctx, 'purchase_invoice', { outletId })) {
      const date = pi.createdAt.slice(0, 10);
      if (date < from || date > to) continue;
      const supplier = await this.repo.require(ctx, 'supplier', pi.data.supplierId);
      out.push({
        id: `${code}-PUR-${pi.data.invoiceNo}`,
        type: 'Purchase',
        date,
        narration: `Supplier invoice ${pi.data.invoiceNo}`,
        lines: [
          { ledger: L.purchases, amount: pi.data.total, dr: true },
          { ledger: supplier.data.name, amount: pi.data.total, dr: false },
        ],
      });
    }
    for (const v of out) if (!balanced(v)) throw validation('Voucher is not balanced', { id: v.id });
    return out;
  }

  /** TallyPrime import XML (Data > Import > Vouchers). Voucher ids are stable so re-importing updates rather than duplicates. */
  async tallyXml(ctx, outletId, from, to, { company }) {
    const outlet = await this.repo.require(ctx, 'outlet', outletId);
    const vs = await this.vouchers(ctx, outletId, from, to);
    const ymd = (d) => d.replace(/-/g, '');
    const body = vs
      .map(
        (v) =>
          `<TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER REMOTEID="${esc(v.id)}" VCHTYPE="${esc(v.type)}" ACTION="Create" OBJVIEW="Accounting Voucher View"><DATE>${ymd(v.date)}</DATE><VOUCHERTYPENAME>${esc(v.type)}</VOUCHERTYPENAME><VOUCHERNUMBER>${esc(v.id)}</VOUCHERNUMBER><NARRATION>${esc(v.narration)}</NARRATION><PARTYLEDGERNAME>${esc(v.lines[0].ledger)}</PARTYLEDGERNAME>${v.lines.map((l) => `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${esc(l.ledger)}</LEDGERNAME><ISDEEMEDPOSITIVE>${l.dr ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE><AMOUNT>${l.dr ? '-' : ''}${rupees(l.amount)}</AMOUNT></ALLLEDGERENTRIES.LIST>`).join('')}</VOUCHER></TALLYMESSAGE>`,
      )
      .join('');
    return `<?xml version="1.0" encoding="UTF-8"?>\n<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME><STATICVARIABLES><SVCURRENTCOMPANY>${esc(company ?? outlet.data.tax.legalName)}</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC><REQUESTDATA>${body}</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>\n`;
  }

  /**
   * Tie the books to operations for a business date: invoices less credit notes against receipts less refunds, and the
   * export's sales total against the invoice total. `balanced` is true when the control ledger movement equals the
   * unsettled amount (COD in transit, gateway balances).
   */
  async reconcile(ctx, outletId, date) {
    requirePerm(ctx, 'accounting.export', outletId);
    const vs = await this.vouchers(ctx, outletId, date, date);
    const sum = (type) =>
      vs
        .filter((v) => v.type === type)
        .reduce(
          (a, v) => a + v.lines.filter((l) => l.ledger === this.ledgers.control).reduce((x, l) => x + l.amount, 0),
          0,
        );
    const invoices = await this.repo.listAll(ctx, 'invoice', { outletId, where: { businessDate: date } });
    const orders = await this.repo.listAll(ctx, 'order', {
      outletId,
      where: { status: 'completed', businessDate: date },
    });
    const pays = await this.repo.listAll(ctx, 'payment', {
      outletId,
      where: { status: 'succeeded', businessDate: date },
    });
    const invoiceTotal = invoices.reduce((a, i) => a + i.data.totals.payable, 0);
    const orderTotal = orders.reduce((a, o) => a + o.data.totals.payable, 0);
    const paymentTotal = pays.reduce((a, p) => a + p.data.amount, 0);
    const r = {
      date,
      invoiceTotal,
      orderTotal,
      voucherSales: sum('Sales'),
      voucherReceipts: sum('Receipt'),
      paymentsRecorded: paymentTotal,
      creditNotes: sum('Credit Note'),
      refundVouchers: sum('Payment'),
    };
    return {
      ...r,
      salesMatchesInvoices: r.voucherSales === invoiceTotal,
      receiptsMatchPayments: r.voucherReceipts === paymentTotal,
      invoicesMatchOrders: invoiceTotal === orderTotal,
      netControlMovement: r.voucherSales - r.creditNotes - (r.voucherReceipts - r.refundVouchers),
    };
  }
}

/**
 * Zoho Books adapter (REST v3). Pushes the same balanced vouchers as manual journals so no chart-of-accounts mapping
 * is hard-coded: `accountIds` maps ledger names to Zoho account ids. Tokens come from an OAuth refresh-token flow.
 */
export class ZohoBooksAdapter {
  /** @param {{ organizationId: string, getToken: () => Promise<string>, accountIds: Record<string, string>, fetch?: typeof fetch, baseUrl?: string }} c */
  constructor(c) {
    this.c = c;
  }

  /** @param {Voucher} v */
  async pushJournal(v) {
    const line_items = v.lines.map((l) => {
      const account_id = this.c.accountIds[l.ledger];
      if (!account_id) throw validation(`No Zoho account mapped for ledger ${l.ledger}`);
      return { account_id, debit_or_credit: l.dr ? 'debit' : 'credit', amount: Number(rupees(l.amount)) };
    });
    const res = await (this.c.fetch ?? fetch)(
      `${this.c.baseUrl ?? 'https://www.zohoapis.in/books/v3'}/journals?organization_id=${encodeURIComponent(this.c.organizationId)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Zoho-oauthtoken ${await this.c.getToken()}` },
        body: JSON.stringify({
          journal_date: v.date,
          reference_number: v.id.slice(0, 100),
          notes: v.narration,
          line_items,
        }),
      },
    );
    if (!res.ok) throw new Error(`zoho journals -> ${res.status}`);
    return /** @type {any} */ (/** @type {any} */ (await res.json())).journal?.journal_id ?? null;
  }
}
