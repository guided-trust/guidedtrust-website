// Read-only JSON summary for Clay, Jeff and the daily-check agent:
//   /.netlify/functions/sdr-status?key=<SDR_SECRET>
import { leadsStore, loadAllLeads, env } from "../lib/runtime.mjs";

export default async (req) => {
  if (new URL(req.url).searchParams.get("key") !== env("SDR_SECRET")) return new Response("forbidden", { status: 403 });
  const leads = await loadAllLeads(leadsStore());
  const rows = leads.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((l) => ({
    created: l.createdAt, name: l.name, state: l.state, source: l.source, status: l.status,
    stopReason: l.stopReason, sent: Object.keys(l.sent), cycle: l.cycle || 0,
    booking: l.booking ? { start: l.booking.start, status: l.booking.status, outcome: l.booking.outcome, reminder: !!l.booking.reminder } : null,
    last: l.log.at(-1),
  }));
  return Response.json({ enabled: env("SDR_ENABLED") === "true", count: rows.length, leads: rows });
};
