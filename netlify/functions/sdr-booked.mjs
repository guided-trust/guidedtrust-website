// Called by the thank-you page when a lead books on Calendly.
// Stops that lead's automated texts/emails. Leaves a marker too, in case the
// booking lands before the lead record is saved.
import { stop } from "../lib/engine.mjs";
import { leadsStore, saveLead, findLeadByPhone } from "../lib/runtime.mjs";
import { biginNote } from "../lib/services.mjs";
import { toE164 } from "../lib/services.mjs";

export default async (req) => {
  if (req.method !== "POST") return new Response("method", { status: 405 });
  const { phone } = await req.json().catch(() => ({}));
  const e164 = toE164(phone);
  if (!e164) return new Response("bad phone", { status: 400 });
  const store = leadsStore();
  await store.set(`booked/${e164}`, new Date().toISOString());
  const lead = await findLeadByPhone(store, e164);
  if (lead && stop(lead, "booked on Calendly", new Date())) {
    await saveLead(store, lead);
    await biginNote(lead, "Booked on Calendly", "Lead booked from the thank-you page; automated follow-up stopped.");
  }
  return new Response("ok");
};
