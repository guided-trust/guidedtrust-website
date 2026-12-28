// Runs every minute: applies queued Quo calls, syncs Calendly bookings, advances
// every lead through the cadence, and sends the 9am Mountain call list.
import { processLead, callReminderLeads, reminderText, recordCall, applyBooking } from "../lib/engine.mjs";
import { leadsStore, loadAllLeads, saveLead, makeCtx, alertTeam, mapPool } from "../lib/runtime.mjs";
import { calendlyConfigured, calendlyEvents, calendlyInvitees } from "../lib/services.mjs";
import { localParts } from "../lib/time.mjs";
import { OPS_TZ } from "../lib/config.mjs";

const MIN = 60_000;

// Pull bookings from Calendly and attach them to leads (match by phone, then email).
async function syncCalendly(store, leads, now) {
  const events = await calendlyEvents(new Date(now - 6 * 3600_000), new Date(now.getTime() + 21 * 86400_000));
  if (!events) return false;
  const byPhone = new Map(), byEmail = new Map();
  const loaded = await mapPool(events, 8, async (ev) => {
    const uuid = ev.uri.split("/").pop();
    const start = new Date(ev.start_time);
    let cached = await store.get(`cal/${uuid}`, { type: "json" });
    const nearStart = Math.abs(start - now) < 90 * MIN;   // re-read for no-show marks
    if (!cached || cached.status !== ev.status || nearStart) {
      const invitees = await calendlyInvitees(ev.uri);
      if (invitees) { cached = { status: ev.status, invitees }; await store.setJSON(`cal/${uuid}`, cached); }
    }
    return { ev, uuid, cached };
  });
  for (const { ev, uuid, cached } of loaded) {
    for (const inv of cached?.invitees || []) {
      const b = {
        eventUuid: uuid, start: ev.start_time, end: ev.end_time,
        status: ev.status === "active" && inv.status === "active" ? "active" : "canceled",
        rescheduled: inv.rescheduled, noShow: inv.noShow, rescheduleUrl: inv.rescheduleUrl,
      };
      if (inv.phone) byPhone.set(inv.phone, (byPhone.get(inv.phone) || []).concat([b]));
      if (inv.email) byEmail.set(inv.email, (byEmail.get(inv.email) || []).concat([b]));
    }
  }
  for (const lead of leads) {
    const found = (lead.phone && byPhone.get(lead.phone)) || (lead.email && byEmail.get(lead.email.toLowerCase())) || [];
    if (!found.length) continue;
    // Same event already tracked: refresh it. Otherwise the soonest live booking.
    const tracked = lead.booking && found.find((b) => b.eventUuid === lead.booking.eventUuid);
    const live = found.filter((b) => b.status === "active" && new Date(b.start) > new Date(now - 3 * 3600_000))
      .sort((a, b) => a.start.localeCompare(b.start))[0];
    let changed = false;
    if (tracked) changed = applyBooking(lead, tracked, now);
    if (live && (!tracked || (lead.booking.outcome || tracked.status !== "active"))) changed = applyBooking(lead, live, now) || changed;
    if (changed) lead._dirty = true;
  }
  return true;
}

export default async () => {
  const now = new Date();
  const store = leadsStore();
  const ctx = { ...makeCtx(), alert: (t) => alertTeam(t), checkStages: now.getUTCMinutes() % 5 === 0 };
  const leads = await loadAllLeads(store);
  const byId = new Map(leads.map((l) => [l.id, l]));
  const before = new Map(leads.map((l) => [l.id, JSON.stringify(l)]));

  // 1. Calls queued by the Quo webhook.
  const { blobs: queued } = await store.list({ prefix: "callq/" });
  for (const q of queued) {
    const lead = byId.get(q.key.split("/")[1]);
    const call = await store.get(q.key, { type: "json" });
    if (lead && call) recordCall(lead, call, now);
    await store.delete(q.key);
  }

  // 2. Bookings made on the thank-you page (pause until Calendly confirms the time).
  //    One listing finds them all, instead of a lookup per lead.
  const last10 = (s) => String(s || "").replace(/\D/g, "").slice(-10);
  const { blobs: marks } = await store.list({ prefix: "booked/" });
  const bookedPhones = new Set(marks.map((b) => last10(b.key)));
  for (const lead of leads) {
    if (lead.status === "stopped" && lead.stopReason === "booked on Calendly") { // records from before this fix
      lead.status = "booked"; lead.stopReason = null; lead.bookedAt = lead.bookedAt || now.toISOString();
    }
    if (lead.phone && bookedPhones.delete(last10(lead.phone))) {
      if (["active", "done"].includes(lead.status) && !lead.optOut) {
        lead.status = "booked"; lead.bookedAt = now.toISOString(); delete lead.pendingCall;
        lead.log.push(`${now.toISOString()} booked from the thank-you page (cadence paused)`);
      }
      await store.delete(`booked/${lead.phone}`);
    }
  }

  // 3. Calendly sync every 5 minutes, or right away when a booking is waiting for its time.
  const waiting = leads.some((l) => l.status === "booked" && !l.booking);
  if (calendlyConfigured() && (now.getUTCMinutes() % 5 === 0 || waiting)) {
    await syncCalendly(store, leads, now).catch((e) => console.error("calendly sync", e));
    for (const lead of leads) {
      if (lead.status === "booked" && !lead.booking && !lead.bookingAlerted && now - new Date(lead.bookedAt || now) > 30 * MIN) {
        lead.bookingAlerted = true;
        await alertTeam(`${lead.name} ${lead.phone} booked on Calendly but I can't match the booking (different phone/email?). No reminder or no-show follow-up for them; keep an eye on it.`);
      }
    }
  }

  // 4. Advance every lead, a few at a time.
  await mapPool(leads, 5, async (lead) => {
    if (lead.status === "active" || lead.status === "booked") {
      try { await processLead(ctx, lead, now); } catch (e) { console.error("processLead", lead.id, e); }
    }
    delete lead._dirty;
    if (JSON.stringify(lead) !== before.get(lead.id)) await saveLead(store, lead);
  });

  // 5. 9am Mountain call list.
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
