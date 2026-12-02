// Netlify runs this automatically on every form submission.
// Only "trust-ad-lead" (the Meta ad landing page) enters the SDR cadence.
import { connectLambda } from "@netlify/blobs";
import { leadFromSubmission, newLeadAlert } from "../lib/engine.mjs";
import { leadsStore, saveLead, alertTeam } from "../lib/runtime.mjs";
import { biginCreateLead, quoCreateContact, quoPriorOptOut } from "../lib/services.mjs";
import { BLOCKED_STATES } from "../lib/config.mjs";

export async function handler(event) {
  try {
    connectLambda(event);
    const { payload } = JSON.parse(event.body || "{}");
    if (!payload || payload.form_name !== "trust-ad-lead") return { statusCode: 200, body: "ignored" };
    if (payload.data?.["bot-field"]) return { statusCode: 200, body: "spam" };

    const lead = leadFromSubmission(payload, new Date());
    const store = leadsStore({ strong: false });
    if (BLOCKED_STATES.includes(lead.state)) lead.status = "stopped", lead.stopReason = "unserved state";
    if (!lead.phone) lead.status = "stopped", lead.stopReason = "invalid phone";

    // Duplicate submission from the same phone within 30 days: don't restart the cadence.
    const prevId = lead.phone ? await store.get(`phone/${lead.phone}`) : null;
    if (prevId) {
      const prev = await store.get(`lead/${prevId}`, { type: "json" });
      if (prev && Date.now() - new Date(prev.createdAt) < 30 * 86400_000) {
        await alertTeam(`Repeat form fill from ${lead.name} ${lead.phone} (already in cadence, status: ${prev.status}). Call them!`);
        return { statusCode: 200, body: "duplicate" };
      }
    }

    lead.bigin = await biginCreateLead(lead).catch(() => ({}));
    // Never text anyone tagged "Opt Out - Do Not Contact" in Bigin or who ever texted STOP to us.
    if (lead.bigin.optedOut || (lead.phone && (await quoPriorOptOut(lead.phone)))) {
      lead.optOut = true; lead.emailOptOut = true;
      lead.status = "stopped"; lead.stopReason = "previously opted out (Bigin tag or STOP)";
    } else if (lead.phone && lead.status === "active") {
      await quoCreateContact(lead);
    }
    await saveLead(store, lead);
    if (lead.phone) await store.set(`phone/${lead.phone}`, lead.id);
    await alertTeam(newLeadAlert(lead) + (lead.optOut ? "\n⚠️ PREVIOUSLY OPTED OUT. Do not text; call only if they ask." : "")
      + (lead.bigin.existing ? "\n(Already in Bigin from an older list.)" : ""), `New lead: ${lead.name}`);
    return { statusCode: 200, body: "ok" };
  } catch (e) {
    console.error("submission-created failed", e);
    return { statusCode: 200, body: "error logged" }; // never block the form
  }
}
