import { notFound, validation } from '../kernel/errors.js';
import { parse, s, sanitizeText } from '../kernel/validate.js';
import { newId, toIso } from '../kernel/util.js';

const annSchema = s.obj({
  tenantId: s.str({ min: 1, max: 40, re: /^(\*|[A-Za-z0-9_-]+)$/ }),
  kind: s.enum(['banner', 'maintenance']),
  severity: s.enum(['info', 'warning', 'critical']),
  title: s.str({ min: 3, max: 80 }),
  body: s.str({ min: 0, max: 400 }),
  startsAt: s.opt(s.str({ max: 30 })),
  endsAt: s.str({ max: 30 }),
  blocksWrites: s.opt(s.bool()),
});

const view = (r) => ({
  id: r.id,
  tenantId: r.tenant_id,
  kind: r.kind,
  severity: r.severity,
  title: r.title,
  body: r.body,
  startsAt: r.starts_at,
  endsAt: r.ends_at,
  blocksWrites: !!r.blocks_writes,
  cancelled: !!r.cancelled,
  createdBy: r.created_by,
});

/** Announcements and maintenance windows. A maintenance window can pause writes for the affected tenants. */
export class Announcements {
  /** @param {any} p platform */
  constructor(p) {
    this.p = p;
  }

  async create(input, actor) {
    const d = parse(annSchema, input);
    const starts = d.startsAt ? Date.parse(d.startsAt) : this.p.now();
    const ends = Date.parse(d.endsAt);
    if (Number.isNaN(starts) || Number.isNaN(ends)) throw validation('Use ISO dates for the start and end');
    if (ends <= starts) throw validation('The end must be after the start');
    if (ends - starts > 30 * 86_400_000) throw validation('An announcement can run for at most 30 days');
    if (d.kind === 'maintenance' && ends - starts > 24 * 3_600_000)
      throw validation('A maintenance window can last at most 24 hours');
    if (d.blocksWrites && d.kind !== 'maintenance') throw validation('Only maintenance windows can pause writes');
    if (d.tenantId !== '*') await this.p.tenants.require(d.tenantId);
    const id = newId('ANN', 8);
    await this.p.db.run(
      'INSERT INTO announcements (id, tenant_id, kind, severity, title, body, starts_at, ends_at, blocks_writes, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      [
        id,
        d.tenantId,
        d.kind,
        d.severity,
        sanitizeText(d.title, 80),
        sanitizeText(d.body, 400),
        toIso(starts),
        toIso(ends),
        d.blocksWrites ? 1 : 0,
        actor,
        toIso(this.p.now()),
      ],
    );
    this.p.control.cache.clear();
    await this.p.console.audit(actor, 'announcement.create', d.tenantId, {
      id,
      kind: d.kind,
      blocksWrites: !!d.blocksWrites,
    });
    return view(await this.p.db.first('SELECT * FROM announcements WHERE id = ?', [id]));
  }

  async list() {
    const rows = await this.p.db.all('SELECT * FROM announcements ORDER BY created_at DESC LIMIT 100');
    const now = toIso(this.p.now());
    return rows.map((r) => ({ ...view(r), live: !r.cancelled && r.starts_at <= now && r.ends_at > now }));
  }

  async cancel(id, actor) {
    if (!(await this.p.db.first('SELECT 1 AS x FROM announcements WHERE id = ?', [id]))) throw notFound('Announcement');
    await this.p.db.run('UPDATE announcements SET cancelled = 1 WHERE id = ?', [id]);
    this.p.control.cache.clear();
    await this.p.console.audit(actor, 'announcement.cancel', id, {});
    return { ok: true };
  }

  /** What a tenant's own apps should show right now (live or starting within a day). */
  async forTenant(tenantId) {
    const now = this.p.now();
    const rows = await this.p.db.all(
      `SELECT * FROM announcements WHERE cancelled = 0 AND tenant_id IN (?, '*') AND ends_at > ? AND starts_at <= ? ORDER BY starts_at`,
      [tenantId, toIso(now), toIso(now + 86_400_000)],
    );
    return rows.map((r) => ({ ...view(r), live: r.starts_at <= toIso(now) }));
  }
}

