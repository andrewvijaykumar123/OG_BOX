import { conflict, forbidden, validation } from '../kernel/errors.js';
import { parse, s } from '../kernel/validate.js';
import { newId, toIso } from '../kernel/util.js';
import { formatINR } from '../kernel/money.js';
import { requirePerm } from '../iam/rbac.js';
import { foodCost } from '../inventory/reports.js';
import { addDays } from '../insights/forecast.js';
import { businessDate } from '../tax/gst.js';

const date = s.str({ re: /^\d{4}-\d{2}-\d{2}$/ });
const range = { outletId: s.opt(s.str({ max: 40 })), from: date, to: date };

/** Questions are answered only by these approved, read-only analytical tools. */
const TOOLS = {
  sales_summary: {
    perm: 'reports.read',
    params: s.obj({ ...range }),
    source: 'completed orders, payments and refunds',
  },
  menu_engineering: {
    perm: 'reports.read',
    params: s.obj({ outletId: s.str({ max: 40 }), from: date, to: date }),
    source: 'completed order lines and recipe costs',
  },
  food_cost: {
    perm: 'reports.read',
    params: s.obj({ outletId: s.str({ max: 40 }), from: date, to: date }),
    source: 'stock ledger consumption and net sales',
  },
  channel_profitability: {
    perm: 'reports.read',
    params: s.obj({ outletId: s.str({ max: 40 }), from: date, to: date }),
    source: 'orders, stock ledger, rider earnings and payment fees',
  },
  delivery_sla: {
    perm: 'reports.read',
    params: s.obj({ outletId: s.str({ max: 40 }), from: date, to: date }),
    source: 'order and delivery timestamps',
  },
  customer_cohorts: {
    perm: 'crm.read',
    params: s.obj({ from: date, to: date }),
    source: 'completed orders with a customer id',
  },
  demand_forecast: {
    perm: 'reports.read',
    params: s.obj({ outletId: s.str({ max: 40 }), horizonDays: s.opt(s.int({ min: 1, max: 28 })) }),
    source: 'last 8 weeks of completed orders',
  },
  reorder_recommendations: {
    perm: 'purchasing.read',
    params: s.obj({ outletId: s.str({ max: 40 }), horizonDays: s.opt(s.int({ min: 1, max: 28 })) }),
    source: 'demand forecast, recipes, stock and open purchase orders',
  },
  reputation: {
    perm: 'reports.read',
    params: s.obj({ outletId: s.str({ max: 40 }) }),
    source: 'customer feedback cases',
  },
};

/** Actions the assistant may only propose. A person must approve each one explicitly. */
const ACTIONS = {
  refund: {
    perm: 'refund.request',
    params: s.obj({ paymentId: s.str({ max: 40 }), amount: s.int({ min: 1 }), reason: s.str({ min: 3, max: 120 }) }),
  },
  price_change: {
    perm: 'menu.write',
    params: s.obj({ itemId: s.str({ max: 40 }), price: s.int({ min: 0, max: 100_000_000 }) }),
  },
  purchase: {
    perm: 'purchasing.order',
    params: s.obj({
      outletId: s.str({ max: 40 }),
      supplierId: s.str({ max: 40 }),
      lines: s.arr(
        s.obj({
          ingredientId: s.str({ max: 40 }),
          qty: s.str({ re: /^\d+(\.\d{1,3})?$/ }),
          unit: s.str({ max: 12 }),
          unitPrice: s.int({ min: 0 }),
        }),
        { min: 1, max: 30 },
      ),
    }),
  },
};

