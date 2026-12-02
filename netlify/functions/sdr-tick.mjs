// Runs every minute: advances every active lead through the cadence and sends
// the 9am Mountain call list.
import { processLead, callReminderLeads, reminderText, stop } from "../lib/engine.mjs";
import { leadsStore, loadAllLeads, saveLead, makeCtx, alertTeam } from "../lib/runtime.mjs";
import { localParts } from "../lib/time.mjs";
import { OPS_TZ } from "../lib/config.mjs";

export default async () => {
  const now = new Date();
  const store = leadsStore();
  const ctx = makeCtx();
  const leads = await loadAllLeads(store);

  for (const lead of leads) {
    if (lead.status !== "active") continue;
    const before = JSON.stringify(lead);
    if (lead.phone && (await store.get(`booked/${lead.phone}`))) stop(lead, "booked on Calendly", now);
    try { await processLead(ctx, lead, now); } catch (e) { console.error("processLead", lead.id, e); }
    if (JSON.stringify(lead) !== before) await saveLead(store, lead);
  }

  const mt = localParts(now, OPS_TZ);
  if (mt.hour === 9 && mt.minute < 10) {
    const key = `reminder/${mt.ymd}`;
    if (!(await store.get(key))) {
      const due = callReminderLeads(leads, now);
      if (due.length) await alertTeam(reminderText(due), "Guided Trust call list");
      await store.set(key, String(due.length));
    }
  }
  return new Response("ok");
};

export const config = { schedule: "* * * * *" };
