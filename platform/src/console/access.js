import { forbidden, notFound, validation } from '../kernel/errors.js';
import { parse, s, sanitizeText } from '../kernel/validate.js';
import { newId, toIso } from '../kernel/util.js';
import { newTotpSecret } from '../iam/mfa.js';
import { hashPassword } from './auth.js';

/** Console roles and the permissions each one holds. `owner` holds everything. */
export const ROLES = {
  owner: ['*'],
  support: ['read', 'alerts', 'rebuild', 'support', 'comms', 'menu'],
  finance: ['read', 'export', 'billing', 'plan'],
  analyst: ['read', 'export'],
  auditor: ['read', 'export', 'audit'],
};
export const can = (role, perm) => !!ROLES[role] && (ROLES[role].includes('*') || ROLES[role].includes(perm));

const userSchema = s.obj({
  username: s.str({ min: 3, max: 30, re: /^[a-z0-9][a-z0-9._-]+$/ }),
  role: s.enum(Object.keys(ROLES)),
  password: s.str({ min: 12, max: 100, trim: false }),
  mfa: s.opt(s.bool()),
});
const view = (r) => ({
  id: r.id,
  username: r.username,
  role: r.role,
  active: !!r.active,
  mfa: !!r.totp,
  createdBy: r.created_by,
  createdAt: r.created_at,
});

/** Additional console operators beyond the break-glass account in the `CONSOLE_ADMIN` secret. */
export class ConsoleUsers {
  /** @param {any} p platform */
  constructor(p) {
    this.p = p;
  }

  async list() {
    const rows = await this.p.db.all('SELECT * FROM console_users ORDER BY username');
    return [
      {
        id: 'root',
        username: this.p.console.admin?.u,
        role: 'owner',
        active: true,
        mfa: !!this.p.console.admin?.totp,
        root: true,
      },
      ...rows.map(view),
    ];
  }

  /** Owners always get TOTP. Creating one needs a different owner's approval once any other owner exists. */
  async create(input, session) {
    const actor = session.actor;
    const d = parse(userSchema, input);
    if (
      d.username === this.p.console.admin?.u ||
      (await this.p.db.first('SELECT 1 AS x FROM console_users WHERE username = ?', [d.username]))
    )
      throw validation('That username is taken');
    const h = await hashPassword(d.password);
    const totp = d.mfa || d.role === 'owner' ? newTotpSecret() : null;
    const row = { id: newId('CUS', 8), username: d.username, role: d.role, ...h, totp };
    const res =
      d.role === 'owner'
        ? await this.p.approvals2.submit('user.create', null, row, session, () => this.insert(row, actor), {
            always: true,
          })
        : await this.insert(row, actor);
    return res.pending ? res : { ...res, totpSecret: totp };
  }

  /** Persist a prepared user row (also the executor for an approved owner creation). */
  async insert(row, actor) {
    if (
      row.username === this.p.console.admin?.u ||
      (await this.p.db.first('SELECT 1 AS x FROM console_users WHERE username = ?', [row.username]))
    )
      throw validation('That username is taken');
    await this.p.db.run(
      'INSERT INTO console_users (id, username, role, salt, hash, iter, totp, active, created_by, created_at) VALUES (?,?,?,?,?,?,?,1,?,?)',
      [row.id, row.username, row.role, row.salt, row.hash, row.iter, row.totp, actor, toIso(this.p.now())],
    );
    await this.p.console.audit(actor, 'user.create', row.username, { role: row.role, mfa: !!row.totp });
    return view(await this.p.db.first('SELECT * FROM console_users WHERE id = ?', [row.id]));
  }

  /** Promote to (or reactivate as) owner; runs directly or as the executor of an approved request. */
  async applyOwner({ id, role, active, totp }, actor) {
    const u = await this.p.db.first('SELECT * FROM console_users WHERE id = ?', [id]);
    if (!u) throw notFound('User');
    if (totp && !u.totp) await this.p.db.run('UPDATE console_users SET totp = ? WHERE id = ?', [totp, id]);
    if (role) await this.p.db.run('UPDATE console_users SET role = ? WHERE id = ?', [role, id]);
    if (active !== undefined)
      await this.p.db.run('UPDATE console_users SET active = ? WHERE id = ?', [active ? 1 : 0, id]);
    await this.p.db.run('UPDATE console_sessions SET revoked = 1 WHERE user_id = ?', [id]);
    await this.p.console.audit(actor, 'user.owner', u.username, { role, active });
    return view(await this.p.db.first('SELECT * FROM console_users WHERE id = ?', [id]));
  }

