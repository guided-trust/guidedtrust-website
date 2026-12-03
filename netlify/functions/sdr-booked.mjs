// Called by the thank-you page when a lead books on Calendly.
// Leaves a marker; the tick pauses that lead's cadence and the Calendly sync
// attaches the meeting time (for the morning-of reminder and no-show follow-up).
import { leadsStore } from "../lib/runtime.mjs";
import { toE164 } from "../lib/services.mjs";

export default async (req) => {
  if (req.method !== "POST") return new Response("method", { status: 405 });
  const { phone } = await req.json().catch(() => ({}));
  const e164 = toE164(phone);
  if (!e164) return new Response("bad phone", { status: 400 });
  await leadsStore().set(`booked/${e164}`, new Date().toISOString());
  return new Response("ok");
};
