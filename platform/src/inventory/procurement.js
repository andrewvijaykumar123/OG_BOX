import { conflict, validation } from '../kernel/errors.js';
import { mulQty } from '../kernel/money.js';
import { parse, s } from '../kernel/validate.js';
import { newId } from '../kernel/util.js';
import { requirePerm } from '../iam/rbac.js';
import { financialYear } from '../tax/gst.js';
import { toBase, UNITS } from './units.js';

const supplierSchema = s.obj({
  name: s.str({ min: 1, max: 100 }),
  gstin: s.opt(s.str({ re: /^[0-9A-Z]{15}$/ })),
  contact: s.opt(s.str({ max: 100 })),
  paymentTermsDays: s.opt(s.int({ min: 0, max: 365 })),
});
const poLine = s.obj({
  ingredientId: s.str({ max: 40 }),
  qty: s.str({ max: 20, re: /^\d+(\.\d{1,3})?$/ }),
  unit: s.str({ max: 12 }),
  unitPrice: s.int({ min: 0, max: 100_000_000 }),
});
const poSchema = s.obj({
  supplierId: s.str({ max: 40 }),
  expectedAt: s.opt(s.str({ max: 30 })),
  lines: s.arr(poLine, { min: 1, max: 60 }),
});
const grnLine = s.obj({
  ingredientId: s.str({ max: 40 }),
  received: s.str({ max: 20, re: /^\d+(\.\d{1,3})?$/ }),
  rejected: s.opt(s.str({ max: 20, re: /^\d+(\.\d{1,3})?$/ })),
  unit: s.str({ max: 12 }),
  batch: s.opt(s.str({ max: 40 })),
  expiry: s.opt(s.str({ re: /^\d{4}-\d{2}-\d{2}$/ })),
});

const OVER_RECEIPT_BPS = 500; // up to 5% above the ordered quantity is accepted
const PRICE_TOLERANCE_BPS = 100;

/** Suppliers, requisitions, purchase orders, goods receipt (GRN), purchase invoices and price history. */
export class Procurement {
  /** @param {import('../kernel/repo.js').Repo} repo @param {import('./stock.js').Stock} stock */
  constructor(repo, stock) {
    this.repo = repo;
    this.stock = stock;
  }

  async saveSupplier(ctx, input) {
    requirePerm(ctx, 'purchasing.manage');
    const d = parse(supplierSchema, input);
    const tx = this.repo.tx(ctx);
    const e = tx.insert('supplier', { ...d, status: 'active' }, { id: newId('SUP'), audit: 'supplier.create' });
    await tx.commit();
    return e;
  }

  async requisition(ctx, outletId, lines) {
    requirePerm(ctx, 'purchasing.request', outletId);
    const tx = this.repo.tx(ctx);
    const e = tx.insert(
      'requisition',
      { lines, status: 'submitted', requestedBy: ctx.actor.id },
      { id: newId('REQ'), outletId, audit: 'requisition.submit' },
    );
    await tx.commit();
    return e;
  }

