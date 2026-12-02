// One-time helper: registers the Quo webhooks through Quo's API (the Quo web form
// wouldn't accept the URL). Safe to run again: it lists existing webhooks first
// and only creates what's missing.
//   GET https://guidedtrustco.com/.netlify/functions/sdr-setup-webhooks?key=<SDR_SECRET>
import { env } from "../lib/runtime.mjs";

const QUO = "https://api.openphone.com/v1";

export default async (req) => {
  const secret = env("SDR_SECRET");
  if (!secret || new URL(req.url).searchParams.get("key") !== secret) return new Response("forbidden", { status: 403 });
  const apiKey = env("QUO_API_KEY");
  if (!apiKey) return Response.json({ error: "QUO_API_KEY not set" }, { status: 500 });
  const hookUrl = `https://guidedtrustco.com/hooks/quo/${secret}`;
  const H = { Authorization: apiKey, "Content-Type": "application/json" };

  const listRes = await fetch(`${QUO}/webhooks`, { headers: H });
  const listBody = await listRes.json().catch(() => ({}));
  const existing = (listBody.data || []).filter((w) => w.url === hookUrl);
  const has = (ev) => existing.some((w) => (w.events || []).includes(ev));

  const results = { list: { status: listRes.status, existingForThisUrl: existing.length } };
  if (!has("message.received")) {
    const r = await fetch(`${QUO}/webhooks/messages`, {
      method: "POST", headers: H,
      body: JSON.stringify({ url: hookUrl, events: ["message.received"], label: "Guided Trust SDR – replies", resourceIds: ["*"] }),
    });
    results.messages = { status: r.status, body: (await r.text()).slice(0, 400) };
  } else results.messages = "already set up";
  if (!has("call.completed")) {
    const r = await fetch(`${QUO}/webhooks/calls`, {
      method: "POST", headers: H,
      body: JSON.stringify({ url: hookUrl, events: ["call.completed"], label: "Guided Trust SDR – calls", resourceIds: ["*"] }),
    });
    results.calls = { status: r.status, body: (await r.text()).slice(0, 400) };
  } else results.calls = "already set up";
  // Never echo the secret back.
  return new Response(JSON.stringify(results, null, 2).split(secret).join("<SDR_SECRET>"), { headers: { "content-type": "application/json" } });
};
