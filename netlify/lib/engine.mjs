// The SDR cadence engine. Pure logic over a store + service clients, so it can be
// tested without Netlify, Quo, Bigin or Resend.

import {
  TEXTS, STEPS, STATE_TZ, OPS_TZ, TEXT_START_HOUR, TEXT_END_HOUR,
  FIRST_TEXT_DELAY_MIN, CONNECTED_CALL_SECONDS, SITE, emailParts,
} from "./config.mjs";
import { localParts, dayAt, inTextWindow, nextLocal } from "./time.mjs";
import { toE164 } from "./services.mjs";
import crypto from "node:crypto";

const MIN = 60_000;
const STOP_WORDS = /^\s*(stop|stopall|unsubscribe|cancel|end|quit|opt[\s-]?out|revoke)\s*[.!]*\s*$/i;

export function sign(id, secret) {
  return crypto.createHmac("sha256", secret || "dev").update(id).digest("hex").slice(0, 24);
}

export function unsubUrl(lead, secret) {
  return `${SITE}/.netlify/functions/sdr-unsubscribe?id=${encodeURIComponent(lead.id)}&sig=${sign(lead.id, secret)}`;
}

// ---------- building a lead from a Netlify form submission ----------
export function leadFromSubmission(payload, now = new Date()) {
  const d = payload.data || payload;
  const phone = toE164(d.phone);
  const name = (String(d.name || "").trim() || "there").replace(/\s+/g, " ")
    .split(" ").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
  const first = name.split(/\s+/)[0].replace(/^./, (c) => c.toUpperCase());
  const state = String(d.state || "").trim();
  const answers = {
    marital: d["marital-status"], children: d["has-children"], ownsHome: d["owns-home"],
  };
  const consentSms = !!d["sms-call-consent"];
  const source = d.source || "meta-ad";
  const summary = [
    `Source: ${source}`, `State: ${state}`, `Married: ${answers.marital}`,
    `Children: ${answers.children}`, `Homeowner: ${answers.ownsHome}`,
    `SMS consent: ${consentSms ? "yes" : "NO"}`,
  ].join(" | ");
  return {
    id: payload.id || `lead_${now.getTime()}_${(phone || "").slice(-4)}`,
    createdAt: now.toISOString(),
    name, first, phone, email: String(d.email || "").trim() || null, state,
    tz: STATE_TZ[state] || OPS_TZ, answers, consentSms, source, summary,
    status: "active", stopReason: null, optOut: false, emailOptOut: false,
    sent: {}, t1cAt: null, bigin: {}, log: [],
  };
}

// ---------- helpers ----------
function log(lead, msg, now) { lead.log.push(`${now.toISOString()} ${msg}`); }

export function stop(lead, reason, now) {
  if (lead.status !== "active") return false;
  lead.status = "stopped"; lead.stopReason = reason;
  log(lead, `stopped: ${reason}`, now);
  return true;
}

function connected(calls) {
  return calls.some((c) => c.outcome === "connected" || (c.duration || 0) >= CONNECTED_CALL_SECONDS);
}
function outboundAttempts(calls) {
  return calls.filter((c) => c.direction === "outgoing" || c.direction === "outbound");
}

const MIN_TEXT_GAP_H = 18; // never two cadence texts closer than this

function lastTextAt(lead) {
  const times = Object.entries(lead.sent)
    .filter(([k, v]) => k.startsWith("t") && k !== "t1" && v?.at && !v.skipped)
    .map(([, v]) => new Date(v.at).getTime());
  return times.length ? Math.max(...times) : 0;
}

function textAllowed(lead, now) {
  const p = localParts(now, lead.tz);
  return inTextWindow(now, lead.tz, TEXT_START_HOUR, TEXT_END_HOUR) && p.weekday !== "Sun"
    && now.getTime() - lastTextAt(lead) >= MIN_TEXT_GAP_H * 3600_000;
}

// Due time for a day step, pushed off Sunday for texts/calls.
function stepDue(lead, step) {
  const created = new Date(lead.createdAt);
  const hour = step.kind === "callText" ? step.fallbackHour : step.hour;
  let due = dayAt(created, step.day, hour, 0, lead.tz);
  if (step.kind !== "email" && localParts(due, lead.tz).weekday === "Sun") due = dayAt(due, 1, hour, 0, lead.tz);
  return due;
}
function stepDayStart(lead, step) {
  const due = stepDue(lead, step);
  return dayAt(due, 0, 0, 0, lead.tz);
}

// ---------- sending ----------
async function sendText(ctx, lead, id, now) {
  const content = TEXTS[id](lead);
  if (!lead.consentSms || lead.optOut || !lead.phone) {
    lead.sent[id] = { at: now.toISOString(), skipped: "no SMS consent / opted out / no phone" };
    log(lead, `${id} skipped (no consent or opted out)`, now);
    return;
  }
  if (!ctx.live(lead)) {
    lead.sent[id] = { at: now.toISOString(), dryRun: true };
    log(lead, `${id} DRY RUN (SDR_ENABLED off or not a test number): ${content}`, now);
    return;
  }
  const r = await ctx.svc.quoSend(lead.phone, content);
  lead.sent[id] = { at: now.toISOString(), ok: r.ok, status: r.status };
  log(lead, `${id} text ${r.ok ? "sent" : "FAILED " + (r.status || r.error)}`, now);
  if (r.ok) {
    await ctx.svc.biginNote(lead, `Auto text ${id.toUpperCase()}`, content);
    if (id.startsWith("t1")) await ctx.svc.biginSetStage?.(lead, ctx.stageTexted || "Needs Analysis");
  }
}

