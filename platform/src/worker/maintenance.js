import { systemCtx } from '../kernel/events.js';

/**
 * Scheduled jobs run by the Worker cron trigger (every minute). Each job is idempotent and tenant scoped, so running it
 * twice or concurrently is safe.
 */
export async function runMaintenance(p) {
  const out = {
    events: await p.bus.drainAll(),
    webhooks: { delivered: 0, retried: 0, dead: 0 },
    holds: 0,
    offers: 0,
    retention: 0,
    alerts: 0,
  };
  let tenants = (await p.db.all("SELECT id AS tenant_id FROM tenants WHERE status = 'active'")).map(
    (r) => r.tenant_id,
  );
  if (!tenants.length) {
    tenants = (await p.db.all("SELECT DISTINCT tenant_id FROM entities WHERE kind = 'outlet'")).map(
      (r) => r.tenant_id,
    );
  }
  for (const tenantId of tenants) {
    const ctx = systemCtx(tenantId, p.now);
    const w = await p.webhooks.deliverDue(ctx);
    for (const k of Object.keys(w)) out.webhooks[k] += w[k];
    for (const o of await p.repo.listAll(ctx, 'outlet', { where: { status: 'active' } })) {
      out.holds += await p.reservations.expireHolds(ctx, o.id);
      out.holds += await p.events.expireHolds(ctx, o.id);
      out.offers += await p.delivery.expireOffers(ctx, o.id);
      await p.reservations.expireNotified(ctx, o.id);
    }
    // retention runs once a day per tenant (06:00 UTC window)
    const d = new Date(p.now());
    if (d.getUTCHours() === 6 && d.getUTCMinutes() < 1)
      out.retention += (await p.privacy.runRetention(tenantId)).customersErased;
  }
  await p.limiter.purge(60);
  await p.tenants.flush().catch(() => undefined);
  const t = new Date(p.now());
  if (t.getUTCMinutes() === 0) {
    out.alerts = await p.anomalies.scan({ lookbackDays: 2 });
    const safe = (fn) => fn().catch((e) => `error: ${String(e?.message ?? e).slice(0, 80)}`);
    out.trialsEnded = await safe(() => p.control.sweep());
    out.playbooks = await safe(() => p.playbooks.run());
    if (t.getUTCHours() === 1 && t.getUTCDate() === 1) {
      const prev = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
      out.invoices = await safe(() => p.pbilling.generate(prev));
    }
    if (t.getUTCHours() === 2) out.dunning = await safe(() => p.pbilling.dunning());
  }
  return out;
}
