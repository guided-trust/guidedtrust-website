// Thin clients for Quo (OpenPhone), Bigin (Zoho) and Resend.
// Every call is best-effort: failures are logged and returned, never thrown,
// so one broken integration can't stop the rest of the cadence.

const env = (k, d = "") => (globalThis.Netlify?.env?.get?.(k) ?? process.env[k] ?? d);

export function toE164(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return null;
}

// ---------- Quo (OpenPhone public API) ----------
const QUO = "https://api.openphone.com/v1";

export async function quoSend(to, content) {
  const key = env("QUO_API_KEY"), from = env("QUO_FROM_NUMBER");
  if (!key || !from) return { ok: false, error: "Quo not configured" };
  try {
    const r = await fetch(`${QUO}/messages`, {
      method: "POST",
      headers: { Authorization: key, "Content-Type": "application/json" },
      body: JSON.stringify({ content, from, to: [to] }),
    });
    const body = await r.text();
    if (!r.ok) console.error("quoSend failed", r.status, body);
    return { ok: r.ok, status: r.status, body };
  } catch (e) {
    console.error("quoSend error", e);
    return { ok: false, error: String(e) };
  }
}

let phoneNumberIdCache;
async function quoPhoneNumberId() {
  if (phoneNumberIdCache) return phoneNumberIdCache;
  const key = env("QUO_API_KEY"), from = env("QUO_FROM_NUMBER");
  const r = await fetch(`${QUO}/phone-numbers`, { headers: { Authorization: key } });
  if (!r.ok) return null;
  const j = await r.json();
  const hit = (j.data || []).find((n) => n.number === from || n.formattedNumber === from);
  phoneNumberIdCache = hit?.id || null;
  return phoneNumberIdCache;
}

// Calls between our Quo number and the lead since `since` (Date).
// Returns [{ direction, status, duration, createdAt }]. Empty on any error.
export async function quoCalls(leadPhone, since) {
  const key = env("QUO_API_KEY");
  if (!key) return [];
  try {
    const pid = await quoPhoneNumberId();
    if (!pid) return [];
    const q = new URLSearchParams({ phoneNumberId: pid, maxResults: "20", createdAfter: since.toISOString() });
    q.append("participants", leadPhone);
    const r = await fetch(`${QUO}/calls?${q}`, { headers: { Authorization: key } });
    if (!r.ok) { console.error("quoCalls", r.status, await r.text()); return []; }
    const j = await r.json();
    return (j.data || []).map((c) => ({
      direction: c.direction, status: c.status, duration: c.duration || 0,
      createdAt: c.createdAt, completedAt: c.completedAt,
    }));
  } catch (e) {
    console.error("quoCalls error", e);
    return [];
  }
}

// ---------- Resend ----------
export async function sendEmail({ to, subject, text, html, unsubUrl, replyTo }) {
  const key = env("RESEND_API_KEY");
  if (!key) return { ok: false, error: "Resend not configured" };
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: env("EMAIL_FROM", "Clay & Jeff at Guided Trust <hello@guidedtrustco.com>"),
        to: [to], subject, text, html,
        reply_to: replyTo || "hello@guidedtrustco.com",
        headers: unsubUrl ? { "List-Unsubscribe": `<${unsubUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } : undefined,
      }),
    });
    const body = await r.text();
    if (!r.ok) console.error("sendEmail failed", r.status, body);
    return { ok: r.ok, status: r.status, body };
  } catch (e) {
    console.error("sendEmail error", e);
    return { ok: false, error: String(e) };
  }
}

// ---------- Bigin (Zoho) ----------
let biginToken = { value: null, exp: 0 };
async function biginAuth() {
  const id = env("BIGIN_CLIENT_ID"), secret = env("BIGIN_CLIENT_SECRET"), refresh = env("BIGIN_REFRESH_TOKEN");
  if (!id || !secret || !refresh) return null;
  if (biginToken.value && Date.now() < biginToken.exp) return biginToken.value;
  const q = new URLSearchParams({ refresh_token: refresh, client_id: id, client_secret: secret, grant_type: "refresh_token" });
  const r = await fetch(`${env("BIGIN_ACCOUNTS_URL", "https://accounts.zoho.com")}/oauth/v2/token?${q}`, { method: "POST" });
  const j = await r.json().catch(() => ({}));
  if (!j.access_token) { console.error("bigin auth failed", j); return null; }
  biginToken = { value: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 900 };
  return biginToken.value;
}

async function bigin(path, method = "GET", body) {
  const tok = await biginAuth();
  if (!tok) return null;
  try {
    const r = await fetch(`${env("BIGIN_API_URL", "https://www.zohoapis.com/bigin/v2")}${path}`, {
      method,
      headers: { Authorization: `Zoho-oauthtoken ${tok}`, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) console.error("bigin", method, path, r.status, JSON.stringify(j));
    return j;
  } catch (e) {
    console.error("bigin error", e);
    return null;
  }
}

// Creates a Contact and a Pipeline record (deal). Returns { contactId, dealId }.
export async function biginCreateLead(lead) {
  const [first, ...rest] = lead.name.split(" ");
  const c = await bigin("/Contacts", "POST", {
    data: [{
      First_Name: first, Last_Name: rest.join(" ") || "(no last name)",
      Email: lead.email || undefined, Mobile: lead.phone,
      Mailing_State: lead.state,
      Description: lead.summary,
    }],
  });
  const contactId = c?.data?.[0]?.details?.id || null;
  const pipelineId = env("BIGIN_PIPELINE_ID");
  let dealId = null;
  if (pipelineId) {
    const d = await bigin("/Pipelines", "POST", {
      data: [{
        Deal_Name: `${lead.name} – Facebook Wave 1`,
        Stage: env("BIGIN_STAGE_NEW", "New"),
        Sub_Pipeline: env("BIGIN_SUB_PIPELINE") || undefined,
        Pipeline: { id: pipelineId },
        Contact_Name: contactId ? { id: contactId } : undefined,
        Description: lead.summary,
      }],
    });
    dealId = d?.data?.[0]?.details?.id || null;
  }
  return { contactId, dealId };
}

export async function biginNote(lead, title, content) {
  const target = lead.bigin?.dealId ? { module: "Pipelines", id: lead.bigin.dealId }
    : lead.bigin?.contactId ? { module: "Contacts", id: lead.bigin.contactId } : null;
  if (!target) return;
  await bigin(`/${target.module}/${target.id}/Notes`, "POST", {
    data: [{ Note_Title: title, Note_Content: content }],
  });
}

// True if Clay/Jeff moved the deal out of the "New" stage (=> stop the cadence).
export async function biginMovedPastNew(lead) {
  if (!lead.bigin?.dealId) return false;
  const j = await bigin(`/Pipelines/${lead.bigin.dealId}?fields=Stage`);
  const stage = j?.data?.[0]?.Stage;
  return !!stage && stage !== env("BIGIN_STAGE_NEW", "New");
}

export { env };
