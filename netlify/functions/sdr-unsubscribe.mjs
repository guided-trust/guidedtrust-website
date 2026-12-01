// One-click email unsubscribe (link in every drip email footer).
import { sign } from "../lib/engine.mjs";
import { leadsStore, saveLead, env } from "../lib/runtime.mjs";

const page = (msg) => new Response(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Guided Trust</title><body style="font-family:Georgia,serif;max-width:520px;margin:15vh auto;padding:0 20px;color:#16233F"><h1 style="font-weight:400">${msg}</h1><p><a href="https://guidedtrustco.com">guidedtrustco.com</a></p>`, { headers: { "content-type": "text/html" } });

export default async (req) => {
  const u = new URL(req.url);
  const id = u.searchParams.get("id") || "";
  if (u.searchParams.get("sig") !== sign(id, env("SDR_SECRET", "dev"))) return page("That link isn't valid.");
  const store = leadsStore();
  const lead = await store.get(`lead/${id}`, { type: "json" });
  if (lead) {
    lead.emailOptOut = true;
    lead.log.push(`${new Date().toISOString()} unsubscribed from email`);
    await saveLead(store, lead);
  }
  return page("You're unsubscribed. We won't email you again.");
};
