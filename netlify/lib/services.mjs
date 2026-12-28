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

const quoFrom = () => env("QUO_PHONE_NUMBER_ID", "PNGdRRJdy5");

// Quo allows 10 requests a second. Leads are handled several at a time, so space
// the requests out (8 a second) or texts could be refused.
let quoNext = 0;
async function quoFetch(url, opts) {
  const at = Math.max(Date.now(), quoNext);
  quoNext = at + 125;
  if (at > Date.now()) await new Promise((r) => setTimeout(r, at - Date.now()));
  return fetch(url, opts);
}

export async function quoSend(to, content) {
  const key = env("QUO_API_KEY"), from = quoFrom();
  if (!key || !from) return { ok: false, error: "Quo not configured" };
  try {
    const r = await quoFetch(`${QUO}/messages`, {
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

async function quoPhoneNumberId() { return quoFrom(); }

// Create the lead as a Quo contact BEFORE the first text, so replies show a name.
export async function quoCreateContact(lead) {
  const key = env("QUO_API_KEY");
  if (!key) return { ok: false };
  const [firstName, ...rest] = lead.name.split(" ");
  try {
    const r = await quoFetch(`${QUO}/contacts`, {
      method: "POST",
      headers: { Authorization: key, "Content-Type": "application/json" },
      body: JSON.stringify({
        defaultFields: {
          firstName, lastName: rest.join(" ") || undefined,
          phoneNumbers: [{ name: "mobile", value: lead.phone }],
          emails: lead.email ? [{ name: "email", value: lead.email }] : undefined,
          company: "Facebook lead",
        },
        source: "guidedtrust-sdr",
      }),
    });
    if (!r.ok) console.error("quoCreateContact", r.status, await r.text());
    return { ok: r.ok };
  } catch (e) { console.error("quoCreateContact error", e); return { ok: false }; }
}

// True if this number has ever texted STOP (or similar) to our Quo number.
export async function quoPriorOptOut(phone) {
  const key = env("QUO_API_KEY");
  if (!key) return false;
  try {
    const q = new URLSearchParams({ phoneNumberId: quoFrom(), maxResults: "50" });
    q.append("participants", phone);
    const r = await quoFetch(`${QUO}/messages?${q}`, { headers: { Authorization: key } });
    if (!r.ok) return false;
    const j = await r.json();
    return (j.data || []).some((m) => m.direction === "incoming" &&
      /^\s*(stop|stopall|unsubscribe|cancel|end|quit)\b/i.test(m.text || m.body || ""));
  } catch { return false; }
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
    const r = await quoFetch(`${QUO}/calls?${q}`, { headers: { Authorization: key } });
    if (!r.ok) { console.error("quoCalls", r.status, await r.text()); return []; }
    const j = await r.json();
    return (j.data || []).map((c) => ({
      direction: c.direction, status: c.status, duration: c.duration || 0,
      outcome: c.outgoingOutcome || c.outcome || null,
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
let biginRefresh = null; // one shared refresh, so parallel calls don't each ask Zoho for a token
function biginAuth() {
  if (biginToken.value && Date.now() < biginToken.exp) return biginToken.value;
  biginRefresh ||= biginRefreshToken().finally(() => { biginRefresh = null; });
  return biginRefresh;
}
async function biginRefreshToken() {
  const id = env("BIGIN_CLIENT_ID"), secret = env("BIGIN_CLIENT_SECRET"), refresh = env("BIGIN_REFRESH_TOKEN");
  if (!id || !secret || !refresh) return null;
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

const OPT_OUT_TAG = "Opt Out - Do Not Contact";
const stageNew = () => env("BIGIN_STAGE_NEW", "Qualification");
const ACTIVE_STAGES = () => [stageNew(), env("BIGIN_STAGE_TEXTED", "Needs Analysis")];

// Existing Bigin contact with this phone (the 6,000 re-engagement list), or null.
export async function biginFindContact(phone) {
  const ten = phone.replace(/^\+1/, "");
  for (const variant of [phone, ten, `(${ten.slice(0, 3)}) ${ten.slice(3, 6)}-${ten.slice(6)}`]) {
    const j = await bigin(`/Contacts/search?phone=${encodeURIComponent(variant)}`);
    const hit = j?.data?.find((c) => !/support@bigin\.com/i.test(c.Email || "") && c.First_Name !== "First Name");
    if (hit) return hit;
  }
  return null;
}

export function hasOptOutTag(contact) {
  return (contact?.Tag || []).some((t) => (t.name || t) === OPT_OUT_TAG);
}

// Reuses an existing contact (keeping its opt-out tag) or creates one, then a deal.
// Returns { contactId, dealId, existing, optedOut }.
export async function biginCreateLead(lead) {
  const existing = await biginFindContact(lead.phone);
  if (existing && hasOptOutTag(existing)) return { contactId: existing.id, dealId: null, existing: true, optedOut: true };
  let contactId = existing?.id || null;
  if (!contactId) {
    const [first, ...rest] = lead.name.split(" ");
    const c = await bigin("/Contacts", "POST", {
      data: [{
        First_Name: first, Last_Name: rest.join(" ") || "(no last name)",
        Email: lead.email || undefined, Mobile: lead.phone, Mailing_State: lead.state,
        Description: lead.summary,
      }],
    });
    contactId = c?.data?.[0]?.details?.id || null;
  }
  const close = new Date(Date.now() + 30 * 86400_000).toISOString().slice(0, 10);
  const d = await bigin("/Pipelines", "POST", {
    data: [{
      Deal_Name: `${lead.name} – Facebook Wave 1`,
      Pipeline: { id: env("BIGIN_PIPELINE_ID", "7535618000000091023") },
      Sub_Pipeline: env("BIGIN_SUB_PIPELINE", "Sales Pipeline Standard"),
      Stage: stageNew(),
      Closing_Date: close,
      Contact_Name: contactId ? { id: contactId } : undefined,
      Description: lead.summary,
    }],
  });
  return { contactId, dealId: d?.data?.[0]?.details?.id || null, existing: !!existing, optedOut: false };
}

export async function biginSetStage(lead, stage) {
  if (!lead.bigin?.dealId) return;
  await bigin("/Pipelines", "PUT", { data: [{ id: lead.bigin.dealId, Stage: stage }] });
}

export async function biginTagOptOut(lead) {
  if (!lead.bigin?.contactId) return;
  await bigin(`/Contacts/actions/add_tags?ids=${lead.bigin.contactId}&tag_names=${encodeURIComponent(OPT_OUT_TAG)}`, "POST");
}

export async function biginNote(lead, title, content) {
  const target = lead.bigin?.dealId ? { module: "Pipelines", id: lead.bigin.dealId }
    : lead.bigin?.contactId ? { module: "Contacts", id: lead.bigin.contactId } : null;
  if (!target) return;
  await bigin(`/${target.module}/${target.id}/Notes`, "POST", {
    data: [{ Note_Title: title, Note_Content: content }],
  });
}

// True once Clay/Jeff move the deal past "Not Yet Contacted" / "Texted" (=> stop).
export async function biginMovedPastNew(lead) {
  if (!lead.bigin?.dealId) return false;
  const j = await bigin(`/Pipelines/${lead.bigin.dealId}?fields=Stage`);
  const stage = j?.data?.[0]?.Stage;
  return !!stage && !ACTIVE_STAGES().includes(stage);
}

export { env };

// ---------- Calendly (read-only; personal access token) ----------
const CAL = "https://api.calendly.com";
async function cal(path) {
  const tok = env("CALENDLY_TOKEN");
  if (!tok) return null;
  try {
    const r = await fetch(path.startsWith("http") ? path : `${CAL}${path}`, { headers: { Authorization: `Bearer ${tok}` } });
    if (!r.ok) { console.error("calendly", path, r.status, (await r.text()).slice(0, 300)); return null; }
    return r.json();
  } catch (e) { console.error("calendly error", e); return null; }
}
export const calendlyConfigured = () => !!env("CALENDLY_TOKEN");

// Scheduled events (active and canceled) starting in [minStart, maxStart].
export async function calendlyEvents(minStart, maxStart) {
  const me = await cal("/users/me");
  const user = me?.resource?.uri;
  if (!user) return null;
  const out = [];
  let url = `/scheduled_events?${new URLSearchParams({ user, min_start_time: minStart.toISOString(), max_start_time: maxStart.toISOString(), count: "100", sort: "start_time:asc" })}`;
  while (url) {
    const j = await cal(url);
    if (!j) return out.length ? out : null;
    out.push(...(j.collection || []));
    url = j.pagination?.next_page || null;
  }
  return out;
}

// Invitees of one event, reduced to what the SDR needs.
export async function calendlyInvitees(eventUri) {
  const j = await cal(`${eventUri}/invitees?count=100`);
  if (!j) return null;
  return (j.collection || []).map((i) => {
    const qaPhone = (i.questions_and_answers || []).map((q) => toE164(q.answer)).find(Boolean);
    return {
      email: String(i.email || "").toLowerCase() || null,
      phone: toE164(i.text_reminder_number) || qaPhone || null,
      name: i.name, status: i.status, rescheduled: !!i.rescheduled,
      noShow: !!i.no_show, rescheduleUrl: i.reschedule_url || null,
    };
  });
}