/** Default planner: keyword intent matching. Replace with an LLM planner that returns the same `{ tool, params }` shape. */
export class RulePlanner {
  /** @param {string} q @param {{ today: string, outletId?: string }} c */
  plan(q, c) {
    const text = q.toLowerCase();
    const explicit = /(\d{4}-\d{2}-\d{2})\s*(?:to|-|\.\.)\s*(\d{4}-\d{2}-\d{2})/.exec(text);
    let from = addDays(c.today, -7);
    let to = addDays(c.today, -1);
    if (explicit) [, from, to] = explicit;
    else if (/yesterday/.test(text)) from = to = addDays(c.today, -1);
    else if (/today/.test(text)) from = to = c.today;
    else if (/this month/.test(text)) [from, to] = [`${c.today.slice(0, 8)}01`, c.today];
    else if (/last 30 days|past month/.test(text)) from = addDays(c.today, -30);
    const base = { outletId: c.outletId, from, to };
    const action =
      /\b(refund|change the price|set the price|reprice|raise the price|order more|place an order|purchase|buy)\b/.test(
        text,
      );
    if (action)
      return {
        kind: 'action',
        hint: /refund/.test(text) ? 'refund' : /price/.test(text) ? 'price_change' : 'purchase',
      };
    if (/reorder|restock|order more|stock up|running out/.test(text))
      return { kind: 'tool', tool: 'reorder_recommendations', params: { outletId: c.outletId, horizonDays: 7 } };
    if (/forecast|predict|expected demand|next week/.test(text))
      return { kind: 'tool', tool: 'demand_forecast', params: { outletId: c.outletId, horizonDays: 7 } };
    if (/food cost|cogs|cost of goods/.test(text)) return { kind: 'tool', tool: 'food_cost', params: base };
    if (/menu engineering|star|plow|puzzle|dog|best sell|top item|popular/.test(text))
      return { kind: 'tool', tool: 'menu_engineering', params: base };
    if (/profit|margin|contribution/.test(text)) return { kind: 'tool', tool: 'channel_profitability', params: base };
    if (/sla|late|delivery time|prep time|preparation/.test(text))
      return { kind: 'tool', tool: 'delivery_sla', params: base };
    if (/retention|cohort|repeat|ltv|lifetime/.test(text))
      return { kind: 'tool', tool: 'customer_cohorts', params: { from, to } };
    if (/rating|review|reputation|feedback|nps/.test(text))
      return { kind: 'tool', tool: 'reputation', params: { outletId: c.outletId } };
    if (/sales|revenue|takings|aov|discount|refund rate|tax/.test(text))
      return { kind: 'tool', tool: 'sales_summary', params: base };
    return { kind: 'none' };
  }
}

const money = (p) => formatINR(p);

/** Plain-language summaries built only from tool output (numbers are never invented by the planner). */
const SUMMARY = {
  sales_summary: (d) =>
    `Between ${d.from} and ${d.to} there were ${d.orders} completed orders with net sales of ${money(d.netSales)} (takings ${money(d.takings)}, tax ${money(d.tax)}), discounts of ${money(d.discounts)} and refunds of ${money(d.refunds)}.`,
  menu_engineering: (d) =>
    `Of ${d.items.length} costed items, ${d.items.filter((i) => i.class === 'star').length} are stars, ${d.items.filter((i) => i.class === 'plow_horse').length} plow horses, ${d.items.filter((i) => i.class === 'puzzle').length} puzzles and ${d.items.filter((i) => i.class === 'dog').length} dogs. ${d.unmapped.length} items have no recipe and are excluded.`,
  food_cost: (d) =>
    `Food cost was ${(d.foodCostBps / 100).toFixed(1)}% (${money(d.consumption)} consumed against ${money(d.sales)} net sales); wastage ${money(d.wastage)}.`,
  channel_profitability: (d) =>
    `Contribution margin by channel: ${
      Object.entries(d.channels)
        .map(([k, c]) => `${k} ${(c.marginBps / 100).toFixed(1)}%`)
        .join(', ') || 'no completed orders'
    }.`,
  delivery_sla: (d) =>
    `Preparation averaged ${d.prep.avgMin ?? 'n/a'} min (p90 ${d.prep.p90Min ?? 'n/a'}); delivery averaged ${d.delivery.avgMin ?? 'n/a'} min (p90 ${d.delivery.p90Min ?? 'n/a'}).`,
  customer_cohorts: (d) =>
    `${d.customers} identified customers; ${(d.repeatRateBps / 100).toFixed(1)}% ordered more than once; average lifetime value ${money(d.avgLtv)}.`,
  demand_forecast: (d) =>
    `Forecast for ${d.items.length} dishes over the next ${d.items[0]?.daily.length ?? 0} days using ${d.model}.`,
  reorder_recommendations: (d) =>
    `${d.recommendations.length} ingredients may run short in the next ${d.horizonDays} days. Nothing has been ordered.`,
  reputation: (d) =>
    `${d.count} feedback entries, average rating ${(d.avgRatingX100 / 100).toFixed(2)}, ${d.openCases} open cases.`,
};