const triggerSchema = s.obj({
  type: s.enum(['alert', 'health_below', 'invoice_overdue', 'quota']),
  kind: s.opt(s.str({ max: 40, re: /^[a-z_]+$/ })),
  severity: s.opt(s.enum(['info', 'warning', 'critical'])),
  score: s.opt(s.int({ min: 1, max: 100 })),
  days: s.opt(s.int({ min: 0, max: 90 })),
  pct: s.opt(s.int({ min: 50, max: 200 })),
});
const actionSchema = s.obj({
  type: s.enum(['announce', 'restrict', 'note']),
  title: s.opt(s.str({ max: 80 })),
  body: s.opt(s.str({ max: 400 })),
});
const pbSchema = s.obj({
  name: s.str({ min: 3, max: 80 }),
  tenantId: s.opt(s.str({ max: 40, re: /^(\*|[A-Za-z0-9_-]+)$/ })),
  trigger: triggerSchema,
  action: actionSchema,
  dryRun: s.opt(s.bool()),
});

/**
 * Rule playbooks: a trigger (alert, health score, overdue invoice, quota) paired with an action (announce, restrict,
 * note). New playbooks start in dry-run mode, so you can see what they would do before they act. At most one run per
 * playbook, tenant and day.
 */
export class Playbooks {
  /** @param {any} p platform */
  constructor(p) {
    this.p = p;
  }

  async create(input, actor) {
    const d = parse(pbSchema, input);
    if (d.trigger.type === 'health_below' && !d.trigger.score) throw validation('Set the health score threshold');
    if (d.trigger.type === 'quota' && !d.trigger.pct) throw validation('Set the quota percentage');
    if (d.action.type === 'announce' && !d.action.title) throw validation('Announcements need a title');
    const tenantId = d.tenantId ?? '*';
    if (tenantId !== '*') await this.p.tenants.require(tenantId);
    const id = newId('PBK', 8);
    await this.p.db.run(
      'INSERT INTO playbooks (id, name, tenant_id, trigger, action, dry_run, enabled, created_by, created_at) VALUES (?,?,?,?,?,?,1,?,?)',
      [
        id,
        sanitizeText(d.name, 80),
        tenantId,
        JSON.stringify(d.trigger),
        JSON.stringify(d.action),
        d.dryRun === false ? 0 : 1,
        actor,
        toIso(this.p.now()),
      ],
    );
    await this.p.console.audit(actor, 'playbook.create', id, { name: d.name, dryRun: d.dryRun !== false });
    return this.#get(id);
  }

