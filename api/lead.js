// Vercel serverless function: POST /api/lead
// Receives website form submissions and forwards each lead to:
//   1. Leadrat CRM   (needs env LEADRAT_API_KEY — from Leadrat → Settings → Integrations → Website)
//   2. Email          (Resend if RESEND_API_KEY is set, otherwise FormSubmit → LEAD_EMAIL_TO)
// Env:
//   LEADRAT_API_KEY   required for CRM push
//   LEAD_EMAIL_TO     default waytonest01@gmail.com
//   BREVO_API_KEY     Brevo transactional email (BREVO_SENDER must be a verified sender in Brevo; default info@waytonest.in)
//   RESEND_API_KEY    optional (better deliverability); RESEND_FROM e.g. "Sobha Resales <leads@sobha-resale.com>"

const EMAIL_TO = process.env.LEAD_EMAIL_TO || 'waytonest01@gmail.com';
const SITE = 'https://www.sobha-resale.com';

const LABELS = {
  enquiry: 'Website enquiry',
  visit: 'Site visit request',
  sell: 'Seller enquiry',
  property: 'Property details request',
  callback: 'Callback request',
};

const clean = (v, max = 500) => (v == null ? '' : String(v).replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, max));
const pad = (n) => String(n).padStart(2, '0');

function istNow() {
  const d = new Date(Date.now() + 5.5 * 3600 * 1000); // IST
  return {
    date: `${pad(d.getUTCDate())}-${pad(d.getUTCMonth() + 1)}-${d.getUTCFullYear()}`,
    time: `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`,
  };
}

function splitPhone(raw) {
  const digits = raw.replace(/\D/g, '');
  if (digits.length > 10 && raw.trim().startsWith('+')) {
    return { countryCode: digits.slice(0, digits.length - 10), mobile: digits.slice(-10) };
  }
  if (digits.length === 12 && digits.startsWith('91')) return { countryCode: '91', mobile: digits.slice(2) };
  return { countryCode: '91', mobile: digits.slice(-10) };
}