/**
 * OG Intelligence: a tool-based assistant. It answers with evidence (source, rows, date range) and uncertainty, and it
 * can only run read-only tools. Consequential actions (refunds, price changes, purchases) become proposals that
 * stay inert until a person with the right permission approves them.
 */
export class Assistant {
  /**
   * @param {import('../kernel/repo.js').Repo} repo
   * @param {{ analytics: import('../insights/analytics.js').Analytics, planning: import('../insights/forecast.js').Planning, feedback: import('../engage/feedback.js').Feedback, payments: import('../pay/payments.js').Payments, procurement: import('../inventory/procurement.js').Procurement, catalog: import('../catalog/catalog.js').Catalog, planner?: { plan: Function } }} deps
   */
  constructor(repo, deps) {
    this.repo = repo;
    this.d = deps;
    this.planner = deps.planner ?? new RulePlanner();
  }

  async #run(ctx, tool, p) {
    const { analytics: a, planning: pl } = this.d;
    switch (tool) {
      case 'sales_summary':
        return p.outletId
          ? a.sales(ctx, p)
          : a.consolidated(ctx, p).then((c) => ({
              from: p.from,
              to: p.to,
              orders: c.total.orders,
              netSales: c.total.netSales,
              takings: c.total.takings,
              tax: c.total.tax,
              discounts: c.total.discounts,
              refunds: c.total.refunds,
              outlets: c.outlets,
            }));
      case 'menu_engineering':
        return a.menuEngineering(ctx, p);
      case 'food_cost':
        return foodCost(this.repo, ctx, p.outletId, p.from, p.to);
      case 'channel_profitability':
        return a.channelProfitability(ctx, p);
      case 'delivery_sla':
        return a.sla(ctx, p);
      case 'customer_cohorts':
        return a.cohorts(ctx, p);
      case 'demand_forecast':
        return pl.demand(ctx, p.outletId, { today: businessDate(ctx.now()), horizonDays: p.horizonDays ?? 7 });
      case 'reorder_recommendations':
        return pl.reorderRecommendations(ctx, p.outletId, {
          today: businessDate(ctx.now()),
          horizonDays: p.horizonDays ?? 7,
        });
      case 'reputation':
        return this.d.feedback.reputation(ctx, p.outletId);
      default:
        throw validation('Unknown tool');
    }
  }

  /** @param {import('../iam/rbac.js').Ctx} ctx @param {{ question?: string, tool?: string, params?: any, outletId?: string }} q */
  async ask(ctx, q) {
    requirePerm(ctx, 'ai.query');
    const today = businessDate(ctx.now());
    const plan = q.tool
      ? { kind: 'tool', tool: q.tool, params: q.params ?? {} }
      : this.planner.plan(String(q.question ?? '').slice(0, 500), { today, outletId: q.outletId });
    if (plan.kind === 'none')
      return {
        answer:
          'I can answer questions about sales, menu performance, food cost, delivery times, customers, reputation, demand forecasts and reorder needs. Try one of those.',
        tools: Object.keys(TOOLS),
      };
    if (plan.kind === 'action') {
      return {
        answer: `That is an action (${plan.hint}). I cannot perform it. Create a proposal with the exact details and a person must approve it.`,
        actionRequired: plan.hint,
        executed: false,
      };
    }
    const tool = TOOLS[plan.tool];
    if (!tool) throw validation('That question is outside the approved analytical tools');
    requirePerm(ctx, tool.perm, plan.params.outletId);
    const params = parse(tool.params, plan.params);
    const data = /** @type {any} */ (await this.#run(ctx, plan.tool, params));
    const rows =
      data.items?.length ?? data.cohorts?.length ?? data.recommendations?.length ?? data.orders ?? data.count ?? 1;
    const uncertainty =
      data.uncertainty ??
      (data.evidence
        ? `Forecast range reflects recent variation (model ${data.model}); treat low-confidence rows with caution.`
        : params.from && params.to
          ? 'Figures are exact for completed orders in the range; open or cancelled orders are excluded.'
          : 'Based on the current state of the data.');
    return {
      answer: SUMMARY[plan.tool](data),
      tool: plan.tool,
      params,
      data,
      executed: false,
      evidence: {
        source: tool.source,
        rows,
        computedAt: toIso(ctx.now()),
        model: data.model ?? null,
        ...(data.evidence ?? {}),
      },
      dateRange: params.from
        ? { from: params.from, to: params.to }
        : data.evidence
          ? { from: data.evidence.from, to: data.evidence.to }
          : null,
      uncertainty,
    };
  }

  /** Record a proposed action. It has no effect until `approve` is called by an authorised person. */
  async propose(ctx, { type, params, rationale, evidence }) {
    requirePerm(ctx, 'ai.query');
    const def = ACTIONS[type];
    if (!def) throw validation('Unsupported action type');
    requirePerm(ctx, def.perm);
    const p = parse(def.params, params);
    const tx = this.repo.tx(ctx);
    const e = tx.insert(
      'ai_action',
      {
        type,
        params: p,
        rationale: String(rationale ?? '').slice(0, 500),
        evidence: evidence ?? null,
        status: 'proposed',
        proposedBy: ctx.actor.id,
      },
      { id: newId('AIA'), audit: 'ai.propose' },
    );
    await tx.commit();
    return { id: e.id, status: 'proposed', executed: false };
  }

  /** A human confirms the proposal; it then runs through the normal service with the approver's own permissions. */
  async approve(ctx, id, { confirm }) {
    if (ctx.actor.kind !== 'user') throw forbidden('Only a signed-in person can approve AI proposals');
    const a = await this.repo.require(ctx, 'ai_action', id);
    if (confirm !== id) throw validation('Confirm by repeating the proposal id');
    if (a.data.status !== 'proposed') throw conflict(`Proposal is ${a.data.status}`);
    const def = ACTIONS[a.data.type];
    requirePerm(ctx, def.perm);
    const p = a.data.params;
    let result;
    if (a.data.type === 'refund')
      result = await this.d.payments.requestRefund(ctx, p.paymentId, { amount: p.amount, reason: p.reason });
    else if (a.data.type === 'price_change') await this.d.catalog.setPrice(ctx, p.itemId, p.price);
    else
      result = {
        poId: (await this.d.procurement.createPO(ctx, p.outletId, { supplierId: p.supplierId, lines: p.lines })).id,
        note: 'Draft purchase order created; it has not been sent.',
      };
    const tx = this.repo.tx(ctx);
    tx.update(
      a,
      { status: 'approved', approvedBy: ctx.actor.id, approvedAt: toIso(ctx.now()), result: result ?? null },
      { audit: 'ai.approve' },
    );
    await tx.commit();
    return { status: 'approved', result: result ?? null };
  }

  async reject(ctx, id) {
    const a = await this.repo.require(ctx, 'ai_action', id);
    requirePerm(ctx, ACTIONS[a.data.type].perm);
    if (a.data.status !== 'proposed') throw conflict(`Proposal is ${a.data.status}`);
    const tx = this.repo.tx(ctx);
    tx.update(a, { status: 'rejected', rejectedBy: ctx.actor.id }, { audit: 'ai.reject' });
    await tx.commit();
  }
}