  async #get(id) {
    const r = await this.p.db.first('SELECT * FROM playbooks WHERE id = ?', [id]);
    if (!r) throw notFound('Playbook');
    return {
      id: r.id,
      name: r.name,
      tenantId: r.tenant_id,
      trigger: JSON.parse(r.trigger),
      action: JSON.parse(r.action),
      dryRun: !!r.dry_run,
      enabled: !!r.enabled,
    };
  }

  async list() {
    const rows = await this.p.db.all('SELECT * FROM playbooks ORDER BY created_at DESC LIMIT 100');
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      tenantId: r.tenant_id,
      trigger: JSON.parse(r.trigger),
      action: JSON.parse(r.action),
      dryRun: !!r.dry_run,
      enabled: !!r.enabled,
    }));
  }

  async update(id, { enabled, dryRun }, actor) {
    await this.#get(id);
    if (enabled !== undefined)
      await this.p.db.run('UPDATE playbooks SET enabled = ? WHERE id = ?', [enabled ? 1 : 0, id]);
    if (dryRun !== undefined)
      await this.p.db.run('UPDATE playbooks SET dry_run = ? WHERE id = ?', [dryRun ? 1 : 0, id]);
    await this.p.console.audit(actor, 'playbook.update', id, { enabled, dryRun });
    return this.#get(id);
  }

  async remove(id, actor) {
    await this.#get(id);
    await this.p.db.run('DELETE FROM playbooks WHERE id = ?', [id]);
    await this.p.console.audit(actor, 'playbook.delete', id, {});
    return { ok: true };
  }

  async runs() {
    const rows = await this.p.db.all(
      `SELECT r.*, p.name, t.name AS brand FROM playbook_runs r LEFT JOIN playbooks p ON p.id = r.playbook_id LEFT JOIN tenants t ON t.id = r.tenant_id ORDER BY r.ts DESC LIMIT 100`,
    );
    return rows.map((r) => ({
      id: r.id,
      playbook: r.name,
      brand: r.brand ?? r.tenant_id,
      day: r.day,
      dryRun: !!r.dry_run,
      result: r.result,
      ts: r.ts,
    }));
  }

  async #matches(trigger, tenantId, ctx) {
    const day = toIso(this.p.now() - 2 * 86_400_000).slice(0, 10);
    if (trigger.type === 'alert') {
      const row = await this.p.db.first(
        `SELECT message FROM alerts WHERE tenant_id = ? AND status = 'open' AND day >= ? AND kind LIKE ? ${trigger.severity ? 'AND severity = ?' : ''} LIMIT 1`,
        [tenantId, day, `${trigger.kind ?? ''}%`, ...(trigger.severity ? [trigger.severity] : [])],
      );
      return row ? row.message : null;
    }
    if (trigger.type === 'health_below') {
      const b = (await ctx.portfolio()).brands.find((x) => x.id === tenantId);
      return b && b.orders > 0 && b.health.score < trigger.score
        ? `Health score ${b.health.score} is below ${trigger.score}`
        : null;
    }
    if (trigger.type === 'invoice_overdue') {
      const cutoff = toIso(this.p.now() - (trigger.days ?? 0) * 86_400_000);
      const row = await this.p.db.first(
        `SELECT id FROM invoices_platform WHERE tenant_id = ? AND status = 'overdue' AND due_at < ? LIMIT 1`,
        [tenantId, cutoff],
      );
      return row ? `Invoice ${row.id} is overdue` : null;
    }
    const v = (await this.p.control.view(tenantId)).effective;
    const pct = v.limits.ordersPerMonth ? Math.round((v.usage.orders * 100) / v.limits.ordersPerMonth) : 0;
    return pct >= trigger.pct ? `Orders at ${pct}% of the monthly limit` : null;
  }

  /** Evaluate every enabled playbook. Returns how many fired (dry runs included). */
  async run() {
    const pbs = (await this.list()).filter((x) => x.enabled);
    if (!pbs.length) return 0;
    let portfolio;
    const ctx = { portfolio: async () => (portfolio ??= await this.p.insights.portfolio({ days: '28' })) };
    const day = toIso(this.p.now()).slice(0, 10);
    const tenants = await this.p.db.all(
      `SELECT id FROM tenants WHERE status IN ('active', 'trial', 'past_due') AND demo = 0`,
    );
    let fired = 0;
    for (const pb of pbs) {
      for (const { id } of tenants) {
        if (pb.tenantId !== '*' && pb.tenantId !== id) continue;
        if (
          await this.p.db.first(
            'SELECT 1 AS x FROM playbook_runs WHERE playbook_id = ? AND tenant_id = ? AND day = ?',
            [pb.id, id, day],
          )
        )
          continue;
        const why = await this.#matches(pb.trigger, id, ctx).catch(() => null);
        if (!why) continue;
        let result = `${pb.dryRun ? 'Would ' : ''}${pb.action.type}: ${why}`;
        if (!pb.dryRun) {
          try {
            if (pb.action.type === 'announce')
              await this.p.announcements.create(
                {
                  tenantId: id,
                  kind: 'banner',
                  severity: 'warning',
                  title: pb.action.title,
                  body: pb.action.body ?? why,
                  endsAt: toIso(this.p.now() + 7 * 86_400_000),
                },
                `playbook:${pb.id}`,
              );
            else if (pb.action.type === 'restrict')
              await this.p.tenants.setState(id, 'restricted', pb.name, `playbook:${pb.id}`);
          } catch (e) {
            result = `Failed: ${String(e?.message ?? e).slice(0, 120)}`;
          }
        }
        await this.p.db.run(
          'INSERT INTO playbook_runs (id, playbook_id, tenant_id, day, dry_run, result, ts) VALUES (?,?,?,?,?,?,?)',
          [newId('PBR', 8), pb.id, id, day, pb.dryRun ? 1 : 0, sanitizeText(result, 300), toIso(this.p.now())],
        );
        await this.p.console.audit(`playbook:${pb.id}`, pb.dryRun ? 'playbook.dryrun' : 'playbook.run', id, {
          action: pb.action.type,
          why,
        });
        fired++;
      }
    }
    return fired;
  }
}
