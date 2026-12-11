import { conflict, validation } from '../kernel/errors.js';
import { allocate } from '../kernel/money.js';
import { newId } from '../kernel/util.js';
import { requirePerm } from '../iam/rbac.js';
import { businessDate, financialYear, summarize } from '../tax/gst.js';

const pad6 = (n) => String(n).padStart(6, '0');

/**
 * GST invoices and credit notes. Numbers are sequential and unique per outlet and financial year and fit the
 * 16-character limit (`<code>-<fy>-<seq>`), e.g. `OGB-2627-000123`. A failed commit can leave a gap in the
 * sequence; gaps must be explained in filings (see docs/TAX.md).
 */
export class Invoices {
  /** @param {import('../kernel/repo.js').Repo} repo */
  constructor(repo) {
    this.repo = repo;
  }

  /**
   * Stage an invoice for a bill (or the whole order) into `tx`.
   * @returns {Promise<import('../kernel/repo.js').Entity>}
   */
  async stage(tx, ctx, order, outlet, bill = null, buyer = {}) {
    const ms = ctx.now();
    const fy = financialYear(ms);
    const seq = await this.repo.nextSeq(ctx, `inv:${outlet.id}:${fy}`);
    const number = `${outlet.data.code}-${fy.slice(2, 4)}${fy.slice(5)}-${pad6(seq)}`;
    const lines = bill ? bill.lines : order.data.taxLines;
    const totals = bill ? bill.totals : order.data.totals;
    const t = outlet.data.tax;
    const data = {
      number,
      orderId: order.id,
      orderNumber: order.data.number,
      billId: bill?.id ?? null,
      date: new Date(ms).toISOString(),
      businessDate: businessDate(ms, outlet.data.utcOffsetMin),
      seller: { legalName: t.legalName, gstin: t.gstin ?? null, address: t.address, stateCode: t.stateCode },
      buyer: { name: buyer.name ?? null, gstin: buyer.gstin ?? null },
      placeOfSupply: order.data.supplyState ?? t.stateCode,
      intraState: !order.data.supplyState || order.data.supplyState === t.stateCode,
      pricesInclusive: t.inclusive,
      lines: lines.map((l) => ({
        name: l.name,
        hsn: l.hsn,
        qty: l.qty,
        unitPrice: l.unitPrice,
        discount: l.discount,
        rateBps: l.rateBps,
        taxable: l.taxable,
        cgst: l.cgst,
        sgst: l.sgst,
        igst: l.igst,
        tax: l.tax,
      })),
      totals,
      summary: summarize(lines),
      status: 'issued',
      creditedTotal: 0,
    };
    if (!t.gstin) data.unregisteredNote = 'Seller GSTIN not configured; this is not a tax invoice.';
    return tx.insert('invoice', data, {
      id: newId('INV'),
      outletId: outlet.id,
      unique: [['invoice-no', `${outlet.id}:${number}`]],
      audit: 'invoice.issue',
    });
  }

  /** Credit note for a returned/refunded amount, taxes scaled pro-rata from the invoice. */
  async stageCreditNote(tx, ctx, invoice, amount, reason) {
    if (!Number.isInteger(amount) || amount <= 0) throw validation('Credit amount must be positive');
    if (invoice.data.creditedTotal + amount > invoice.data.totals.payable)
      throw conflict('Credit exceeds the invoice value');
    const outlet = await this.repo.require(ctx, 'outlet', /** @type {string} */ (invoice.outletId));
    const ms = ctx.now();
    const fy = financialYear(ms);
    const seq = await this.repo.nextSeq(ctx, `cn:${invoice.outletId}:${fy}`);
    const number = `CN${outlet.data.code}${fy.slice(2, 4)}${fy.slice(5)}${pad6(seq)}`;
    const t = invoice.data.totals;
    const [taxable, cgst, sgst, igst] = ['taxable', 'cgst', 'sgst', 'igst'].map((k) =>
      t.payable
        ? allocate(
            t[k],
            [amount, t.payable - amount || 0].filter((x) => x > 0),
          )[0]
        : 0,
    );
    const exact = taxable + cgst + sgst + igst;
    const adj = amount - exact; // rounding and round-off differences land on taxable value
    const data = {
      number,
      invoiceId: invoice.id,
      invoiceNumber: invoice.data.number,
      date: new Date(ms).toISOString(),
      businessDate: businessDate(ms, outlet.data.utcOffsetMin),
      reason,
      amount,
      taxable: taxable + adj,
      cgst,
      sgst,
      igst,
      hsn: invoice.data.summary,
    };
    const cn = tx.insert('credit_note', data, {
      id: newId('CRN'),
      outletId: invoice.outletId,
      unique: [['credit-note-no', `${invoice.outletId}:${number}`]],
      audit: 'credit_note.issue',
    });
    tx.update(
      invoice,
      (d) => ({
        ...d,
        creditedTotal: d.creditedTotal + amount,
        status: d.creditedTotal + amount === d.totals.payable ? 'credited' : 'partially_credited',
      }),
      { audit: 'invoice.credit' },
    );
    return cn;
  }

  /** Invoice for an order (or bill), if issued. */
  async forOrder(ctx, orderId) {
    const order = await this.repo.require(ctx, 'order', orderId);
    requirePerm(ctx, 'invoices.read', order.outletId ?? undefined);
    return await this.repo.listAll(ctx, 'invoice', {
      outletId: /** @type {string} */ (order.outletId),
      where: { orderId },
    });
  }

  /** Net tax summary (invoices minus credit notes) by HSN and rate for a business-date range, for GSTR-style filing. */
  async taxSummary(ctx, outletId, from, to) {
    requirePerm(ctx, 'reports.read', outletId);
    const inv = await this.repo.listAll(ctx, 'invoice', { outletId, where: { businessDate: { gte: from, lte: to } } });
    const cns = await this.repo.listAll(ctx, 'credit_note', {
      outletId,
      where: { businessDate: { gte: from, lte: to } },
    });
    const rows = summarize(inv.flatMap((i) => i.data.lines));
    const credits = cns.filter((c) => c.data.status !== 'voided');
    return {
      rows,
      invoiceCount: inv.length,
      credits: {
        count: credits.length,
        taxable: credits.reduce((a, c) => a + c.data.taxable, 0),
        cgst: credits.reduce((a, c) => a + c.data.cgst, 0),
        sgst: credits.reduce((a, c) => a + c.data.sgst, 0),
        igst: credits.reduce((a, c) => a + c.data.igst, 0),
      },
      totals: {
        taxable: rows.reduce((a, r) => a + r.taxable, 0),
        cgst: rows.reduce((a, r) => a + r.cgst, 0),
        sgst: rows.reduce((a, r) => a + r.sgst, 0),
        igst: rows.reduce((a, r) => a + r.igst, 0),
      },
    };
  }
}