  /** Change role or active flag, or reset the password. Sessions are revoked so changes apply immediately. */
  async update(id, input, session) {
    const actor = session.actor;
    const u = await this.p.db.first('SELECT * FROM console_users WHERE id = ?', [id]);
    if (!u) throw notFound('User');
    const d = parse(
      s.obj({
        role: s.opt(s.enum(Object.keys(ROLES))),
        active: s.opt(s.bool()),
        password: s.opt(s.str({ min: 12, max: 100, trim: false })),
      }),
      input,
    );
    const ownerGrant =
      (d.role === 'owner' && u.role !== 'owner') ||
      (d.active === true && !u.active && (u.role === 'owner' || d.role === 'owner'));
    let approval;
    let totpSecret;
    if (ownerGrant) {
      totpSecret = u.totp ? undefined : newTotpSecret();
      const change = { id, role: d.role, active: d.active, totp: totpSecret };
      approval = await this.p.approvals2.submit(
        'user.owner',
        null,
        change,
        session,
        () => this.applyOwner(change, actor),
        {
          always: true,
        },
      );
    }
    if (d.role && !ownerGrant) await this.p.db.run('UPDATE console_users SET role = ? WHERE id = ?', [d.role, id]);
    if (d.active !== undefined && !ownerGrant)
      await this.p.db.run('UPDATE console_users SET active = ? WHERE id = ?', [d.active ? 1 : 0, id]);
    if (d.password) {
      const h = await hashPassword(d.password);
      await this.p.db.run('UPDATE console_users SET salt = ?, hash = ?, iter = ? WHERE id = ?', [
        h.salt,
        h.hash,
        h.iter,
        id,
      ]);
    }
    await this.p.db.run('UPDATE console_sessions SET revoked = 1 WHERE user_id = ?', [id]);
    await this.p.console.audit(actor, 'user.update', u.username, {
      role: ownerGrant ? undefined : d.role,
      active: ownerGrant ? undefined : d.active,
      password: !!d.password,
      ownerPending: !!approval?.pending,
    });
    const now = view(await this.p.db.first('SELECT * FROM console_users WHERE id = ?', [id]));
    return approval?.pending ? { ...now, pending: true, approvalId: approval.approvalId, totpSecret } : now;
  }

  /** Lets an operator change their own password (the break-glass account is changed through the secret). */
  async changeOwnPassword(session, current, next, ip) {
    if (!session.userId) throw validation('The break-glass account password is changed with scripts/console-admin.js');
    if (typeof next !== 'string' || next.length < 12 || next.length > 100) throw validation('Use 12 to 100 characters');
    await this.p.console.confirm(session, { password: current }, ip);
    const h = await hashPassword(next);
    await this.p.db.run('UPDATE console_users SET salt = ?, hash = ?, iter = ? WHERE id = ?', [
      h.salt,
      h.hash,
      h.iter,
      session.userId,
    ]);
    await this.p.db.run('UPDATE console_sessions SET revoked = 1 WHERE user_id = ? AND id != ?', [
      session.userId,
      session.id,
    ]);
    await this.p.console.audit(session.actor, 'user.password', session.actor, {});
    return { ok: true };
  }
}

/**
 * Maker-checker for consequential actions. When the `makerChecker` setting is on, the requester's action is stored and
 * runs only after a different owner approves it. When it is off, actions run immediately (still step-up confirmed).
 */
export class ConsoleApprovals {
  /** @param {any} p platform */
  constructor(p) {
    this.p = p;
    /** @type {Map<string, (payload: any, who: { requestedBy: string, approvedBy: string }) => Promise<any>>} */
    this.executors = new Map();
  }

  register(action, fn) {
    this.executors.set(action, fn);
  }

  async setting() {
    return (await this.p.db.first(`SELECT value FROM console_settings WHERE key = 'makerChecker'`))?.value === 'on';
  }

  async owners() {
    const rows = await this.p.db.all(`SELECT username FROM console_users WHERE role = 'owner' AND active = 1`);
    return [this.p.console.admin?.u, ...rows.map((r) => r.username)].filter(Boolean);
  }

  /**
   * Turning maker-checker off is itself a checked action: while it is on, the request needs a different owner's approval
   * (otherwise one owner could switch it off and then act alone).
   */
  async setMakerChecker(on, session) {
    if (on && (await this.owners()).length < 2) throw validation('Add a second owner before turning maker-checker on');
    if (!on && (await this.setting()))
      return this.submit(
        'settings.makerChecker',
        null,
        { on: false },
        session,
        () => this.applyMakerChecker(false, session.actor),
        {
          always: true,
        },
      );
    return this.applyMakerChecker(on, session.actor);
  }

