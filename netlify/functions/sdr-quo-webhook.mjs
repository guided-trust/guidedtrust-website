// Quo (OpenPhone) webhook: inbound texts and completed calls.
// Register in Quo for message.received and call.completed, pointing at
//   https://guidedtrustco.com/hooks/quo/<SDR_SECRET>
// (Quo rejects URLs with a query string, so the key is part of the path.)
//
// Calls: every call to/from a lead is recorded on the lead. A missed or
// voicemail call sets a follow-up text that the every-minute tick sends
// POST_CALL_TEXT_DELAY_MIN later. Only a real conversation stops the cadence
// (Quo marks voicemail pickup as "answered", so that flag can't be trusted).
//
// Texts from Clay's or Jeff's cell (ALERT_PHONES) are team commands:
//   TALKED 1234  -> stop follow-up for the lead whose phone ends in 1234
//   NOSHOW 1234  -> put them back into the cadence ("sorry we missed you")
import { handleInbound, recordCall, parseTeamCommand, applyTeamCommand } from "../lib/engine.mjs";
import { leadsStore, saveLead, findLeadByPhone, loadAllLeads, alertTeam, env } from "../lib/runtime.mjs";
import { biginNote, biginTagOptOut, toE164 } from "../lib/services.mjs";

const teamPhones = () => env("ALERT_PHONES").split(",").map((s) => toE164(s.trim())).filter(Boolean);

export function callFromEvent(obj) {
  const completedAt = obj.completedAt || new Date().toISOString();
  const answeredAt = obj.answeredAt || null;
  const duration = typeof obj.duration === "number" ? obj.duration
    : answeredAt ? Math.max(0, (new Date(completedAt) - new Date(answeredAt)) / 1000) : 0;
  return {
    id: obj.id, direction: obj.direction === "outbound" ? "outgoing" : obj.direction,
    status: obj.status, answered: !!answeredAt, duration, completedAt,
    createdAt: obj.createdAt, phoneNumberId: obj.phoneNumberId,
  };
}

export default async (req, context) => {
  const key = context?.params?.key || new URL(req.url).searchParams.get("key");
  if (!key || key !== env("SDR_SECRET")) return new Response("forbidden", { status: 403 });
  if (req.method !== "POST") return new Response("ok"); // lets Quo/browsers check the URL
  const evt = await req.json().catch(() => ({}));
  const type = evt.type || "";
  const obj = evt.data?.object || {};
  const now = new Date();
  const store = leadsStore();

  if (type.startsWith("message.received")) {
    const from = toE164(obj.from) || obj.from;
    const text = obj.text ?? obj.body ?? obj.content ?? "";

    // Team command from Clay or Jeff?
    if (teamPhones().includes(from)) {
      const cmd = parseTeamCommand(text);
      if (!cmd) return new Response("team text, not a command");
      const leads = (await loadAllLeads(store)).filter((l) => (l.phone || "").endsWith(cmd.last4))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      if (!leads.length) { await alertTeam(`No lead found with a phone ending in ${cmd.last4}.`); return new Response("no lead"); }
      const lead = leads[0];
      const reply = applyTeamCommand(lead, cmd, now);
      await saveLead(store, lead);
      await biginNote(lead, "Team update", reply);
      await alertTeam(reply + (leads.length > 1 ? ` (${leads.length} leads end in ${cmd.last4}; used the newest.)` : ""));
      return new Response("ok");
    }

    const lead = from && (await findLeadByPhone(store, from));
    if (!lead) return new Response("not a lead");
    const kind = handleInbound(lead, text, now);
    await saveLead(store, lead);
    await biginNote(lead, kind === "optout" ? "Opted out by text" : "Lead replied by text", text);
    if (kind === "optout") await biginTagOptOut(lead);
    await alertTeam(kind === "optout"
      ? `${lead.name} ${lead.phone} texted STOP. Opted out; no more texts or emails.`
      : `REPLY from ${lead.name} ${lead.phone}:\n"${text}"\nCadence stopped. Reply from Quo.`, `Reply from ${lead.name}`);
    return new Response("ok");
  }

  if (type.startsWith("call.completed")) {
    const call = callFromEvent(obj);
    const others = [...new Set((obj.participants || []).concat(obj.from ? [obj.from] : [], obj.to ? [].concat(obj.to) : [])
      .map((p) => toE164(p) || p))];
    for (const p of others) {
      if (teamPhones().includes(p)) continue;
      const lead = await findLeadByPhone(store, p);
      if (!lead) continue;
      // Queue the call; the tick applies it (avoids two writers on one lead).
      await store.setJSON(`callq/${lead.id}/${call.id || now.getTime()}`, call);
      const preview = structuredClone(lead);
      const result = recordCall(preview, call, now);
      if (result === "conversation") {
        await biginNote(lead, "Call connected", `${Math.round(call.duration)}s call; automated texts stopped.`);
      } else if (result === "ambiguous" && lead.status === "active") {
        await alertTeam(`Call to ${lead.name} lasted ${Math.round(call.duration)}s, so it's treated as voicemail: a follow-up text goes out in 3 min. If you actually talked, text TALKED ${lead.phone.slice(-4)} to this number.`);
      }
    }
    return new Response("ok");
  }
  return new Response("ignored");
};

export const config = { path: "/hooks/quo/:key" };