  /** Price a PO line: base-unit quantity and total in paise, computed with integers only. */
  async #priceLine(ctx, l) {
    const ing = await this.repo.require(ctx, 'ingredient', l.ingredientId);
    const std = UNITS[l.unit];
    if (!std || std.base !== ing.data.baseUnit)
      throw validation(`Purchase unit ${l.unit} does not match ${ing.data.name}`);
    const qty = toBase(ing.data, l.qty, l.unit);
    const perUnitBase = std.factor * 1000;
    return {
      ingredientId: l.ingredientId,
      unit: l.unit,
      unitPrice: l.unitPrice,
      qty,
      received: 0,
      rejected: 0,
      lineTotal: mulQty(l.unitPrice, qty, perUnitBase),
      perUnitBase,
    };
  }

  async createPO(ctx, outletId, input) {
    requirePerm(ctx, 'purchasing.order', outletId);
    const d = parse(poSchema, input);
    const sup = await this.repo.require(ctx, 'supplier', d.supplierId);
    if (sup.data.status !== 'active') throw conflict('Supplier is inactive');
    const lines = [];
    for (const l of d.lines) lines.push(await this.#priceLine(ctx, l));
    const total = lines.reduce((a, l) => a + l.lineTotal, 0);
    const tx = this.repo.tx(ctx);
    const e = tx.insert(
      'purchase_order',
      {
        supplierId: d.supplierId,
        lines,
        total,
        status: 'draft',
        expectedAt: d.expectedAt ?? null,
        number: `PO-${financialYear(ctx.now()).slice(2, 4)}-${String(await this.repo.nextSeq(ctx, `po:${outletId}`)).padStart(5, '0')}`,
      },
      { id: newId('PO'), outletId, audit: 'po.create' },
    );
    await tx.commit();
    return e;
  }

  async sendPO(ctx, poId) {
    const po = await this.repo.require(ctx, 'purchase_order', poId);
    requirePerm(ctx, 'purchasing.order', po.outletId ?? undefined);
    if (po.data.status !== 'draft') throw conflict('Only draft orders can be sent');
    const tx = this.repo.tx(ctx);
    tx.update(po, { status: 'sent', sentAt: new Date(ctx.now()).toISOString() }, { audit: 'po.send' });
    await tx.commit();
  }

  /**
   * Receive goods against a PO. Accepted quantity enters stock at the PO price (weighted average); rejected
   * quantity does not and stays outstanding for replacement, as does anything not delivered (short).
   */
  async receive(ctx, poId, input) {
    const po = await this.repo.require(ctx, 'purchase_order', poId);
    const outletId = /** @type {string} */ (po.outletId);
    requirePerm(ctx, 'purchasing.receive', outletId);
    if (!['sent', 'partial'].includes(po.data.status)) throw conflict(`Purchase order is ${po.data.status}`);
    const lines = parse(s.arr(grnLine, { min: 1, max: 60 }), input);
    const batch = await this.stock.batch(
      ctx,
      outletId,
      lines.map((l) => l.ingredientId),
    );
    const poLines = structuredClone(po.data.lines);
    const grnLines = [];
    for (const l of lines) {
      const pl = poLines.find((x) => x.ingredientId === l.ingredientId);
      if (!pl) throw validation('Item is not on the purchase order', { ingredientId: l.ingredientId });
      const ing = await this.repo.require(ctx, 'ingredient', l.ingredientId);
      const received = toBase(ing.data, l.received, l.unit);
      const rejected = l.rejected ? toBase(ing.data, l.rejected, l.unit) : 0;
      if (rejected > received) throw validation('Rejected quantity exceeds received quantity');
      const limit = pl.qty + Math.floor((pl.qty * OVER_RECEIPT_BPS) / 10000);
      if (pl.received + (received - rejected) > limit)
        throw conflict('Receipt exceeds the ordered quantity', { ingredientId: l.ingredientId, ordered: pl.qty });
      const accepted = received - rejected;
      const value = mulQty(pl.unitPrice, accepted, pl.perUnitBase);
      if (accepted > 0)
        batch.add({
          ingredientId: l.ingredientId,
          type: 'purchase',
          qty: accepted,
          value,
          ref: po.id,
          data: { batch: l.batch, expiry: l.expiry, supplierId: po.data.supplierId },
        });
      pl.received += accepted;
      pl.rejected += rejected;
      grnLines.push({
        ingredientId: l.ingredientId,
        received,
        rejected,
        accepted,
        value,
        batch: l.batch ?? null,
        expiry: l.expiry ?? null,
        outstanding: Math.max(0, pl.qty - pl.received),
      });
    }
    const outstanding = poLines.reduce((a, l) => a + Math.max(0, l.qty - l.received), 0);
    const tx = this.repo.tx(ctx);
    const grn = tx.insert(
      'goods_receipt',
      {
        poId,
        supplierId: po.data.supplierId,
        lines: grnLines,
        status: 'received',
        receivedBy: ctx.actor.id,
        receivedAt: new Date(ctx.now()).toISOString(),
      },
      { id: newId('GRN'), outletId, audit: 'grn.receive' },
    );
    tx.update(po, { lines: poLines, status: outstanding === 0 ? 'received' : 'partial' }, { audit: 'po.receive' });
    batch.stage(tx);
    for (const l of grnLines) {
      const pl = poLines.find((x) => x.ingredientId === l.ingredientId);
      tx.ledger('supplier_price', {
        outletId,
        subject: `${po.data.supplierId}:${l.ingredientId}`,
        amount: pl.unitPrice,
        ref: grn.id,
        data: { unit: pl.unit, poId },
      });
    }
    await tx.commit();
    return grn;
  }

  /** Close a PO that will not be completed; the short quantity is recorded for supplier performance. */
  async closeShort(ctx, poId, reason) {
    const po = await this.repo.require(ctx, 'purchase_order', poId);
    requirePerm(ctx, 'purchasing.order', po.outletId ?? undefined);
    if (!['sent', 'partial'].includes(po.data.status)) throw conflict('Nothing to close');
    const short = po.data.lines.map((l) => ({ ingredientId: l.ingredientId, short: Math.max(0, l.qty - l.received) }));
    const tx = this.repo.tx(ctx);
    tx.update(po, { status: 'closed', closeReason: reason, short }, { audit: 'po.close_short' });
    await tx.commit();
    return short;
  }

  /** Three-way match of the supplier invoice against the PO price and what was actually accepted. */
  async recordInvoice(ctx, poId, { invoiceNo, lines }) {
    const po = await this.repo.require(ctx, 'purchase_order', poId);
    requirePerm(ctx, 'purchasing.manage', po.outletId ?? undefined);
    if (!invoiceNo) throw validation('Supplier invoice number is required');
    const variances = [];
    let total = 0;
    for (const l of lines) {
      const pl = po.data.lines.find((x) => x.ingredientId === l.ingredientId);
      if (!pl) throw validation('Item is not on the purchase order');
      const expected = mulQty(pl.unitPrice, pl.received, pl.perUnitBase);
      total += l.amount;
      if (Math.abs(l.amount - expected) * 10000 > PRICE_TOLERANCE_BPS * Math.max(expected, 1))
        variances.push({ ingredientId: l.ingredientId, invoiced: l.amount, expected });
    }
    const tx = this.repo.tx(ctx);
    const e = tx.insert(
      'purchase_invoice',
      {
        poId,
        supplierId: po.data.supplierId,
        invoiceNo,
        total,
        lines,
        status: variances.length ? 'variance' : 'matched',
        variances,
      },
      {
        id: newId('PIN'),
        outletId: po.outletId,
        unique: [['supplier-invoice', `${po.data.supplierId}:${invoiceNo}`]],
        audit: 'purchase_invoice.record',
      },
    );
    await tx.commit();
    return e;
  }

  /** Supplier price history for an ingredient, oldest first. */
  async priceHistory(ctx, supplierId, ingredientId) {
    requirePerm(ctx, 'purchasing.read');
    return (await this.repo.ledgerRows(ctx, 'supplier_price', { subject: `${supplierId}:${ingredientId}` })).map(
      (r) => ({ at: r.ts, unitPrice: r.amount, unit: r.data.unit }),
    );
  }

  /** Reorder suggestions: ingredients at or below the reorder point, with the quantity to buy. */
  async suggestReorders(ctx, outletId) {
    requirePerm(ctx, 'purchasing.read', outletId);
    return (await this.stock.lowStock(ctx, outletId)).map((l) => ({
      ingredientId: l.ingredientId,
      onHand: l.onHand,
      reorderPoint: l.reorderPoint,
    }));
  }
}
