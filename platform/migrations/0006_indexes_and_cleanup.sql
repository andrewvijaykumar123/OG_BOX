-- 0006_indexes_and_cleanup
-- Generated from src/migrations/index.js by scripts/export-migrations.js. Do not edit.

ALTER TABLE rate_limits ADD COLUMN expires_at INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS ix_entities_kind_tenant ON entities (kind, tenant_id);

CREATE INDEX IF NOT EXISTS ix_entities_bdate ON entities (tenant_id, kind, json_extract(data, '$.businessDate'));

CREATE INDEX IF NOT EXISTS ix_entities_order_id ON entities (tenant_id, kind, json_extract(data, '$.orderId'));

CREATE INDEX IF NOT EXISTS ix_entities_cust_id ON entities (tenant_id, kind, json_extract(data, '$.customerId'));

CREATE INDEX IF NOT EXISTS ix_entities_provider_ref ON entities (tenant_id, kind, json_extract(data, '$.providerRef'));

CREATE INDEX IF NOT EXISTS ix_entities_email ON entities (tenant_id, kind, json_extract(data, '$.email'));

CREATE INDEX IF NOT EXISTS ix_entities_phone_hash ON entities (tenant_id, kind, json_extract(data, '$.phoneHash'));

CREATE INDEX IF NOT EXISTS ix_entities_code ON entities (tenant_id, kind, json_extract(data, '$.code'));

CREATE INDEX IF NOT EXISTS ix_alerts_status_sev ON alerts (status, severity, day);

CREATE INDEX IF NOT EXISTS ix_console_sessions_user ON console_sessions (user_id, expires_at);

CREATE INDEX IF NOT EXISTS ix_console_approvals_status ON console_approvals (status, requested_at);

CREATE INDEX IF NOT EXISTS ix_support_grants_lookup ON support_grants (tenant_id, actor, revoked, expires_at);

DELETE FROM entities WHERE tenant_id IN (SELECT id FROM tenants WHERE demo = 1);

DELETE FROM unique_keys WHERE tenant_id IN (SELECT id FROM tenants WHERE demo = 1);

DELETE FROM metrics_daily WHERE tenant_id IN (SELECT id FROM tenants WHERE demo = 1);

DELETE FROM alerts WHERE tenant_id IN (SELECT id FROM tenants WHERE demo = 1);

DELETE FROM usage_daily WHERE tenant_id IN (SELECT id FROM tenants WHERE demo = 1);

DELETE FROM tenant_controls WHERE tenant_id IN (SELECT id FROM tenants WHERE demo = 1);

DELETE FROM control_history WHERE tenant_id IN (SELECT id FROM tenants WHERE demo = 1);

DELETE FROM policy_events WHERE tenant_id IN (SELECT id FROM tenants WHERE demo = 1);

DELETE FROM announcements WHERE tenant_id IN (SELECT id FROM tenants WHERE demo = 1);

DELETE FROM menu_publications WHERE tenant_id IN (SELECT id FROM tenants WHERE demo = 1);

DELETE FROM support_grants WHERE tenant_id IN (SELECT id FROM tenants WHERE demo = 1);

DELETE FROM invoices_platform WHERE tenant_id IN (SELECT id FROM tenants WHERE demo = 1);

DELETE FROM playbook_runs WHERE tenant_id IN (SELECT id FROM tenants WHERE demo = 1);

DELETE FROM tenants WHERE demo = 1;