async function sendDripEmail(ctx, lead, id, now) {
  if (!lead.email || lead.emailOptOut) {
    lead.sent[id] = { at: now.toISOString(), skipped: "no email / unsubscribed" };
    return;
  }
  const url = unsubUrl(lead, ctx.secret);
  const parts = emailParts(id, lead, url);
  if (!ctx.live(lead)) {
    lead.sent[id] = { at: now.toISOString(), dryRun: true };
    log(lead, `${id} email DRY RUN: ${parts.subject}`, now);
    return;
  }
  const r = await ctx.svc.sendEmail({ to: lead.email, ...parts, unsubUrl: url });
  lead.sent[id] = { at: now.toISOString(), ok: r.ok, status: r.status };
  log(lead, `${id} email ${r.ok ? "sent" : "FAILED"}: ${parts.subject}`, now);
  if (r.ok) await ctx.svc.biginNote(lead, `Drip email ${id.toUpperCase()}`, parts.subject);
}

// ---------- the per-lead state machine (called every tick) ----------
export async function processLead(ctx, lead, now) {
  if (lead.status !== "active") return lead;
  const created = new Date(lead.createdAt);

  if (await ctx.svc.biginMovedPastNew(lead)) { stop(lead, "moved past New in Bigin", now); return lead; }

  // ---- Step 1: the 7-minute trigger ----
  if (!lead.sent.t1) {
    const due = new Date(created.getTime() + FIRST_TEXT_DELAY_MIN * MIN);
    if (now < due) return lead;
    if (!lead.t1cAt && !inTextWindow(due, lead.tz, TEXT_START_HOUR, TEXT_END_HOUR)) {
      lead.t1cAt = nextLocal(due, 8, 30, lead.tz).toISOString();
      log(lead, `after hours: first text held until ${lead.t1cAt}`, now);
    }
    if (lead.t1cAt && now < new Date(lead.t1cAt)) return lead;
    const calls = await ctx.svc.quoCalls(lead.phone, created);
    if (connected(calls)) { lead.sent.t1 = { at: now.toISOString(), skipped: "connected" }; stop(lead, "call connected", now); return lead; }
    const id = outboundAttempts(calls).length ? "t1a" : lead.t1cAt ? "t1c" : "t1b";
    await sendText(ctx, lead, id, now);
    lead.sent.t1 = { at: now.toISOString(), as: id };
    return lead;
  }

  // ---- Day steps, strictly in order ----
  const step = STEPS.find((s) => !lead.sent[s.id]);
  if (!step) { lead.status = "done"; log(lead, "cadence complete", now); return lead; }

  if (step.kind === "email") {
    if (now >= stepDue(lead, step)) await sendDripEmail(ctx, lead, step.id, now);
    if (step.id === "e5" && lead.sent.e5) { lead.status = "done"; log(lead, "cadence complete (nurture)", now); }
    return lead;
  }

  if (step.kind === "text") {
    if (now >= stepDue(lead, step) && textAllowed(lead, now)) await sendText(ctx, lead, step.id, now);
    return lead;
  }

  // callText: text after a missed call that day, or at the fallback hour.
  const dayStart = stepDayStart(lead, step);
  if (now < dayStart) return lead;
  const calls = await ctx.svc.quoCalls(lead.phone, dayStart);
  if (connected(calls)) { stop(lead, `call connected (${step.id} day)`, now); return lead; }
  const missedAWhileAgo = outboundAttempts(calls).some((c) => now - new Date(c.completedAt || c.createdAt) >= 2 * MIN);
  if ((missedAWhileAgo || now >= stepDue(lead, step)) && textAllowed(lead, now)) {
    await sendText(ctx, lead, step.id, now);
  }
  return lead;
}

// ---------- 9am Mountain call reminders ----------
export function callReminderLeads(leads, now) {
  const today = localParts(now, OPS_TZ).ymd;
  const due = [];
  for (const lead of leads) {
    if (lead.status !== "active") continue;
    for (const step of STEPS.filter((s) => s.kind === "callText")) {
      if (lead.sent[step.id]) continue;
      if (localParts(stepDue(lead, step), OPS_TZ).ymd === today) due.push({ lead, step });
    }
  }
  return due;
}

export function reminderText(due) {
  const lines = due.map(({ lead, step }) =>
    `• ${lead.name} ${lead.phone} (${lead.state}) – ${step.id === "t5" ? "day 5 last call" : "day 2 call, no voicemail"}`);
  return `Guided Trust call list today (${due.length}):\n${lines.join("\n")}\nTexts go out automatically after a missed call, or by 2pm their time.`;
}

// ---------- inbound events from Quo ----------
export function handleInbound(lead, text, now) {
  if (STOP_WORDS.test(text || "")) {
    lead.optOut = true; lead.emailOptOut = true;
    stop(lead, "opted out (STOP)", now);
    return "optout";
  }
  stop(lead, "replied by text", now);
  return "replied";
}

export function newLeadAlert(lead) {
  return `NEW Facebook lead – call now (7-min text auto-sends):\n${lead.name} ${lead.phone}\n${lead.state} · married: ${lead.answers.marital} · kids: ${lead.answers.children} · home: ${lead.answers.ownsHome}\nSMS consent: ${lead.consentSms ? "yes" : "NO – call only"}\nAd: ${lead.source}`;
}
