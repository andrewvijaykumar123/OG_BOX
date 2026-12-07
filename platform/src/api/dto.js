/**
 * Response mappers. Entities are never serialised directly: every field returned to API clients is listed here, so
 * encrypted contact data, internal flags and other customers' details cannot leak by accident.
 */
const money = (t) => ({
  taxable: t.taxable,
  cgst: t.cgst,
  sgst: t.sgst,
  igst: t.igst,
  tax: t.tax,
  discount: t.discount,
  roundOff: t.roundOff,
  payable: t.payable,
});

export const order = (e) => ({
  id: e.id,
  number: e.data.number,
  outletId: e.outletId,
  status: e.data.status,
  channel: e.data.channel,
  tableCode: e.data.tableCode ?? null,
  customerId: e.data.customerId ?? null,
  lines: e.data.lines.map((l) => ({
    id: l.id,
    itemId: l.itemId,
    name: l.name,
    qty: l.qty,
    unitPrice: l.unitPrice,
    state: l.state,
    notes: l.notes,
  })),
  discounts: (e.data.discounts ?? []).map((d) => ({ reason: d.reason, amount: d.amount })),
  totals: money(e.data.totals),
  paid: e.data.paid,
  refunded: e.data.refunded,
  businessDate: e.data.businessDate,
  createdAt: e.createdAt,
  updatedAt: e.updatedAt,
  version: e.version,
});

export const invoice = (e) => ({
  id: e.id,
  number: e.data.number,
  orderId: e.data.orderId,
  date: e.data.date,
  seller: e.data.seller,
  placeOfSupply: e.data.placeOfSupply,
  lines: e.data.lines,
  totals: money(e.data.totals),
  summary: e.data.summary,
  status: e.data.status,
});

export const menuItem = (m) => ({
  id: m.id,
  name: m.name,
  categoryId: m.categoryId,
  price: m.price,
  rateBps: m.rateBps,
  hsn: m.hsn,
  veg: m.veg,
  available: m.available,
});

export const page = (p, map) => ({ items: p.items.map(map), nextCursor: p.nextCursor });
