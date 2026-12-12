#!/usr/bin/env node
import tls from 'node:tls';

const ALERT_EMAIL = (process.env.ALERT_EMAIL || 'andrewvijaykumars@cornerstonetech.co.in').trim();
const ZOHO_HOST = (process.env.ZOHO_HOST || 'cpaas.zoho.in').trim();
const ZOHO_FROM = (process.env.ZOHO_FROM || 'noreply@cornerstonetech.co.in').trim();
const ZOHO_API_KEY = (process.env.ZOHO_API_KEY || '').trim();
const GMAIL_USER = (process.env.GMAIL_USER || 'andrewvijaykumar123@gmail.com').trim().toLowerCase();
const GMAIL_PASS = (process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '');

function parseArgs(argv) {
  const out = { subject: process.env.ALERT_SUBJECT || '', body: process.env.ALERT_BODY || '' };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--subject' && argv[i + 1]) out.subject = argv[++i];
    else if (argv[i] === '--body' && argv[i + 1]) out.body = argv[++i];
  }
  return out;
}

const oneLine = (s) => String(s || '').replace(/[\r\n]+/g, ' ').trim();

async function sendZoho({ to, subject, text, html }) {
  if (!ZOHO_API_KEY || !ZOHO_FROM) throw new Error('Zoho not configured');
  const hosts = [...new Set([ZOHO_HOST, 'api.zeptomail.in', 'cpaas.zoho.in'])];
  let lastErr = '';
  for (const host of hosts) {
    const res = await fetch(`https://${host}/v1.1/email`, {
      method: 'POST',
      signal: AbortSignal.timeout(10000),
      headers: {
        Authorization: ZOHO_API_KEY.startsWith('Zoho-enczapikey') ? ZOHO_API_KEY : `Zoho-enczapikey ${ZOHO_API_KEY}`,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify({
        from: { address: ZOHO_FROM, name: 'OG Box Watchdog' },
        to: [{ email_address: { address: to } }],
        reply_to: [{ address: GMAIL_USER }],
        subject: oneLine(subject),
        textbody: text,
        htmlbody: html
      })
    });
    if (res.ok) return `zoho:${host}`;
    lastErr = `Zoho ${host} ${res.status}: ${(await res.text().catch(() => '')).slice(0, 160)}`;
    if (![401, 403, 404].includes(res.status)) break;
  }
  throw new Error(lastErr || 'Zoho send failed');
}

function sendGmailSmtp({ to, subject, text }) {
  if (!GMAIL_PASS) return Promise.reject(new Error('GMAIL_APP_PASSWORD not set'));
  return new Promise((resolve, reject) => {
    const sock = tls.connect({ host: 'smtp.gmail.com', port: 465, servername: 'smtp.gmail.com' });
    let buf = '';
    let step = 0;
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('SMTP timeout')); }, 15000);
    const done = (err) => { clearTimeout(timer); sock.destroy(); err ? reject(err) : resolve('gmail:smtp'); };

    const msg = [
      `From: "OG Box Watchdog" <${GMAIL_USER}>`,
      `To: <${to}>`,
      `Subject: ${oneLine(subject)}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      '',
      text.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..'),
      '.'
    ].join('\r\n');

    const auth = Buffer.from(`\0${GMAIL_USER}\0${GMAIL_PASS}`).toString('base64');
    const cmds = [
      'EHLO ogbox-watchdog',
      `AUTH PLAIN ${auth}`,
      `MAIL FROM:<${GMAIL_USER}>`,
      `RCPT TO:<${to}>`,
      'DATA',
      msg,
      'QUIT'
    ];

    sock.on('error', done);
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const lines = buf.split('\r\n');
      buf = lines.pop() || '';
      for (const line of lines) {
        if (!line || line[3] === '-') continue;
        const code = Number(line.slice(0, 3));
        if (code >= 400) return done(new Error(`SMTP ${code}: ${line}`));
        if (step < cmds.length) {
          sock.write(cmds[step++] + '\r\n');
        } else {
          return done();
        }
      }
    });
  });
}

export async function sendAlertEmail({ subject, text, to = ALERT_EMAIL }) {
  const html = `<pre style="font-family:ui-monospace,Consolas,monospace;font-size:13px;line-height:1.5;white-space:pre-wrap">${text.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]))}</pre>`;
  const errs = [];
  if (ZOHO_API_KEY) {
    try { return await sendZoho({ to, subject, text, html }); }
    catch (e) { errs.push(e.message); }
  }
  if (GMAIL_PASS) {
    try { return await sendGmailSmtp({ to, subject, text }); }
    catch (e) { errs.push(e.message); }
  }
  throw new Error(`All alert mailers failed: ${errs.join(' | ') || 'no credentials configured'}`);
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('alert-mail.mjs')) {
  const { subject, body } = parseArgs(process.argv);
  if (!subject || !body) {
    console.error('Usage: node tools/alert-mail.mjs --subject "..." --body "..."');
    process.exit(2);
  }
  sendAlertEmail({ subject, text: body })
    .then((via) => console.log(`Alert sent to ${ALERT_EMAIL} via ${via}`))
    .catch((err) => { console.error(`Alert email skipped/failed: ${err.message}`); process.exit(0); });
}
