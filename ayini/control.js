import { api, auth, can } from './api.js';
import { views } from './views.js';
import { html, raw, mount, esc, $, $$, inr, inrFull, num, wireFx, toast, modal, confirmDialog, seg, save, CHANNEL, METHOD } from './ui.js';

const STATE_CHIP = { active: 'ok', trial: 'info', past_due: 'warn', restricted: 'warn', suspended: 'bad', archived: '', erased: 'bad' };
const STATE_LABEL = { active: 'Activate', trial: 'Trial', past_due: 'Mark past due', restricted: 'Make read-only', suspended: 'Suspend', archived: 'Archive' };
const FEATURE = { pos: 'POS and orders', kitchen: 'Kitchen display', reports: 'Sales reports', sync: 'Offline sync', exports: 'Accounting exports', delivery: 'Delivery', reservations: 'Reservations', loyalty: 'Loyalty', api: 'API keys', assistant: 'AI assistant' };
const ROLES = ['owner', 'manager', 'cashier', 'captain', 'kitchen', 'accountant', 'marketing'];
const date = (v) => (v ? new Date(v).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const when = (v) => (v ? new Date(v).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
const chip = (s) => `<span class="chip ${STATE_CHIP[s] ?? ''}"><span class="dot"></span>${esc(String(s).replace('_', ' '))}</span>`;
const checks = (name, options, picked, labelOf = (x) => x) =>
  `<div class="checks">${options.map((o) => `<label><input type="checkbox" data-${name}="${esc(o)}" ${picked.includes(o) ? 'checked' : ''}> ${esc(labelOf(o))}</label>`).join('')}</div>`;
const ticked = (root, name) => $$(`[data-${name}]`, root).filter((x) => x.checked).map((x) => x.dataset[name]);
const field = (label, input) => `<div class="field"><label>${esc(label)}</label>${input}</div>`;
const mode = (key, v) => `<select class="in" data-mode="${key}" aria-label="${key} mode">${[['off', 'Off'], ['observe', 'Observe only'], ['enforce', 'Enforce']].map(([m, l]) => `<option value="${m}" ${(v?.mode ?? 'off') === m ? 'selected' : ''}>${l}</option>`).join('')}</select>`;

/** Small modal form. Resolves with the entered values, or null when cancelled. */
function ask(title, intro, fields, action = 'Continue', validate) {
  return new Promise((resolve) => {
    const input = (f) =>
      f.type === 'textarea'
        ? `<textarea class="in" name="${f.name}" aria-label="${esc(f.label)}" ${f.required ? 'required' : ''} placeholder="${esc(f.placeholder ?? '')}">${esc(f.value ?? '')}</textarea>`
        : f.type === 'select'
          ? `<select class="in" name="${f.name}" aria-label="${esc(f.label)}">${f.options.map(([v, l]) => `<option value="${esc(v)}" ${v === f.value ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`
          : f.type === 'checkbox'
            ? `<label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="${f.name}" ${f.value ? 'checked' : ''}> ${esc(f.label)}</label>`
            : `<input class="in" name="${f.name}" type="${f.type ?? 'text'}" aria-label="${esc(f.label)}" ${f.required ? 'required' : ''} ${f.min !== undefined ? `min="${f.min}"` : ''} ${f.step !== undefined ? `step="${f.step}"` : ''} value="${esc(f.value ?? '')}" placeholder="${esc(f.placeholder ?? '')}" autocomplete="off">`;
    const m = modal(html`<h2>${title}</h2><p class="mute">${intro}</p><form style="margin-top:14px" autocomplete="off">${raw(fields.map((f) => (f.type === 'checkbox' ? `<div class="field">${input(f)}</div>` : field(f.label, input(f)))).join(''))}<p class="err" data-ask-err role="alert"></p><div class="acts"><button type="button" class="btn" data-x>Cancel</button><button class="btn pri">${action}</button></div></form>`);
    let done = false;
    const fin = (v) => { if (!done) { done = true; m.close(); resolve(v); } };
    $('[data-x]', m.el).onclick = () => fin(null);
    $('form', m.el).onsubmit = (e) => {
      e.preventDefault();
      const out = {};
      for (const f of fields) {
        const el = $(`[name="${f.name}"]`, m.el);
        out[f.name] = f.type === 'checkbox' ? el.checked : f.type === 'number' ? Number(el.value) : f.type === 'password' ? el.value : el.value.trim();
      }
      const err = validate?.(out);
      if (err) {
        $('[data-ask-err]', m.el).textContent = err;
        return;
      }
      fin(out);
    };
    new MutationObserver((_, o) => { if (!document.body.contains(m.el)) { o.disconnect(); fin(null); } }).observe(document.body, { childList: true });
  });
}

/** Password (and TOTP) confirmation, then the call. A maker-checker deployment answers with `pending`. */
async function secured(opts, call) {
  const c = await confirmDialog({ mfa: auth.mfa, ...opts });
  if (!c) return null;
  try {
    const r = await call(c);
    toast(r?.pending ? 'Sent for approval by a second owner' : 'Saved', r?.pending ? '' : 'ok');
    return r;
  } catch (e) {
    toast(e.message, 'bad');
    return null;
  }
}

/* ---------- brand control centre ---------- */
views.control = async ({ root, params, query, setTitle, rerender }) => {
  const [id] = params;
  setTitle('Control centre', '', [['Brands', '#/brands']]);
  mount(root, html`<div class="skel" style="height:420px"></div>`);
  const [list, c, me] = await Promise.all([api('/brands', { fresh: true }), api(`/brands/${encodeURIComponent(id)}/controls`, { fresh: true }), api('/me')]);
  const t = list.brands.find((b) => b.id === id);
  if (!t) throw new Error('Brand not found');
  setTitle(t.name, 'Lifecycle, limits, guardrails, configuration and support', [['Brands', '#/brands'], [t.name, `#/brands/${id}`]]);
  const u = c.effective.usage;
  const tabs = [['life', 'Lifecycle'], ['ent', 'Entitlements'], ['pol', 'Guardrails'], ['cfg', 'Remote config'], ['sec', 'Security'], ['br', 'Branches'], ['menu', 'Menu'], ['sup', 'Support']];
  let tab = tabs.some(([k]) => k === query.get('tab')) ? query.get('tab') : 'life';
  mount(root, html`<div class="view"><div class="card rise" style="display:flex;gap:16px;align-items:center;flex-wrap:wrap;margin-bottom:16px"><b style="font-size:18px">${t.name}</b>${raw(chip(t.status))}<span class="chip">${t.plan} plan</span><span class="chip info">policy v${c.doc.version}</span><span class="sp"></span>
    <a class="btn" href="#/brands/${esc(id)}">Performance →</a></div>
    <div class="grid g-kpi" style="margin-bottom:16px">${raw([['Orders this month', u.orders, c.effective.limits.ordersPerMonth], ['Branches', u.outlets, c.effective.limits.outlets], ['Staff', u.staff, c.effective.limits.staff], ['API calls today', u.api, c.effective.limits.apiPerDay]].map(([l, v, lim]) => `<div class="card"><span class="mute" style="font-size:12px">${l}</span><div class="num" style="font-size:24px;font-weight:600">${num(v)} <span class="mute" style="font-size:13px">/ ${num(lim)}</span></div><div class="bar"><i style="width:${Math.min(100, lim ? (v * 100) / lim : 0)}%;${lim && v > lim ? 'background:#fb7185' : ''}"></i></div></div>`).join(''))}</div>
    <div class="tabs" data-tabs style="margin-bottom:16px"></div><div data-body></div></div>`);
  const body = $('[data-body]', root);
  const patch = (section, value, label, reason) =>
    secured({ title: label, body: 'Applies to this brand within seconds and is recorded in the audit log and policy history.', action: 'Save' }, (confirm) =>
      api(`/brands/${encodeURIComponent(id)}/controls`, { method: 'POST', body: { patch: { [section]: value }, reason, confirm } })).then((r) => r && !r.pending && rerender());
  let tabSeq = 0;
  const paint = () => {
    const seq = ++tabSeq;
    body.innerHTML = '<div class="skel" style="height:220px"></div>';
    const tabFn = { life: lifecycle, ent: entitlements, pol: guardrails, cfg: config, sec: security, br: branches, menu, sup: supportTab }[tab];
    Promise.resolve(tabFn(body, { id, t, c, me, patch, rerender })).then(() => { if (seq === tabSeq) wireFx(body); }).catch((e) => { if (seq === tabSeq) toast(e.message, 'bad'); });
  };
  seg($('[data-tabs]', root), tabs, tab, (v) => { tab = v; history.replaceState(null, '', `#/brands/${id}/control?tab=${v}`); paint(); });
  paint();
};

function lifecycle(box, { id, t, c, me, rerender }) {
  const next = t.allowed.filter((s) => s !== 'erased');
  const write = can('lifecycle');
  mount(box, html`<div class="grid g-2"><div class="card rise"><h3>Lifecycle</h3><p>${raw(chip(t.status))} <span class="mute">since ${date(t.stateSince ?? t.createdAt)}${t.trialEndsAt ? ` · trial ends ${date(t.trialEndsAt)}` : ''}</span></p>${t.stateNote ? raw(`<p class="mute">Note: ${esc(t.stateNote)}</p>`) : ''}
      <p class="mute" style="margin:12px 0">Trial → active → past due → read-only → suspended → archived → erased. Read-only keeps the data and sign-in but blocks changes.</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap">${raw(write ? next.map((s) => `<button class="btn ${s === 'active' ? 'ok' : ['suspended', 'archived'].includes(s) ? 'bad' : ''}" data-state="${s}">${STATE_LABEL[s] ?? s}</button>`).join('') : '<span class="mute">Your role cannot change the lifecycle.</span>')}</div></div>
    <div class="card rise"><h3>Plan and data</h3><p class="mute">${esc(t.plan)} plan. Entitlements and limits follow the plan, with per-brand overrides.</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">${raw(`${can('plan') ? '<button class="btn" data-plan>Change plan</button>' : ''}${can('export') ? '<button class="btn" data-export>Export brand data (JSON)</button>' : ''}${write && t.status === 'archived' ? '<button class="btn bad" data-erase>Erase permanently…</button>' : ''}`)}</div>
      <p class="mute" style="font-size:12px;margin-top:12px">Exports contain configuration, structure, menu, staff roster, daily rollups and invoices. Erasure keeps the immutable audit and ledger records.</p></div></div>
    <div class="card rise" style="margin-top:16px"><h3>Policy history</h3>${raw(c.history.map((h, i) => `<div class="alert info"><span class="ic">v${h.version}</span><p>${esc(h.reason || 'Change')}<br><small>${esc(h.actor)} · ${when(h.ts)}</small></p>${i > 0 && can('control') ? `<button class="btn" data-rollback="${h.version}">Restore this version</button>` : ''}</div>`).join('') || '<p class="mute">No changes yet. Defaults come from the plan.</p>')}</div>`);
  $$('[data-state]', box).forEach((b) => (b.onclick = async () => {
    const s = b.dataset.state;
    const f = await ask(`${STATE_LABEL[s]}: ${t.name}`, s === 'suspended' ? 'Staff sessions and API keys are blocked within seconds.' : s === 'restricted' ? 'Staff can sign in and read, but cannot create or change anything.' : s === 'archived' ? 'Access is blocked. Data is kept for 30 days, then can be erased.' : 'The change applies within seconds.', [{ name: 'reason', label: 'Reason (kept in the audit log)', required: true }]);
    if (!f) return;
    const r = await secured({ title: `Confirm: ${STATE_LABEL[s]}`, body: t.name, danger: ['suspended', 'archived'].includes(s), action: STATE_LABEL[s] }, (confirm) => api(`/brands/${encodeURIComponent(id)}/state`, { method: 'POST', body: { state: s, reason: f.reason, confirm } }));
    if (r && !r.pending) rerender();
  }));
  $('[data-plan]', box)?.addEventListener('click', async () => {
    const m = modal(html`<h2>Change plan</h2><p class="mute">${t.name} is on ${t.plan}.</p><div class="grid" style="margin-top:14px">${raw(Object.entries(me.plans).map(([k, p]) => `<button class="btn ${k === t.plan ? 'pri' : ''}" data-p="${k}" style="justify-content:space-between"><b>${esc(p.name)}</b><span>${p.outlets} branches · ${num(p.ordersPerMonth)} orders/mo · ${inrFull(p.priceMinor)}</span></button>`).join(''))}</div>`);
    $$('[data-p]', m.el).forEach((btn) => (btn.onclick = async () => {
      m.close();
      const r = await secured({ title: 'Confirm plan change', body: `Switch ${t.name} to ${btn.dataset.p}.` }, (confirm) => api(`/brands/${encodeURIComponent(id)}/plan`, { method: 'POST', body: { plan: btn.dataset.p, confirm } }));
      if (r && !r.pending) rerender();
    }));
  });
  $('[data-export]', box)?.addEventListener('click', async () => {
    try { save(new Blob([JSON.stringify(await api(`/brands/${encodeURIComponent(id)}/export.json`, { fresh: true }), null, 2)], { type: 'application/json' }), `${id}-export.json`); toast('Export downloaded', 'ok'); } catch (e) { toast(e.message, 'bad'); }
  });
  $('[data-erase]', box)?.addEventListener('click', async () => {
    const f = await ask('Erase permanently', `This deletes ${t.name}'s operational data and analytics. It cannot be undone. Type the brand slug (${t.slug}) to continue.`, [{ name: 'slug', label: 'Brand slug', required: true }]);
    if (!f) return;
    const r = await secured({ title: 'Confirm erasure', body: t.name, danger: true, action: 'Erase' }, (confirm) => api(`/brands/${encodeURIComponent(id)}/erase`, { method: 'POST', body: { slug: f.slug, confirm } }));
    if (r && !r.pending) rerender();
  });
  $$('[data-rollback]', box).forEach((b) => (b.onclick = async () => {
    const r = await secured({ title: `Restore policy version ${b.dataset.rollback}?`, body: 'Creates a new version with the old settings.' }, (confirm) => api(`/brands/${encodeURIComponent(id)}/controls/rollback`, { method: 'POST', body: { version: Number(b.dataset.rollback), confirm } }));
    if (r && !r.pending) rerender();
  }));
}

function entitlements(box, { t, c, me, patch }) {
  const plan = me.plans[t.plan];
  const ov = c.doc.overrides;
  const feats = c.effective.features;
  const L = [['outlets', 'Branches'], ['staff', 'Staff accounts'], ['ordersPerMonth', 'Orders per month'], ['apiPerDay', 'API calls per day']];
  mount(box, html`<div class="grid g-2"><div class="card rise"><h3>Features</h3><p class="mute" style="margin-bottom:10px">Unticked features are blocked for this brand. The ${esc(plan.name)} plan includes the ticked-by-default set.</p>${raw(checks('feat', c.catalog.features, feats, (f) => `${FEATURE[f] ?? f}${plan.features.includes(f) ? '' : ' (add-on)'}`))}</div>
    <div class="card rise"><h3>Limits</h3><p class="mute" style="margin-bottom:10px">Leave blank to use the plan limit. Orders and API calls warn at the limit, then stop after the grace allowance.</p>${raw(L.map(([k, l]) => field(l, `<input class="in num" type="number" min="0" data-lim="${k}" aria-label="${l}" placeholder="${num(plan[k])} (plan)" value="${ov.limits?.[k] ?? ''}">`)).join(''))}${raw(field('Grace allowance (%)', `<input class="in num" type="number" min="0" max="100" data-grace aria-label="Grace allowance" value="${(c.effective.graceBps ?? 2000) / 100}">`))}</div></div>
    <div style="margin-top:16px"><button class="btn pri" data-save ${can('control') ? '' : 'disabled'}>Save entitlements</button></div>`);
  $('[data-save]', box).onclick = () => {
    const on = ticked(box, 'feat');
    const limits = {};
    for (const [k] of L) { const v = $(`[data-lim="${k}"]`, box).value; if (v !== '') limits[k] = Number(v); }
    patch('overrides', { features: { add: on.filter((f) => !plan.features.includes(f)), remove: plan.features.filter((f) => !on.includes(f)) }, limits, graceBps: Math.round(Number($('[data-grace]', box).value || 20) * 100) }, 'Save entitlements and limits');
  };
}

function guardrails(box, { c, patch }) {
  const p = c.doc.policies;
  const row = (key, label, hint, inputs) => `<div class="rowf"><div><b>${label}</b><div class="mute" style="font-size:12px">${hint}</div></div>${mode(key, p[key])}<div>${inputs}</div></div>`;
  mount(box, html`<div class="card rise"><h3>Brand guardrails</h3><p class="mute">Start in <b>Observe only</b>: breaches are logged and raise an alert but nothing is blocked. Switch to <b>Enforce</b> once the numbers look right.</p>
    ${raw(row('maxDiscountBps', 'Maximum discount', 'Percent of the order value', `<input class="in num" type="number" min="0" max="100" step="0.5" data-v="maxDiscountBps" aria-label="Maximum discount percent" value="${p.maxDiscountBps ? p.maxDiscountBps.value / 100 : 10}">`) +
      row('maxRefundMinor', 'Largest single refund', 'In rupees', `<input class="in num" type="number" min="0" data-v="maxRefundMinor" aria-label="Largest refund in rupees" value="${p.maxRefundMinor ? p.maxRefundMinor.value / 100 : 2000}">`) +
      row('priceBandBps', 'Price change band', 'Largest allowed change, percent', `<input class="in num" type="number" min="0" step="0.5" data-v="priceBandBps" aria-label="Price band percent" value="${p.priceBandBps ? p.priceBandBps.value / 100 : 20}">`) +
      row('channels', 'Allowed order channels', 'Others are refused', checks('chan', c.catalog.channels, p.channels?.value ?? c.catalog.channels, (x) => CHANNEL[x] ?? x)) +
      row('paymentModes', 'Allowed payment modes', 'Others are refused', checks('pay', c.catalog.payModes, p.paymentModes?.value ?? c.catalog.payModes, (x) => METHOD[x] ?? x)) +
      row('hours', 'Operating hours', 'Orders outside are refused (branch local time)', `<div style="display:flex;gap:8px"><input class="in" type="time" data-h="from" aria-label="Opens" value="${p.hours?.from ?? '08:00'}"><input class="in" type="time" data-h="to" aria-label="Closes" value="${p.hours?.to ?? '23:00'}"></div>`))}
    <div style="margin-top:16px"><button class="btn pri" data-save ${can('control') ? '' : 'disabled'}>Save guardrails</button></div></div>
    <div class="card rise" style="margin-top:16px"><h3>Recent breaches</h3>${raw(c.events.length ? `<div class="scroll" tabindex="0" role="region" aria-label="Breaches"><table class="tbl"><thead><tr><th class="l">Rule</th><th>Mode</th><th>Count</th><th>Last</th></tr></thead><tbody>${c.events.map((e) => `<tr><td>${esc(e.rule)}</td><td class="num">${esc(e.mode)}</td><td class="num">${e.n}</td><td class="num">${when(e.last)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="mute">No breaches recorded.</p>')}</div>`);
  $('[data-save]', box).onclick = () => {
    const m = (k) => $(`[data-mode="${k}"]`, box).value;
    const v = (k) => Number($(`[data-v="${k}"]`, box).value || 0);
    const out = {};
    if (m('maxDiscountBps') !== 'off') out.maxDiscountBps = { mode: m('maxDiscountBps'), value: Math.round(v('maxDiscountBps') * 100) };
    if (m('maxRefundMinor') !== 'off') out.maxRefundMinor = { mode: m('maxRefundMinor'), value: Math.round(v('maxRefundMinor') * 100) };
    if (m('priceBandBps') !== 'off') out.priceBandBps = { mode: m('priceBandBps'), value: Math.round(v('priceBandBps') * 100) };
    if (m('channels') !== 'off') out.channels = { mode: m('channels'), value: ticked(box, 'chan') };
    if (m('paymentModes') !== 'off') out.paymentModes = { mode: m('paymentModes'), value: ticked(box, 'pay') };
    if (m('hours') !== 'off') out.hours = { mode: m('hours'), from: $('[data-h="from"]', box).value, to: $('[data-h="to"]', box).value };
    patch('policies', out, 'Save guardrails');
  };
}

const kv = (o) => Object.entries(o ?? {}).map(([k, v]) => `${k} = ${typeof v === 'boolean' ? (v ? 'on' : 'off') : v}`).join('\n');

async function config(box, { id, c, patch }) {
  const cf = c.doc.config;
  const m = await api(`/brands/${encodeURIComponent(id)}/menu`);
  mount(box, html`<div class="grid g-2"><div class="card rise"><h3>Feature flags</h3><p class="mute">One per line, like <code>new_menu = on</code>. Tenant apps read these from <code>/v1/config</code>.</p><textarea class="in" data-flags aria-label="Feature flags" spellcheck="false">${kv(cf.flags)}</textarea>
      <h3 style="margin-top:18px">Values</h3><textarea class="in" data-vals aria-label="Config values" spellcheck="false">${kv(cf.values)}</textarea></div>
    <div class="card rise"><h3>Kill switches</h3><p class="mute" style="margin-bottom:10px">Instantly disable a feature or an order channel for the whole brand.</p><b style="font-size:12px">Features</b>${raw(checks('kf', c.catalog.features, cf.kill?.features ?? [], (f) => FEATURE[f] ?? f))}<b style="font-size:12px;display:block;margin-top:12px">Order channels</b>${raw(checks('kc', c.catalog.channels, cf.kill?.channels ?? [], (x) => CHANNEL[x] ?? x))}</div></div>
    <div class="card rise" style="margin-top:16px"><h3>Branch overrides</h3>${raw(m.outlets.map((o) => `<div class="rowf"><b>${esc(o.name)}</b><div>${checks(`bc-${o.id}`, c.catalog.channels, cf.branches?.[o.id]?.kill?.channels ?? [], (x) => `no ${CHANNEL[x] ?? x}`)}</div><input class="in" data-bf="${esc(o.id)}" aria-label="Flags for ${esc(o.name)}" placeholder="flag=on, flag2=off" value="${esc(Object.entries(cf.branches?.[o.id]?.flags ?? {}).map(([k, v]) => `${k}=${v ? 'on' : 'off'}`).join(', '))}"></div>`).join(''))}</div>
    <div style="margin-top:16px"><button class="btn pri" data-save ${can('control') ? '' : 'disabled'}>Save configuration</button></div>`);
  const parse = (text, bool) => {
    const out = {};
    for (const line of text.split('\n').map((l) => l.trim()).filter(Boolean)) {
      const r = /^([a-z][a-z0-9_.-]{0,40})\s*=\s*(.+)$/.exec(line);
      if (!r) throw new Error(`Cannot read “${line}”. Use name = value.`);
      out[r[1]] = bool ? /^(on|true)$/i.test(r[2].trim()) : /^-?\d+(\.\d+)?$/.test(r[2].trim()) ? Number(r[2]) : r[2].trim();
    }
    return out;
  };
  $('[data-save]', box).onclick = () => {
    try {
      const branches = {};
      for (const o of m.outlets) {
        const channels = ticked(box, `bc-${o.id}`);
        const flags = Object.fromEntries(
          $(`[data-bf="${CSS.escape(o.id)}"]`, box).value
            .split(',')
            .map((x) => x.trim())
            .filter(Boolean)
            .map((entry) => {
              const [k, rawV] = entry.split('=').map((s) => s.trim());
              return [k, rawV === undefined ? true : !/^(off|false|0)$/i.test(rawV)];
            })
            .filter(([k]) => k),
        );
        if (channels.length || Object.keys(flags).length) branches[o.id] = { flags, kill: { channels } };
      }
      patch('config', { flags: parse($('[data-flags]', box).value, true), values: parse($('[data-vals]', box).value, false), kill: { features: ticked(box, 'kf'), channels: ticked(box, 'kc') }, branches }, 'Save configuration');
    } catch (e) { toast(e.message, 'bad'); }
  };
}

function security(box, { c, patch }) {
  const s = c.doc.security;
  mount(box, html`<div class="grid g-2"><div class="card rise"><h3>Network</h3>${raw(field('Allowed IP addresses (one per line, IPv4 ranges like 203.0.113.0/24 are fine)', `<textarea class="in" data-ip aria-label="Allowed IP addresses" spellcheck="false" placeholder="Empty means any network">${esc((s.ipAllow ?? []).join('\n'))}</textarea>`))}<p class="mute" style="font-size:12px">Requests from other networks are refused. Check the current address before enabling.</p></div>
    <div class="card rise"><h3>Accounts and keys</h3>${raw(field('Session length (hours, 1-72)', `<input class="in num" type="number" min="1" max="72" data-sh aria-label="Session length in hours" placeholder="12 (default)" value="${s.sessionHours ?? ''}">`) + field('API key maximum age (days, 0 = no limit)', `<input class="in num" type="number" min="0" max="730" data-age aria-label="API key age in days" value="${s.apiKeyMaxAgeDays ?? 0}">`) + field('Roles that must use two-step verification', checks('mfa', ROLES, s.mfaRoles ?? ['owner', 'manager', 'accountant'])))}</div></div>
    <div style="margin-top:16px"><button class="btn pri" data-save ${can('control') ? '' : 'disabled'}>Save security policy</button></div>`);
  $('[data-save]', box).onclick = () => {
    const out = { ipAllow: $('[data-ip]', box).value.split('\n').map((x) => x.trim()).filter(Boolean), apiKeyMaxAgeDays: Number($('[data-age]', box).value || 0), mfaRoles: ticked(box, 'mfa') };
    if ($('[data-sh]', box).value) out.sessionHours = Number($('[data-sh]', box).value);
    patch('security', out, 'Save security policy');
  };
}

async function branches(box, { id, c, patch }) {
  const m = await api(`/brands/${encodeURIComponent(id)}/menu`);
  const off = c.doc.disabledOutlets;
  mount(box, html`<div class="card rise"><h3>Branch controls</h3><p class="mute" style="margin-bottom:10px">Suspend a single branch without affecting the rest of the brand. A suspended branch cannot take orders or changes; it can still be viewed.</p>${raw(m.outlets.map((o) => `<div class="rowf"><b>${esc(o.name)}</b><span class="mute">${esc(o.code)}</span><label style="display:flex;gap:8px;align-items:center"><input type="checkbox" data-off="${esc(o.id)}" ${off.includes(o.id) ? 'checked' : ''}> Suspended</label></div>`).join('') || '<p class="mute">No branches.</p>')}<div style="margin-top:16px"><button class="btn pri" data-save ${can('control') ? '' : 'disabled'}>Save branch controls</button></div></div>`);
  $('[data-save]', box).onclick = () => patch('disabledOutlets', ticked(box, 'off'), 'Save branch controls');
}

async function menu(box, { id, rerender }) {
  const m = await api(`/brands/${encodeURIComponent(id)}/menu`, { fresh: true });
  const write = can('menu');
  mount(box, html`<div class="card rise"><h3>Publish prices</h3><p class="mute" style="margin-bottom:10px">Enter a new price (₹) for any item. Publish to every branch, or tick canary branches first and promote when happy. Everything can be rolled back.</p>
    <div class="scroll" tabindex="0" role="region" aria-label="Menu items"><table class="tbl"><thead><tr><th class="l">Item</th><th>Current</th><th>New price (₹)</th></tr></thead><tbody>${raw(m.items.map((i) => `<tr><td>${esc(i.name)}</td><td class="num">${inr(i.price)}</td><td><input class="in num" type="number" min="0" step="0.5" style="max-width:120px;padding:6px 10px" data-np="${esc(i.id)}" aria-label="New price for ${esc(i.name)}"></td></tr>`).join(''))}</tbody></table></div>
    <h3 style="margin-top:16px">Canary branches <span class="mute" style="text-transform:none;letter-spacing:0">(none = all branches)</span></h3>${raw(checks('can', m.outlets.map((o) => o.id), [], (oid) => m.outlets.find((o) => o.id === oid)?.name ?? oid))}
    <div class="field" style="margin-top:14px"><label>Note</label><input class="in" data-note aria-label="Publication note" maxlength="200" placeholder="Why this change"></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn pri" data-pub ${write ? '' : 'disabled'}>Publish</button><button class="btn" data-new ${write ? '' : 'disabled'}>＋ New item…</button></div></div>
    <div class="card rise" style="margin-top:16px"><h3>Publications</h3>${raw(m.publications.length ? `<div class="scroll" tabindex="0" role="region" aria-label="Publications"><table class="tbl"><thead><tr><th class="l">When</th><th>Status</th><th>Items</th><th>Canary</th><th>By</th><th></th></tr></thead><tbody>${m.publications.map((p) => `<tr><td class="num">${when(p.createdAt)}<div class="mute" style="font-size:11px">${esc(p.note ?? '')}</div></td><td><span class="chip ${p.status === 'published' ? 'ok' : p.status === 'canary' ? 'warn' : ''}">${esc(p.status.replace('_', ' '))}</span></td><td class="num">${p.changes}</td><td class="num">${p.canary.length || 'all'}</td><td>${esc(p.createdBy)}</td><td>${write && p.status === 'canary' ? `<button class="btn" data-op="promote" data-pid="${esc(p.id)}">Promote</button> ` : ''}${write && ['canary', 'published'].includes(p.status) ? `<button class="btn bad" data-op="rollback" data-pid="${esc(p.id)}">Roll back</button>` : ''}</td></tr>`).join('')}</tbody></table></div>` : '<p class="mute">Nothing published yet.</p>')}</div>`);
  const publish = async (changes) => {
    if (!changes.length) return toast('Enter at least one new price', 'bad');
    const r = await secured({ title: 'Publish menu changes?', body: `${changes.length} item${changes.length === 1 ? '' : 's'}, ${ticked(box, 'can').length ? `${ticked(box, 'can').length} canary branch(es)` : 'all branches'}.`, action: 'Publish' }, (confirm) =>
      api(`/brands/${encodeURIComponent(id)}/menu/publish`, { method: 'POST', body: { publication: { changes, canary: ticked(box, 'can'), note: $('[data-note]', box).value }, confirm } }));
    if (r) rerender();
  };
  $('[data-pub]', box).onclick = () => {
    const els = $$('[data-np]', box).filter((x) => x.value !== '');
    for (const x of els) {
      const n = Number(x.value);
      if (!Number.isFinite(n) || n < 0) return toast('Prices must be 0 or greater', 'bad');
    }
    publish(els.map((x) => ({ itemId: x.dataset.np, price: Math.round(Number(x.value) * 100) })));
  };
  $('[data-new]', box).onclick = async () => {
    const f = await ask('New menu item', 'Added at the price below. In a canary, other branches get it after promotion.', [{ name: 'name', label: 'Name', required: true }, { name: 'price', label: 'Price (₹)', type: 'number', min: 0, step: 'any', required: true }, { name: 'station', label: 'Kitchen station', value: 'kitchen', required: true }, { name: 'rateBps', label: 'GST slab', type: 'select', value: '500', options: [['0', '0% (Exempt)'], ['500', '5% GST'], ['1200', '12% GST'], ['1800', '18% GST']] }], 'Save', (out) => (!Number.isFinite(out.price) || out.price < 0 ? 'Enter a valid non-negative price' : null));
    if (f) publish([{ price: Math.round(f.price * 100), item: { name: f.name, station: f.station, rateBps: Number(f.rateBps ?? 500), hsn: '996331' } }]);
  };
  $$('[data-op]', box).forEach((b) => (b.onclick = async () => {
    const r = await secured({ title: `${b.dataset.op === 'promote' ? 'Promote' : 'Roll back'} publication?`, body: b.dataset.op === 'promote' ? 'The new prices go live at every remaining branch.' : 'Prices return to what they were before this publication.', danger: b.dataset.op === 'rollback', action: b.dataset.op === 'promote' ? 'Promote' : 'Roll back' }, (confirm) =>
      api(`/brands/${encodeURIComponent(id)}/menu/${encodeURIComponent(b.dataset.pid)}/${encodeURIComponent(b.dataset.op)}`, { method: 'POST', body: { confirm } }));
    if (r) rerender();
  }));
}

async function supportTab(box, { id, rerender }) {
  const enc = encodeURIComponent(id);
  const log = (await api(`/brands/${enc}/support/log`, { fresh: true })).items;
  let v = null;
  try { v = await api(`/brands/${enc}/support/view`, { fresh: true }); if (v.active === false) v = null; } catch (e) { if (e.status !== 403 && e.status !== 404) throw e; }
  const logCard = `<div class="card rise" style="margin-top:16px"><h3>Visible to the brand</h3><p class="mute" style="margin-bottom:8px">The brand's owners can see every access below.</p>${log.length ? log.slice(0, 12).map((l) => `<div class="alert info"><span class="ic">•</span><p><b>${esc(l.action)}</b><br><small>${esc(l.actor)} · ${when(l.ts)}${l.detail?.reason ? ` · ${esc(l.detail.reason)}` : ''}</small></p></div>`).join('') : '<p class="mute">No support access so far.</p>'}</div>`;
  if (!v) {
    mount(box, html`<div class="card rise"><h3>Support access</h3><p class="mute">View how this brand is set up, read-only, for 5 to 30 minutes. A reason is required and the brand can see it.</p><form data-f style="margin-top:12px">${raw(field('Reason', '<input class="in" name="reason" required minlength="10" maxlength="200" aria-label="Reason" placeholder="e.g. Investigating missing menu item">') + field('Minutes', '<input class="in num" name="minutes" type="number" min="5" max="30" value="15" aria-label="Minutes">'))}<button class="btn pri" ${can('support') ? '' : 'disabled'}>Start support access</button></form></div>${raw(logCard)}`);
    $('[data-f]', box).onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target;
      const r = await secured({ title: 'Start support access?', body: 'Read-only, time-boxed and visible to the brand.', action: 'Start' }, (confirm) => api(`/brands/${enc}/support`, { method: 'POST', body: { reason: f.reason.value, minutes: Number(f.minutes.value), confirm } }));
      if (r) rerender();
    };
    return;
  }
  const tbl = (cols, rows) => `<div class="scroll" tabindex="0" role="region" aria-label="Support data"><table class="tbl"><thead><tr>${cols.map((c, i) => `<th class="${i ? '' : 'l'}">${c}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((x, i) => `<td class="${i ? 'num' : ''}">${esc(x)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  mount(box, html`<div class="card rise" style="display:flex;gap:12px;align-items:center;flex-wrap:wrap"><span class="chip ok"><span class="dot"></span>Support access on</span><span class="mute">${v.grant.reason} · until ${when(v.grant.expiresAt)}</span><span class="sp"></span><button class="btn bad" data-end>End access</button></div>
    <div class="grid g-2" style="margin-top:16px"><div class="card rise"><h3>Branches (${v.outlets.length})</h3>${raw(tbl(['Name', 'Code', 'Status'], v.outlets.map((o) => [o.name, o.code, o.status])))}</div><div class="card rise"><h3>Staff roster (${v.staff.length})</h3>${raw(tbl(['Name', 'Role', 'Status'], v.staff.map((x) => [x.name, x.role, x.status])))}</div></div>
    <div class="grid g-2" style="margin-top:16px"><div class="card rise"><h3>Menu (${v.menu.length})</h3>${raw(tbl(['Item', 'Price', 'Status'], v.menu.map((x) => [x.name, inr(x.price), x.status])))}</div><div class="card rise"><h3>Last 14 days</h3>${raw(tbl(['Day', 'Orders', 'Net sales'], v.recent.map((r) => [r.d, num(r.orders), inr(r.net)])))}</div></div>${raw(logCard)}`);
  $('[data-end]', box).onclick = async () => { await api(`/brands/${enc}/support/end`, { method: 'POST', body: {} }); rerender(); };
}

/* ---------- billing ---------- */
views.billing = async ({ root, setTitle, rerender }) => {
  setTitle('Billing', 'Invoices, receivables and dunning');
  const d = await api('/invoices', { fresh: true });
  const r = d.receivables;
  const st = { issued: 'info', overdue: 'bad', paid: 'ok', void: '' };
  const prev = new Date(Date.now() - 20 * 86_400_000).toISOString().slice(0, 7);
  mount(root, html`<div class="view"><div class="grid g-3">${raw([['Open', r.open], ['Overdue', r.overdue], ['Collected', r.paid]].map(([l, v], i) => `<div class="card rise" style="--i:${i}"><span class="mute" style="font-size:12px">${l}</span><div class="num ${l === 'Overdue' && v ? 'down' : ''}" style="font-size:28px;font-weight:600">${inrFull(v)}</div></div>`).join(''))}</div>
    <div class="card rise" style="margin-top:16px"><h3>Invoices <span class="sp"></span><button class="btn" data-gen>Generate month…</button></h3><p class="mute" style="margin-bottom:8px">Issued monthly on the 1st from the plan fee and per-order overage. Unpaid invoices make a brand past due, then read-only after two more weeks; recording payment restores access.</p>
    ${raw(d.invoices.length ? `<div class="scroll" tabindex="0" role="region" aria-label="Invoices"><table class="tbl"><thead><tr><th class="l">Invoice</th><th class="l">Brand</th><th>Period</th><th>Total</th><th>Due</th><th>Status</th><th></th></tr></thead><tbody>${d.invoices.map((i) => `<tr><td class="num">${esc(i.id)}</td><td>${esc(i.brand ?? i.tenantId)}</td><td class="num">${esc(i.period)}</td><td class="num">${inrFull(i.total)}</td><td class="num">${date(i.dueAt)}</td><td><span class="chip ${st[i.status] ?? ''}">${i.status}</span></td><td style="white-space:nowrap"><button class="btn" data-inv="${esc(i.id)}">View</button> ${['issued', 'overdue'].includes(i.status) ? `<button class="btn ok" data-pay="${esc(i.id)}">Mark paid</button> <button class="btn bad" data-void="${esc(i.id)}">Void</button>` : ''}</td></tr>`).join('')}</tbody></table></div>` : '<p class="mute">No invoices yet.</p>')}</div></div>`);
  const by = (id) => d.invoices.find((i) => i.id === id);
  $('[data-gen]', root).onclick = async () => {
    const f = await ask('Generate invoices', 'Creates one invoice per active brand for the month. Brands already invoiced are skipped.', [{ name: 'period', label: 'Month (YYYY-MM)', value: prev, required: true }]);
    if (!f) return;
    const res = await secured({ title: 'Generate invoices?', body: f.period }, (confirm) => api('/invoices/generate', { method: 'POST', body: { period: f.period, confirm } }));
    if (res) { toast(`${res.created} invoice${res.created === 1 ? '' : 's'} created`, 'ok'); rerender(); }
  };
  root.addEventListener('click', async (e) => {
    const v = e.target.closest('[data-inv]');
    const pay = e.target.closest('[data-pay]');
    const vd = e.target.closest('[data-void]');
    if (v) return invoiceModal(by(v.dataset.inv));
    if (pay) {
      const f = await ask('Record payment', 'Add the bank reference (UTR) for your records.', [{ name: 'reference', label: 'Payment reference', required: true }]);
      if (f && (await secured({ title: 'Mark as paid?', body: by(pay.dataset.pay).id }, (confirm) => api(`/invoices/${pay.dataset.pay}/pay`, { method: 'POST', body: { reference: f.reference, confirm } })))) rerender();
    }
    if (vd && (await secured({ title: 'Void this invoice?', body: by(vd.dataset.void).id, danger: true, action: 'Void' }, (confirm) => api(`/invoices/${vd.dataset.void}/void`, { method: 'POST', body: { confirm } })))) rerender();
  });
};

function invoiceModal(i) {
  const m = modal(html`<div class="inv"><h2>Tax invoice ${i.id}</h2><p class="mute">Cornerstone Tech · Ayini platform subscription<br>Billed to <b>${i.brand ?? i.tenantId}</b> · period ${i.period} · due ${date(i.dueAt)}</p>
    <div class="scroll" tabindex="0" role="region" aria-label="Invoice lines"><table class="tbl" style="margin:14px 0"><thead><tr><th class="l">Description</th><th>Qty</th><th>Rate</th><th>Amount</th></tr></thead><tbody>${raw(i.lines.map((l) => `<tr><td>${esc(l.desc)}</td><td class="num">${num(l.qty)}</td><td class="num">${inrFull(l.unit)}</td><td class="num">${inrFull(l.amount)}</td></tr>`).join(''))}
    <tr><td colspan="3" class="num">Subtotal</td><td class="num">${inrFull(i.subtotal)}</td></tr><tr><td colspan="3" class="num">GST 18%</td><td class="num">${inrFull(i.tax)}</td></tr><tr><td colspan="3" class="num"><b>Total</b></td><td class="num"><b>${inrFull(i.total)}</b></td></tr></tbody></table></div>
    <p class="mute">Status: ${i.status}${i.paidAt ? ` · paid ${date(i.paidAt)}${i.reference ? ` (${i.reference})` : ''}` : ''}</p></div><div class="acts"><button class="btn" data-x>Close</button><button class="btn pri" data-print>Print / save as PDF</button></div>`, { wide: true });
  $('[data-x]', m.el).onclick = m.close;
  $('[data-print]', m.el).onclick = () => print();
}

/* ---------- communications and playbooks ---------- */
views.comms = async ({ root, setTitle, rerender }) => {
  setTitle('Communications', 'Announcements, maintenance windows and playbooks');
  const [a, pb, b] = await Promise.all([api('/announcements', { fresh: true }), can('playbooks') ? api('/playbooks', { fresh: true }) : { items: [], runs: [] }, api('/brands')]);
  const brandName = (tid) => (tid === '*' ? 'All brands' : b.brands.find((x) => x.id === tid)?.name ?? tid);
  const sev = { info: 'info', warning: 'warn', critical: 'bad' };
  const trig = (x) => ({ alert: `Alert ${x.kind ? `“${x.kind}”` : ''}${x.severity ? ` (${x.severity})` : ''}`, health_below: `Health below ${x.score}`, invoice_overdue: `Invoice overdue ${x.days ?? 0}+ days`, quota: `Orders at ${x.pct}% of limit` })[x.type];
  mount(root, html`<div class="view"><div class="card rise"><h3>Announcements <span class="sp"></span><button class="btn pri" data-ann>＋ New</button></h3>${raw(a.items.length ? a.items.map((x) => `<div class="alert ${x.severity}"><span class="ic">${x.kind === 'maintenance' ? '🛠' : '📣'}</span><p><b>${esc(x.title)}</b> <span class="chip ${x.live ? 'ok' : ''}">${x.cancelled ? 'cancelled' : x.live ? 'live' : 'scheduled/ended'}</span> ${x.blocksWrites ? '<span class="chip warn">pauses writes</span>' : ''}<br><small>${esc(brandName(x.tenantId))} · ${when(x.startsAt)} → ${when(x.endsAt)}</small></p>${!x.cancelled && Date.parse(x.endsAt) > Date.now() ? `<button class="btn" data-cancel="${esc(x.id)}">Cancel</button>` : ''}</div>`).join('') : '<p class="mute">No announcements.</p>')}</div>
    ${raw(can('playbooks') ? `<div class="card rise" style="margin-top:16px"><h3>Playbooks <span class="sp"></span><button class="btn pri" data-pb>＋ New</button></h3><p class="mute" style="margin-bottom:8px">A trigger plus an action, checked hourly, at most once per brand per day. New playbooks start as a <b>dry run</b>: they record what they would do and change nothing.</p>${pb.items.length ? pb.items.map((p) => `<div class="alert info"><span class="ic">⚙</span><p><b>${esc(p.name)}</b> <span class="chip ${p.dryRun ? 'warn' : 'ok'}">${p.dryRun ? 'dry run' : 'live'}</span> ${p.enabled ? '' : '<span class="chip">off</span>'}<br><small>${esc(brandName(p.tenantId))} · when ${esc(trig(p.trigger))} → ${esc(p.action.type)}</small></p><span style="display:flex;gap:6px;flex-wrap:wrap"><button class="btn" data-pbop="dry" data-id="${esc(p.id)}" data-v="${p.dryRun ? 0 : 1}">${p.dryRun ? 'Go live' : 'Back to dry run'}</button><button class="btn" data-pbop="on" data-id="${esc(p.id)}" data-v="${p.enabled ? 0 : 1}">${p.enabled ? 'Turn off' : 'Turn on'}</button><button class="btn bad" data-pbop="del" data-id="${esc(p.id)}">Delete</button></span></div>`).join('') : '<p class="mute">No playbooks yet.</p>'}</div>
    <div class="card rise" style="margin-top:16px"><h3>Recent runs</h3>${pb.runs.length ? pb.runs.slice(0, 15).map((r) => `<div class="alert info"><span class="ic">•</span><p>${esc(r.result)}<br><small>${esc(r.playbook ?? '')} · ${esc(r.brand)} · ${when(r.ts)}${r.dryRun ? ' · dry run' : ''}</small></p></div>`).join('') : '<p class="mute">Nothing has fired yet.</p>'}</div>` : '')}</div>`);
  const brandOptions = [['*', 'All brands'], ...b.brands.map((x) => [x.id, x.name])];
  $('[data-ann]', root).onclick = async () => {
    const f = await ask('New announcement', 'Shown to the brand’s staff apps. A maintenance window can pause changes while it runs.', [
      { name: 'tenantId', label: 'Audience', type: 'select', options: brandOptions, value: '*' }, { name: 'kind', label: 'Type', type: 'select', options: [['banner', 'Banner'], ['maintenance', 'Maintenance window']], value: 'banner' },
      { name: 'severity', label: 'Severity', type: 'select', options: [['info', 'Info'], ['warning', 'Warning'], ['critical', 'Critical']], value: 'info' }, { name: 'title', label: 'Title', required: true }, { name: 'body', label: 'Message' },
      { name: 'hours', label: 'Runs for (hours, from now)', type: 'number', min: 1, value: 24, required: true }, { name: 'blocksWrites', label: 'Pause changes during a maintenance window', type: 'checkbox' }], 'Publish');
    if (!f) return;
    try { await api('/announcements', { method: 'POST', body: { announcement: { tenantId: f.tenantId, kind: f.kind, severity: f.severity, title: f.title, body: f.body, endsAt: new Date(Date.now() + f.hours * 3_600_000).toISOString(), blocksWrites: f.kind === 'maintenance' && f.blocksWrites } } }); toast('Published', 'ok'); rerender(); } catch (e) { toast(e.message, 'bad'); }
  };
  $('[data-pb]', root)?.addEventListener('click', async () => {
    const f = await ask('New playbook', 'Starts as a dry run.', [
      { name: 'name', label: 'Name', required: true }, { name: 'tenantId', label: 'Applies to', type: 'select', options: brandOptions, value: '*' },
      { name: 'type', label: 'Trigger', type: 'select', value: 'alert', options: [['alert', 'An open alert'], ['health_below', 'Health score below'], ['invoice_overdue', 'Invoice overdue'], ['quota', 'Order quota reached']] },
      { name: 'param', label: 'Trigger value (alert: critical/warning/info · score 1-100 · days · percent)', value: 'critical' },
      { name: 'action', label: 'Action', type: 'select', value: 'announce', options: [['announce', 'Show a banner to the brand'], ['restrict', 'Make the brand read-only'], ['note', 'Only record it']] }, { name: 'title', label: 'Banner title (for banners)', value: 'Please review your account' }], 'Save', (out) => {
        if (out.type === 'alert') return null;
        const rawP = out.param === 'critical' ? '60' : out.param;
        const n = Number(rawP);
        if (!Number.isFinite(n) || n < 0) return 'Enter a valid numeric trigger value';
        return null;
      });
    if (!f) return;
    const defParam = f.type === 'alert' ? 'critical' : f.type === 'health_below' ? '60' : f.type === 'invoice_overdue' ? '7' : '90';
    const rawParam = f.type !== 'alert' && f.param === 'critical' ? defParam : f.param;
    const n = Number(rawParam);
    const trigger = f.type === 'alert' ? { type: 'alert', severity: rawParam } : f.type === 'health_below' ? { type: 'health_below', score: n } : f.type === 'invoice_overdue' ? { type: 'invoice_overdue', days: n } : { type: 'quota', pct: n };
    try { await api('/playbooks', { method: 'POST', body: { playbook: { name: f.name, tenantId: f.tenantId, trigger, action: { type: f.action, title: f.title } } } }); toast('Playbook created (dry run)', 'ok'); rerender(); } catch (e) { toast(e.message, 'bad'); }
  });
  root.addEventListener('click', async (e) => {
    const c = e.target.closest('[data-cancel]');
    const o = e.target.closest('[data-pbop]');
    const btn = c || o;
    if (!btn || btn.disabled) return;
    btn.disabled = true;
    try {
      if (c) { await api(`/announcements/${encodeURIComponent(c.dataset.cancel)}/cancel`, { method: 'POST', body: {} }); rerender(); }
      if (o) {
        const pid = encodeURIComponent(o.dataset.id);
        if (o.dataset.pbop === 'del') await api(`/playbooks/${pid}/delete`, { method: 'POST', body: {} });
        else await api(`/playbooks/${pid}/update`, { method: 'POST', body: o.dataset.pbop === 'dry' ? { dryRun: o.dataset.v === '1' } : { enabled: o.dataset.v === '1' } });
        rerender();
      }
    } catch (err) { btn.disabled = false; toast(err.message, 'bad'); }
  });
};

/* ---------- team, approvals ---------- */
views.team = async ({ root, setTitle, rerender }) => {
  setTitle('Team and approvals', 'Console operators, roles and second-owner approvals');
  const owner = can('users');
  const [u, ap, me] = await Promise.all([owner ? api('/users', { fresh: true }) : { users: [], roles: [] }, can('approvals') ? api('/approvals', { fresh: true }) : { items: [] }, api('/me', { fresh: true })]);
  const ACTION = { 'tenant.state': 'Change lifecycle state', 'tenant.plan': 'Change plan', 'tenant.erase': 'Erase brand data', 'control.update': 'Change controls', 'control.rollback': 'Restore controls' };
  mount(root, html`<div class="view">${raw(owner ? `<div class="card rise"><h3>Maker-checker <span class="sp"></span><span class="chip ${me.makerChecker ? 'ok' : ''}">${me.makerChecker ? 'on' : 'off'}</span></h3><p class="mute" style="margin:6px 0 12px">When on, lifecycle, plan, erasure and control changes wait for a different owner to approve. Needs at least two owners.</p><button class="btn ${me.makerChecker ? '' : 'pri'}" data-mc>${me.makerChecker ? 'Turn off' : 'Turn on'}</button></div>` : '')}
    ${raw(can('approvals') ? `<div class="card rise" style="margin-top:16px"><h3>Waiting for approval</h3>${ap.items.length ? ap.items.map((a) => `<div class="alert warning"><span class="ic">!</span><p><b>${esc(ACTION[a.action] ?? a.action)}</b> · ${esc(a.tenantId ?? '')}<br><small>${esc(a.requestedBy)} · ${when(a.requestedAt)} · ${esc(JSON.stringify(a.payload.state ?? a.payload.plan ?? a.payload.reason ?? '')).slice(0, 80)}</small></p>${a.requestedBy === auth.actor ? '<span class="mute">Your request</span>' : `<span style="display:flex;gap:6px"><button class="btn ok" data-dec="1" data-id="${esc(a.id)}">Approve</button><button class="btn bad" data-dec="0" data-id="${esc(a.id)}">Reject</button></span>`}</div>`).join('') : '<p class="mute">Nothing is waiting.</p>'}</div>` : '')}
    ${raw(owner ? `<div class="card rise" style="margin-top:16px"><h3>Console operators <span class="sp"></span><button class="btn pri" data-new>＋ Add operator</button></h3><div class="scroll" tabindex="0" role="region" aria-label="Operators"><table class="tbl"><thead><tr><th class="l">User</th><th>Role</th><th>Two-step</th><th>Status</th><th></th></tr></thead><tbody>${u.users.map((x) => `<tr><td>${esc(x.username)}${x.root ? ' <span class="chip info">break-glass</span>' : ''}</td><td class="num">${esc(x.role)}</td><td class="num">${x.mfa ? 'on' : 'off'}</td><td><span class="chip ${x.active ? 'ok' : ''}">${x.active ? 'active' : 'disabled'}</span></td><td>${x.root ? '' : `<button class="btn" data-edit="${esc(x.id)}" data-role="${esc(x.role)}" data-active="${x.active ? 1 : 0}">Edit</button>`}</td></tr>`).join('')}</tbody></table></div>
      <p class="mute" style="font-size:12px;margin-top:10px">Roles: <b>owner</b> everything · <b>support</b> alerts, rebuilds, support access, announcements, menu · <b>finance</b> billing and plans · <b>analyst</b> read and export · <b>auditor</b> read, export and audit log.</p></div>` : '')}
    <div class="card rise" style="margin-top:16px"><h3>My account</h3><p>Signed in as <b>${me.actor}</b> (${me.role}).</p>${me.root ? '' : raw('<button class="btn" data-pw>Change my password</button>')}</div></div>`);
  const act = async (fn) => { try { await fn(); rerender(); } catch (e) { toast(e.message, 'bad'); } };
  $('[data-mc]', root)?.addEventListener('click', async () => { const r = await secured({ title: `Turn maker-checker ${me.makerChecker ? 'off' : 'on'}?`, body: 'Applies to every console action that needs approval.' }, (confirm) => api('/settings/maker-checker', { method: 'POST', body: { on: !me.makerChecker, confirm } })); if (r) rerender(); });
  $('[data-new]', root)?.addEventListener('click', async () => {
    const f = await ask('Add operator', 'They sign in at this page with their own password. Use 12 or more characters.', [{ name: 'username', label: 'Username (lowercase)', required: true }, { name: 'role', label: 'Role', type: 'select', options: u.roles.map((r) => [r, r]), value: 'analyst' }, { name: 'password', label: 'Initial password', type: 'password', required: true }, { name: 'mfa', label: 'Require two-step verification (shows the secret once)', type: 'checkbox' }], 'Add', (out) => {
      if (!/^[a-z0-9][a-z0-9._-]{2,29}$/.test(out.username)) return 'Username must be 3-30 lowercase letters, numbers, ., _ or -';
      if (out.password.length < 12) return 'Password must be at least 12 characters';
      return null;
    });
    if (!f) return;
    const r = await secured({ title: 'Add operator?', body: f.username }, (confirm) => api('/users', { method: 'POST', body: { user: f, confirm } }));
    if (r?.totpSecret) {
      const m = modal(html`<h2>Two-step secret</h2><p class="mute">Add this to an authenticator app now. It is not shown again.</p><p class="num" style="font-size:18px;word-break:break-all;margin:14px 0">${r.totpSecret}</p><div class="acts"><button type="button" class="btn pri" data-ok>Done</button></div>`);
      $('[data-ok]', m.el).onclick = m.close;
      rerender();
    } else if (r) rerender();
  });
  $$('[data-edit]', root).forEach((b) => (b.onclick = async () => {
    const f = await ask('Edit operator', 'Changes sign them out immediately.', [{ name: 'role', label: 'Role', type: 'select', options: u.roles.map((r) => [r, r]), value: b.dataset.role }, { name: 'active', label: 'Active', type: 'checkbox', value: b.dataset.active === '1' }, { name: 'password', label: 'New password (leave blank to keep)', type: 'password' }], 'Save', (out) => (out.password && out.password.length < 12 ? 'Password must be at least 12 characters' : null));
    if (!f) return;
    const user = { role: f.role, active: f.active, ...(f.password ? { password: f.password } : {}) };
    const r = await secured({ title: 'Apply changes?', body: 'The operator is signed out.' }, (confirm) => api(`/users/${encodeURIComponent(b.dataset.edit)}`, { method: 'POST', body: { user, confirm } }));
    if (r?.totpSecret) {
      const m = modal(html`<h2>Two-step secret</h2><p class="mute">Share this secret for the new owner's authenticator app. It is not shown again.</p><p class="num" style="font-size:18px;word-break:break-all;margin:14px 0">${r.totpSecret}</p><div class="acts"><button type="button" class="btn pri" data-ok>Done</button></div>`);
      $('[data-ok]', m.el).onclick = m.close;
    }
    if (r) rerender();
  }));
  $$('[data-dec]', root).forEach((b) => (b.onclick = async () => {
    const approve = b.dataset.dec === '1';
    const r = await secured({ title: approve ? 'Approve and run this action?' : 'Reject this request?', body: 'The decision is recorded in the audit log.', danger: !approve, action: approve ? 'Approve' : 'Reject' }, (confirm) => api(`/approvals/${encodeURIComponent(b.dataset.id)}/decide`, { method: 'POST', body: { approve, confirm } }));
    if (r?.result?.totpSecret) {
      const m = modal(html`<h2>Two-step secret</h2><p class="mute">Share this secret for the new owner's authenticator app. It is not shown again.</p><p class="num" style="font-size:18px;word-break:break-all;margin:14px 0">${r.result.totpSecret}</p><div class="acts"><button type="button" class="btn pri" data-ok>Done</button></div>`);
      $('[data-ok]', m.el).onclick = m.close;
    }
    if (r) rerender();
  }));
  $('[data-pw]', root)?.addEventListener('click', async () => {
    const f = await ask('Change password', 'The break-glass account changes its password with the admin script instead.', [{ name: 'current', label: 'Current password', type: 'password', required: true }, { name: 'next', label: 'New password (12+ characters)', type: 'password', required: true }], 'Change', (out) => (out.next.length < 12 ? 'New password must be at least 12 characters' : null));
    if (f) act(async () => { await api('/me/password', { method: 'POST', body: f }); toast('Password changed', 'ok'); });
  });
};
