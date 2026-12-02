// Quo (OpenPhone) webhook: inbound texts and completed calls.
// Register in Quo for message.received and call.completed, pointing at
//   https://guidedtrustco.com/hooks/quo/<SDR_SECRET>
// (Quo rejects URLs with a query string, so the key is part of the path.)
import { handleInbound, stop } from "../lib/engine.mjs";
import { leadsStore, saveLead, findLeadByPhone, alertTeam, env } from "../lib/runtime.mjs";
import { biginNote, biginTagOptOut, biginSetStage } from "../lib/services.mjs";
import { CONNECTED_CALL_SECONDS } from "../lib/config.mjs";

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
    const from = obj.from;
    const text = obj.text ?? obj.body ?? obj.content ?? "";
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
    const others = (obj.participants || []).concat(obj.from ? [obj.from] : [], obj.to ? [].concat(obj.to) : []);
    for (const p of others) {
      const lead = await findLeadByPhone(store, p);
      if (!lead) continue;
      if (obj.outgoingOutcome === "connected" && stop(lead, "call connected", now)) { await saveLead(store, lead); continue; }
      const dur = obj.duration ?? (obj.completedAt && obj.answeredAt ? (new Date(obj.completedAt) - new Date(obj.answeredAt)) / 1000 : 0);
      if (dur >= CONNECTED_CALL_SECONDS && stop(lead, "call connected", now)) {
        await saveLead(store, lead);
        await biginNote(lead, "Call connected", `${Math.round(dur)}s call; automated cadence stopped.`);
      }
    }
    return new Response("ok");
  }
  return new Response("ignored");
};

export const config = { path: "/hooks/quo/:key" };