  async applyMakerChecker(on, actor) {
    await this.p.db.run(
      `INSERT INTO console_settings (key, value) VALUES ('makerChecker', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      [on ? 'on' : 'off'],
    );
    await this.p.console.audit(actor, 'settings.makerChecker', null, { on });
    return { makerChecker: on };
  }

  /**
   * Run now, or park for a second owner. `always` actions (owner grants, disabling maker-checker) are parked whenever
   * another owner exists, even if the setting is off; with no other owner they run directly so the first one can be added.
   */
  async submit(action, tenantId, payload, session, run, { always = false } = {}) {
    const others = (await this.owners()).filter((u) => u !== session.actor);
    if (!(await this.setting()) && !(always && others.length)) return run();
    if (!others.length) {
      if (always) return run(); // sole owner: nobody else can approve, so owner-management stays possible
      throw validation('Maker-checker is on but there is no second owner to approve');
    }
    const id = newId('APV', 10);
    const t = this.p.now();
    await this.p.db.run(
      'INSERT INTO console_approvals (id, action, tenant_id, payload, requested_by, requested_at, expires_at) VALUES (?,?,?,?,?,?,?)',
      [id, action, tenantId, JSON.stringify(payload), session.actor, toIso(t), toIso(t + 24 * 3_600_000)],
    );
    await this.p.console.audit(session.actor, 'approval.request', tenantId, { id, action });
    return { pending: true, approvalId: id };
  }

  async list(status = 'pending') {
    const rows = await this.p.db.all(
      'SELECT * FROM console_approvals WHERE status = ? ORDER BY requested_at DESC LIMIT 100',
      [status],
    );
    return rows.map((r) => ({
      id: r.id,
      action: r.action,
      tenantId: r.tenant_id,
      payload: Object.fromEntries(
        Object.entries(JSON.parse(r.payload)).filter(([k]) => !['salt', 'hash', 'iter', 'totp'].includes(k)),
      ),
      status: r.status,
      requestedBy: r.requested_by,
      requestedAt: r.requested_at,
      expiresAt: r.expires_at,
      decidedBy: r.decided_by,
      decidedAt: r.decided_at,
      note: r.note,
    }));
  }

  async decide(id, approve, session, note) {
    const a = await this.p.db.first('SELECT * FROM console_approvals WHERE id = ?', [id]);
    if (!a) throw notFound('Approval');
    if (a.status !== 'pending') throw validation('This request has already been decided');
    if (Date.parse(a.expires_at) < this.p.now()) {
      await this.p.db.run(`UPDATE console_approvals SET status = 'expired' WHERE id = ?`, [id]);
      throw validation('This request has expired; ask for it again');
    }
    if (a.requested_by === session.actor) throw forbidden('A different owner must decide this request');
    const status = approve ? 'approved' : 'rejected';
    if (!approve) {
      const upd = await this.p.db.run(
        `UPDATE console_approvals SET status = 'rejected', decided_by = ?, decided_at = ?, note = ? WHERE id = ? AND status = 'pending'`,
        [session.actor, toIso(this.p.now()), sanitizeText(note ?? '', 200), id],
      );
      if (upd.changes !== 1) throw validation('This request was decided by someone else');
      await this.p.console.audit(session.actor, 'approval.rejected', a.tenant_id, {
        id,
        action: a.action,
        requestedBy: a.requested_by,
      });
      return { status: 'rejected' };
    }
    const claim = await this.p.db.run(
      `UPDATE console_approvals SET status = 'executing' WHERE id = ? AND status = 'pending'`,
      [id],
    );
    if (claim.changes !== 1) throw validation('This request was decided by someone else');
    const run = this.executors.get(a.action);
    if (!run) {
      await this.p.db.run(`UPDATE console_approvals SET status = 'failed', note = ? WHERE id = ?`, [
        'Unknown action',
        id,
      ]);
      throw validation('This action can no longer be run');
    }
    const payload = JSON.parse(a.payload);
    let result;
    try {
      result = await run(payload, { requestedBy: a.requested_by, approvedBy: session.actor });
    } catch (e) {
      await this.p.db.run(
        `UPDATE console_approvals SET status = 'failed', decided_by = ?, decided_at = ?, note = ? WHERE id = ?`,
        [session.actor, toIso(this.p.now()), sanitizeText(String(e?.message ?? e), 200), id],
      );
      throw e;
    }
    await this.p.db.run(
      `UPDATE console_approvals SET status = ?, decided_by = ?, decided_at = ?, note = ? WHERE id = ?`,
      [status, session.actor, toIso(this.p.now()), sanitizeText(note ?? '', 200), id],
    );
    await this.p.console.audit(session.actor, `approval.${status}`, a.tenant_id, {
      id,
      action: a.action,
      requestedBy: a.requested_by,
    });
    if ((a.action === 'user.create' || a.action === 'user.owner') && payload.totp) {
      result = { ...(result && typeof result === 'object' ? result : {}), totpSecret: payload.totp };
    }
    return { status, result };
  }
}

/**
 * Support access: a time-boxed (5 to 30 minutes), read-only look at a tenant's setup, granted for a stated reason.
 * Every grant and view is written to the tenant-visible support log.
 */
export class Support {
  /** @param {any} p platform */
  constructor(p) {
    this.p = p;
  }

  async start(tenantId, session, { reason, minutes }) {
    await this.p.tenants.require(tenantId);
    const why = sanitizeText(reason ?? '', 200);
    if (why.length < 10) throw validation('Give a reason of at least 10 characters');
    const mins = Math.min(30, Math.max(5, Number(minutes) || 15));
    const id = newId('SUP', 8);
    const t = this.p.now();
    await this.p.db.run(
      'INSERT INTO support_grants (id, tenant_id, actor, reason, started_at, expires_at) VALUES (?,?,?,?,?,?)',
      [id, tenantId, session.actor, why, toIso(t), toIso(t + mins * 60_000)],
    );
    await this.p.control.logForTenant(tenantId, session.actor, 'support.access.start', { reason: why, minutes: mins });
    await this.p.console.audit(session.actor, 'support.start', tenantId, { reason: why, minutes: mins });
    return { id, expiresAt: toIso(t + mins * 60_000) };
  }

  async end(tenantId, session) {
    await this.p.db.run('UPDATE support_grants SET revoked = 1 WHERE tenant_id = ? AND actor = ? AND revoked = 0', [
      tenantId,
      session.actor,
    ]);
    await this.p.control.logForTenant(tenantId, session.actor, 'support.access.end', {});
    return { ok: true };
  }

  async hasGrant(tenantId, session) {
    return !!(await this.p.db.first(
      'SELECT 1 AS x FROM support_grants WHERE tenant_id = ? AND actor = ? AND revoked = 0 AND expires_at > ? LIMIT 1',
      [tenantId, session.actor, toIso(this.p.now())],
    ));
  }

  async grant(tenantId, session) {
    const g = await this.p.db.first(
      'SELECT * FROM support_grants WHERE tenant_id = ? AND actor = ? AND revoked = 0 AND expires_at > ? ORDER BY started_at DESC LIMIT 1',
      [tenantId, session.actor, toIso(this.p.now())],
    );
    if (!g) throw forbidden('Start support access with a reason first');
    return g;
  }

  /** Read-only picture of how the tenant is set up and doing. No order, customer or payment data. */
  async view(tenantId, session) {
    const g = await this.grant(tenantId, session);
    const ents = async (kind) =>
      (
        await this.p.db.all(
          'SELECT id, outlet_id, data FROM entities WHERE tenant_id = ? AND kind = ? AND deleted_at IS NULL ORDER BY id LIMIT 200',
          [tenantId, kind],
        )
      ).map((r) => ({ id: r.id, outletId: r.outlet_id, ...JSON.parse(r.data) }));
    await this.p.control.logForTenant(tenantId, session.actor, 'support.view', {});
    const since = toIso(this.p.now() - 14 * 86_400_000).slice(0, 10);
    const t = await this.p.tenants.require(tenantId);
    return {
      grant: { id: g.id, reason: g.reason, expiresAt: g.expires_at },
      tenant: { id: t.id, name: t.name, status: t.status, plan: t.plan },
      outlets: (await ents('outlet')).map((o) => ({ id: o.id, name: o.name, code: o.code, status: o.status })),
      staff: (await ents('staff')).map((x) => ({ name: x.name, role: x.role, status: x.status })),
      menu: (await ents('menu_item')).map((x) => ({ name: x.name, price: x.price, status: x.status })),
      recent: await this.p.db.all(
        'SELECT business_date AS d, SUM(orders) AS orders, SUM(net_sales) AS net FROM metrics_daily WHERE tenant_id = ? AND business_date >= ? GROUP BY business_date ORDER BY business_date',
        [tenantId, since],
      ),
      controls: (await this.p.control.view(tenantId)).effective,
    };
  }

  async tenantLog(tenantId) {
    return (
      await this.p.db.all(
        'SELECT ts, actor, action, detail FROM support_log WHERE tenant_id = ? ORDER BY seq DESC LIMIT 100',
        [tenantId],
      )
    ).map((r) => ({ ...r, detail: JSON.parse(r.detail) }));
  }
}