async function pushLeadrat(lead) {
  const key = process.env.LEADRAT_API_KEY;
  if (!key) return { ok: false, skipped: true, error: 'LEADRAT_API_KEY not set' };
  const { date, time } = istNow();
  const { countryCode, mobile } = splitPhone(lead.phone);
  const enquiredFor = lead.form_type === 'sell' ? 'Sale' : 'Buy';
  const notes = [
    LABELS[lead.form_type] || 'Website enquiry',
    lead.interest && `Interested in: ${lead.interest}`,
    lead.preferred_date && `Preferred visit: ${lead.preferred_date}${lead.preferred_time ? ' ' + lead.preferred_time : ''}`,
    lead.location && `Property location: ${lead.location}`,
    lead.message && `Message: ${lead.message}`,
    `WhatsApp consent: ${lead.whatsapp_consent ? 'Yes' : 'No'}`,
    lead.page_url && `Page: ${lead.page_url}`,
    lead.utm && Object.keys(lead.utm).length ? `UTM: ${Object.entries(lead.utm).map(([k, v]) => `${k}=${v}`).join(', ')}` : '',
  ].filter(Boolean).join(' | ');

  const body = {
    name: lead.full_name,
    email: lead.email || '',
    countryCode,
    mobile,
    project: lead.project || '',
    location: lead.location || '',
    city: 'Bengaluru',
    state: 'Karnataka',
    notes,
    submittedDate: date,
    submittedTime: time,
    source: 'Website',
    subSource: 'sobha-resale.com',
    additionalProperties: { EnquiredFor: enquiredFor, key1: lead.form_type, key2: lead.page_url || '' },
  };
  if (lead.form_type === 'visit' && lead.preferred_date) {
    const [y, m, d] = lead.preferred_date.split('-');
    if (y && m && d) {
      body.leadScheduledDate = `${d}-${m}-${y}`;
      const hr = (lead.preferred_time || '').match(/^(\d{1,2}):(\d{2})\s*(AM|PM)/i);
      if (hr) {
        let h = parseInt(hr[1], 10) % 12;
        if (/PM/i.test(hr[3])) h += 12;
        body.leadScheduleTime = `${pad(h)}-${hr[2]}-00`;
      }
      body.leadStatus = 'Schedule Site Visit';
    }
  }
  try {
    const r = await fetch('https://connect.leadrat.com/api/v1/integration/Website', {
      method: 'POST',
      headers: { 'API-Key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify([body]), // Leadrat expects an array of leads (same as sobhaltd.com)
    });
    const text = await r.text();
    return { ok: r.ok, status: r.status, body: text.slice(0, 300) };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

function emailRows(lead) {
  return [
    ['Type', LABELS[lead.form_type] || lead.form_type],
    ['Name', lead.full_name],
    ['Phone', lead.phone],
    ['Email', lead.email],
    ['Project', lead.project],
    ['Location', lead.location],
    ['Interested in', lead.interest],
    ['Preferred date', lead.preferred_date],
    ['Preferred time', lead.preferred_time],
    ['Message', lead.message],
    ['WhatsApp consent', lead.whatsapp_consent ? 'Yes' : 'No'],
    ['Page', lead.page_url],
    ['Source', lead.utm && Object.keys(lead.utm).length ? Object.entries(lead.utm).map(([k, v]) => `${k}=${v}`).join(', ') : lead.referrer],
  ].filter(([, v]) => v);
}

async function sendEmail(lead) {
  const subject = `New lead: ${LABELS[lead.form_type] || 'Enquiry'} — ${lead.full_name}${lead.project ? ' — ' + lead.project : ''}`;
  const rows = emailRows(lead);
  if (process.env.BREVO_API_KEY) {
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const html = `<div style="font-family:Arial,sans-serif"><h2 style="color:#0b1629">${esc(subject)}</h2><table cellpadding="8" style="font-size:14px;border-collapse:collapse">${rows.map(([k, v]) => `<tr><td style="border:1px solid #e2d4b8;background:#f8f3ea;white-space:nowrap"><b>${esc(k)}</b></td><td style="border:1px solid #e2d4b8">${esc(v)}</td></tr>`).join('')}</table><p style="color:#888;font-size:12px">Sent from www.sobha-resale.com</p></div>`;
    const to = EMAIL_TO.split(',').map((e) => ({ email: e.trim() })).filter((x) => x.email);
    try {
      const r = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'api-key': process.env.BREVO_API_KEY, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          sender: { name: process.env.BREVO_SENDER_NAME || 'Sobha Resales Website', email: process.env.BREVO_SENDER || 'enquiry@sobha-specialoffers.com' },
          to,
          ...(lead.email ? { replyTo: { email: lead.email, name: lead.full_name } } : {}),
          subject,
          htmlContent: html,
          tags: ['website-lead', lead.form_type],
        }),
      });
      const text = await r.text();
      return { ok: r.ok, via: 'brevo', status: r.status, body: text.slice(0, 200) };
    } catch (e) {
      return { ok: false, via: 'brevo', error: String(e) };
    }
  }
  if (process.env.RESEND_API_KEY) {
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const html = `<h2 style="font-family:Arial">${esc(subject)}</h2><table cellpadding="6" style="font-family:Arial;font-size:14px;border-collapse:collapse">${rows.map(([k, v]) => `<tr><td style="border:1px solid #ddd;background:#f7f3ea"><b>${esc(k)}</b></td><td style="border:1px solid #ddd">${esc(v)}</td></tr>`).join('')}</table>`;
    try {
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: process.env.RESEND_FROM || 'Sobha Resales <onboarding@resend.dev>', to: EMAIL_TO.split(','), reply_to: lead.email || undefined, subject, html }),
      });
      return { ok: r.ok, via: 'resend', status: r.status };
    } catch (e) {
      return { ok: false, via: 'resend', error: String(e) };
    }
  }
  return { ok: false, skipped: true, via: 'browser' }; // email is sent from the browser via FormSubmit (it blocks server requests)
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  let data = req.body;
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch { data = {}; }
  }
  data = data || {};
  if (data.company) return res.status(200).json({ ok: true }); // honeypot

  const lead = {
    form_type: clean(data.form_type, 20) || 'enquiry',
    full_name: clean(data.full_name, 120),
    phone: clean(data.phone, 20),
    email: clean(data.email, 160),
    project: clean(data.project, 120),
    location: clean(data.location, 160),
    interest: clean(data.interest, 120),
    preferred_date: clean(data.preferred_date, 20),
    preferred_time: clean(data.preferred_time, 40),
    message: clean(data.message, 2000),
    whatsapp_consent: !!data.whatsapp_consent,
    page_url: clean(data.page_url, 300),
    referrer: clean(data.referrer, 300),
    utm: data.utm && typeof data.utm === 'object' ? Object.fromEntries(Object.entries(data.utm).slice(0, 8).map(([k, v]) => [clean(k, 30), clean(v, 120)])) : {},
  };
  if (lead.full_name.length < 2 || lead.phone.replace(/\D/g, '').length < 10) {
    return res.status(400).json({ ok: false, error: 'Name and a valid phone number are required.' });
  }

  const [crm, mail] = await Promise.all([pushLeadrat(lead), sendEmail(lead)]);
  console.log('lead', JSON.stringify({ type: lead.form_type, project: lead.project, crm, mail }));
  const ok = crm.ok || mail.ok || (crm.skipped && mail.skipped);
  return res.status(ok ? 200 : 502).json({ ok, crm: { ok: crm.ok, skipped: !!crm.skipped }, email: { ok: mail.ok, via: mail.via } });
}
