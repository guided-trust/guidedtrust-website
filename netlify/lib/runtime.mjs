// Wires the engine to Netlify Blobs and the real service clients.
import { getStore } from "@netlify/blobs";
import * as svc from "./services.mjs";

export const env = svc.env;

// Strong consistency only works in modern (v2) functions. The classic
// submission-created event function runs in Lambda-compat mode, which has no
// uncached edge URL, so it must use the default (eventual) consistency.
export function leadsStore({ strong = true } = {}) {
  return strong ? getStore({ name: "sdr-leads", consistency: "strong" }) : getStore("sdr-leads");
}

export async function loadAllLeads(store) {
  const { blobs } = await store.list({ prefix: "lead/" });
  const out = [];
  for (const b of blobs) {
    const l = await store.get(b.key, { type: "json" });
    if (l) out.push(l);
  }
  return out;
}

export const saveLead = (store, lead) => store.setJSON(`lead/${lead.id}`, lead);

export async function findLeadByPhone(store, phone) {
  const id = await store.get(`phone/${phone}`);
  return id ? store.get(`lead/${id}`, { type: "json" }) : null;
}

export function makeCtx() {
  const enabled = env("SDR_ENABLED") === "true";
  const testNumbers = env("SDR_TEST_NUMBERS").split(",").map((s) => s.trim()).filter(Boolean);
  return {
    svc,
    secret: env("SDR_SECRET", "dev"),
    stageTexted: env("BIGIN_STAGE_TEXTED", "Needs Analysis"),
    // A lead gets real texts/emails only when the kill switch is on, and (if a
    // test list is set) only when their number is on it.
    live: (lead) => enabled && (testNumbers.length === 0 || testNumbers.includes(lead.phone)),
  };
}

export async function alertTeam(text, subject = "Guided Trust SDR alert") {
  const phones = env("ALERT_PHONES").split(",").map((s) => s.trim()).filter(Boolean);
  for (const p of phones) await svc.quoSend(p, text);
  const emails = env("ALERT_EMAILS", "hello@guidedtrustco.com").split(",").map((s) => s.trim()).filter(Boolean);
  if (env("RESEND_API_KEY")) {
    for (const e of emails) await svc.sendEmail({ to: e, subject, text, html: `<pre style="font-family:inherit;white-space:pre-wrap">${text.replace(/</g, "&lt;")}</pre>` });
  }
}
