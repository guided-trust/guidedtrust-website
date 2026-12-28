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

// Run fn over items a few at a time, keeping results in order. Netlify bills
// functions by how long they run, so waiting on one request at a time costs money.
export async function mapPool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); } };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return out;
}

export async function loadAllLeads(store) {
  const { blobs } = await store.list({ prefix: "lead/" });
  const leads = await mapPool(blobs, 20, (b) => store.get(b.key, { type: "json" }));
  return leads.filter(Boolean);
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
