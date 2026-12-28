// The SDR cadence engine. Pure logic over a store + service clients, so it can be
// tested without Netlify, Quo, Bigin or Resend.

import {
  TEXTS, STEPS, STATE_TZ, OPS_TZ, TEXT_START_HOUR, TEXT_END_HOUR,
  FIRST_TEXT_DELAY_MIN, CONNECTED_CALL_SECONDS, AMBIGUOUS_CALL_SECONDS,
  POST_CALL_TEXT_DELAY_MIN, NOSHOW_GRACE_MIN, REMINDER_HOUR, SITE, emailParts,
} from "./config.mjs";
import { localParts, dayAt, inTextWindow, nextLocal } from "./time.mjs";
export { localParts };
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

// A real conversation. NOT Quo's "answered"/"connected" flag: Quo sets that when
// voicemail picks up, which used to stop the cadence after every voicemail.
export function isConversation(c) {
  return (c.duration || 0) >= CONNECTED_CALL_SECONDS || c.team === "talked";
}
function connected(calls) { return calls.some(isConversation); }

// Calls polled from Quo + calls recorded by the Quo webhook (covers every line).
async function callsSince(ctx, lead, since) {
  const polled = lead.phone ? await ctx.svc.quoCalls(lead.phone, since) : [];
  const recorded = (lead.calls || []).filter((c) => new Date(c.completedAt || c.createdAt) >= since);
  return polled.concat(recorded);
}
const anchor = (lead) => new Date(lead.cadenceStart || lead.createdAt);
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
  const created = anchor(lead);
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
async function sendText(ctx, lead, id, now, key = id) {
  const content = TEXTS[id](lead);
  if (!lead.consentSms || lead.optOut || !lead.phone) {
    lead.sent[key] = { at: now.toISOString(), skipped: "no SMS consent / opted out / no phone" };
    log(lead, `${id} skipped (no consent or opted out)`, now);
    return false;
  }
  if (!ctx.live(lead)) {
    lead.sent[key] = { at: now.toISOString(), dryRun: true, as: id };
    log(lead, `${id} DRY RUN (SDR_ENABLED off or not a test number): ${content}`, now);
    return true;
  }
  const r = await ctx.svc.quoSend(lead.phone, content);
  lead.sent[key] = { at: now.toISOString(), ok: r.ok, status: r.status, as: id };
  log(lead, `${id} text ${r.ok ? "sent" : "FAILED " + (r.status || r.error)}`, now);
  if (r.ok) {
    await ctx.svc.biginNote(lead, `Auto text ${id.toUpperCase()}`, content);
    if (id.startsWith("t1")) await ctx.svc.biginSetStage?.(lead, ctx.stageTexted || "Needs Analysis");
  }
  return r.ok;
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

// Stops the cadence if Clay or Jeff moved the deal along in Bigin. Checked right
// before anything is sent, and for every lead on the ticks where ctx.checkStages
// isn't false (every 5 minutes), instead of asking Bigin about every lead every minute.
async function movedInBigin(ctx, lead, now) {
  if (!(await ctx.svc.biginMovedPastNew(lead))) return false;
  stop(lead, "moved past New in Bigin", now);
  return true;
}

// ---------- the per-lead state machine (called every tick) ----------
export async function processLead(ctx, lead, now) {
  if (lead.status === "booked") return processBooked(ctx, lead, now);
  if (lead.status !== "active") return lead;
  const created = anchor(lead);

  const checked = ctx.checkStages !== false;
  if (checked && (await movedInBigin(ctx, lead, now))) return lead;
  const moved = async () => !checked && movedInBigin(ctx, lead, now); // last look before a send

  // ---- A missed / voicemail call just happened: text within POST_CALL_TEXT_DELAY_MIN ----
  if (lead.pendingCall) {
    const callEnd = new Date(lead.pendingCall.at);
    if (now - callEnd < POST_CALL_TEXT_DELAY_MIN * MIN) return lead; // give them a moment to call back
    delete lead.pendingCall;
    const p = localParts(now, lead.tz);
    const inWindow = inTextWindow(now, lead.tz, TEXT_START_HOUR, TEXT_END_HOUR) && p.weekday !== "Sun";
    if (!inWindow) {
      log(lead, "missed call outside texting hours: no post-call text", now);
    } else if (!lead.sent.t1) {
      if (await moved()) return lead;
      await sendText(ctx, lead, lead.firstText || "t1a", now, "t1");
      lead.sent.t1.as = lead.firstText || "t1a";
      return lead;
    } else {
      const step = STEPS.find((s) => !lead.sent[s.id]);
      const lastAny = Math.max(lastTextAt(lead), new Date(lead.sent.t1?.at || 0).getTime());
      if (now.getTime() - lastAny < 5 * MIN) {
        log(lead, "missed call, but we texted under 5 min ago: no post-call text", now);
      } else if (step && step.kind === "callText" && now >= stepDayStart(lead, step)) {
        if (await moved()) return lead;
        await sendText(ctx, lead, step.id, now);
        return lead;
      } else if (!lead.sent[`tpc_${p.ymd}`]) {
        if (await moved()) return lead;
        await sendText(ctx, lead, "tpc", now, `tpc_${p.ymd}`);
        return lead;
      }
    }
  }

  // ---- Step 1: the 7-minute trigger (or the no-show / cancel text on re-entry) ----
  if (!lead.sent.t1) {
    const delay = lead.firstText && lead.firstText !== "t1a" ? 0 : FIRST_TEXT_DELAY_MIN * MIN;
    const due = new Date(created.getTime() + delay);
    if (now < due) return lead;
    if (!lead.t1cAt && !inTextWindow(due, lead.tz, TEXT_START_HOUR, TEXT_END_HOUR)) {
      lead.t1cAt = nextLocal(due, 8, 30, lead.tz).toISOString();
      log(lead, `after hours: first text held until ${lead.t1cAt}`, now);
    }
    if (lead.t1cAt && now < new Date(lead.t1cAt)) return lead;
    const calls = await callsSince(ctx, lead, created);
    if (connected(calls)) { lead.sent.t1 = { at: now.toISOString(), skipped: "connected" }; stop(lead, "call connected", now); return lead; }
    if (await moved()) return lead;
    const id = lead.firstText || (outboundAttempts(calls).length ? "t1a" : lead.t1cAt ? "t1c" : "t1b");
    await sendText(ctx, lead, id, now, "t1");
    lead.sent.t1 = { ...(lead.sent.t1 || {}), at: now.toISOString(), as: id };
    return lead;
  }

  // ---- Day steps, strictly in order ----
  const step = STEPS.find((s) => !lead.sent[s.id]);
  if (!step) { lead.status = "done"; log(lead, "cadence complete", now); return lead; }

  if (step.kind === "email") {
    if (now >= stepDue(lead, step)) {
      if (await moved()) return lead;
      await sendDripEmail(ctx, lead, step.id, now);
    }
    if (step.id === "e5" && lead.sent.e5) { lead.status = "done"; log(lead, "cadence complete (nurture)", now); }
    return lead;
  }

  if (step.kind === "text") {
    if (now >= stepDue(lead, step) && textAllowed(lead, now) && !(await moved())) await sendText(ctx, lead, step.id, now);
    return lead;
  }

  // callText: text after a missed call that day, or at the fallback hour.
  const dayStart = stepDayStart(lead, step);
  if (now < dayStart) return lead;
  const calls = await callsSince(ctx, lead, dayStart);
  if (connected(calls)) { stop(lead, `call connected (${step.id} day)`, now); return lead; }
  const missedAWhileAgo = outboundAttempts(calls).some((c) => now - new Date(c.completedAt || c.createdAt) >= 2 * MIN);
  if ((missedAWhileAgo || now >= stepDue(lead, step)) && textAllowed(lead, now) && !(await moved())) {
    await sendText(ctx, lead, step.id, now);
  }
  return lead;
}

// ---------- re-entering the cadence (no-show, cancel, team command) ----------
export function reenter(lead, firstText, reason, now) {
  lead.history = (lead.history || []).concat([{ at: now.toISOString(), reason, sent: lead.sent }]).slice(-5);
  lead.status = "active"; lead.stopReason = null;
  lead.cycle = (lead.cycle || 0) + 1;
  lead.cadenceStart = now.toISOString();
  lead.sent = {}; lead.t1cAt = null; delete lead.pendingCall;
  lead.firstText = firstText; // "tns", "tcx" or null (normal 7-minute text)
  log(lead, `re-entered cadence: ${reason}`, now);
}

// ---------- Calendly bookings ----------
// Called by the Calendly sync with the lead's current booking (or null).
export function applyBooking(lead, b, now) {
  if (!b) return false;
  const cur = lead.booking;
  if (cur && cur.eventUuid === b.eventUuid) {
    // Same event: pick up cancellations and Calendly "no-show" marks.
    let changed = false;
    for (const k of ["status", "rescheduled", "noShow", "rescheduleUrl"]) if (cur[k] !== b[k]) { cur[k] = b[k]; changed = true; }
    return changed;
  }
  if (b.status !== "active") return false;           // an old canceled event we never tracked
  if (cur && !cur.outcome && new Date(cur.start) > new Date(b.start) && cur.status === "active") return false;
  if (lead.optOut) return false;
  lead.booking = { ...b, firstSeenAt: now.toISOString(), reminder: null, outcome: null };
  if (lead.status === "active" || lead.status === "stopped" || lead.status === "done" || lead.status === "booked") {
    if (lead.status !== "booked") log(lead, `booked on Calendly for ${b.start} (cadence paused)`, now);
    lead.status = "booked"; lead.stopReason = null; delete lead.pendingCall;
  }
  return true;
}

function bookingLabels(b, tz, now) {
  const start = new Date(b.start);
  const when = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(start);
  const h = localParts(now, tz).hour;
  return { when, greeting: h < 12 ? "Good morning" : "Hi" };
}

export async function processBooked(ctx, lead, now) {
  const b = lead.booking;
  if (!b) return lead;                 // booked on the thank-you page; waiting for the Calendly sync
  if (b.outcome) return lead;
  const start = new Date(b.start);

  // Canceled (not rescheduled): back into the cadence.
  if (b.status !== "active" && !b.rescheduled) {
    b.outcome = "canceled";
    reenter(lead, "tcx", "Calendly call canceled", now);
    await ctx.alert?.(`${lead.name} ${lead.phone} canceled their Calendly call. Back in the text cadence.`);
    return lead;
  }
  if (b.status !== "active") return lead; // rescheduled: the sync will attach the new event

  Object.assign(b, bookingLabels(b, lead.tz, now));

  // Morning-of reminder from the number we'll call from.
  if (!b.reminder && now < start) {
    const sameDay = localParts(now, lead.tz).ymd === localParts(start, lead.tz).ymd;
    const reminderAt = dayAt(start, 0, REMINDER_HOUR, 0, lead.tz);
    const bookedAfterReminder = new Date(b.firstSeenAt) > reminderAt;
    if (sameDay && now >= reminderAt && inTextWindow(now, lead.tz, TEXT_START_HOUR, TEXT_END_HOUR)) {
      if (bookedAfterReminder && start - now < 90 * MIN) {
        b.reminder = { at: now.toISOString(), skipped: "booked less than 90 min before the call" };
      } else {
        const tmp = {}; const saved = lead.sent; lead.sent = tmp;
        await sendText(ctx, lead, "rm", now);
        lead.sent = saved;
        b.reminder = tmp.rm || { at: now.toISOString() };
      }
    }
  }

  // Show / no-show, decided NOSHOW_GRACE_MIN after the start time.
  if (now - start < NOSHOW_GRACE_MIN * MIN) return lead;
  const calls = await callsSince(ctx, lead, new Date(start.getTime() - 15 * MIN));
  const showed = connected(calls) && !b.noShow;
  if (showed) {
    b.outcome = "showed";
    lead.status = "done"; lead.stopReason = "Calendly call happened";
    log(lead, "Calendly call happened (connected call found)", now);
    return lead;
  }
  // Only auto-text if we were tracking the booking before the call started;
  // otherwise (e.g. right after this feature shipped) let the team decide.
  if (new Date(b.firstSeenAt) > start && !b.noShow) {
    b.outcome = "team-review";
    lead.status = "stopped"; lead.stopReason = "past Calendly call, no tracked result";
    await ctx.alert?.(`Did ${lead.name} (${lead.phone}) show for their ${b.when} call? If NOT, text NOSHOW ${lead.phone.slice(-4)} to this number to restart their follow-up texts.`);
    return lead;
  }
  b.outcome = "noshow";
  reenter(lead, "tns", `Calendly no-show (${b.when})`, now);
  await ctx.alert?.(`NO-SHOW: ${lead.name} ${lead.phone} missed their ${b.when} call (no call of ${CONNECTED_CALL_SECONDS / 60}+ min found). They're back in the text cadence; a "sorry we missed you" text goes out now. If you actually talked, text TALKED ${lead.phone.slice(-4)}.`);
  return lead;
}

// ---------- calls reported by the Quo webhook ----------
// Records the call on the lead and decides what it means.
// Returns "conversation" | "missed" | "ambiguous" | "ignored".
export function recordCall(lead, call, now) {
  if (!["active", "booked"].includes(lead.status) && call.direction !== "incoming") return "ignored";
  lead.calls = (lead.calls || []).concat([call]).slice(-20);
  if (isConversation(call)) {
    if (lead.status === "active") stop(lead, `call connected (${Math.round(call.duration)}s)`, now);
    return "conversation";
  }
  if (call.direction !== "outgoing") return "ignored";
  if (lead.status === "active") lead.pendingCall = { at: call.completedAt || now.toISOString() };
  return call.answered && call.duration >= AMBIGUOUS_CALL_SECONDS ? "ambiguous" : "missed";
}

// ---------- texts from Clay / Jeff to the Quo number ----------
// "TALKED 1234" stops follow-up for the lead whose phone ends in 1234.
// "NOSHOW 1234" / "RESTART 1234" puts them back into the cadence.
export function parseTeamCommand(text) {
  const m = String(text || "").trim().match(/^(talked|done|showed|noshow|no-show|no show|restart)\s*#?\s*(\d{4})\b/i);
  if (!m) return null;
  const verb = m[1].toLowerCase().replace(/[\s-]/g, "");
  return { action: ["talked", "done", "showed"].includes(verb) ? "talked" : "restart", last4: m[2] };
}

export function applyTeamCommand(lead, cmd, now) {
  if (cmd.action === "talked") {
    if (lead.booking && !lead.booking.outcome) lead.booking.outcome = "showed";
    lead.calls = (lead.calls || []).concat([{ direction: "outgoing", team: "talked", completedAt: now.toISOString(), duration: 0 }]);
    delete lead.pendingCall;
    if (lead.status === "active" || lead.status === "booked") { lead.status = "stopped"; lead.stopReason = "team: talked to them"; }
    log(lead, "team said they talked: follow-up stopped", now);
    return `Got it: follow-up texts stopped for ${lead.name}.`;
  }
  if (lead.optOut) return `${lead.name} opted out (STOP). Not restarting.`;
  if (lead.booking) lead.booking.outcome = lead.booking.outcome || "noshow";
  reenter(lead, lead.booking ? "tns" : null, "team: restart / no-show", now);
  return `Restarted follow-up for ${lead.name}. ${lead.booking ? '"Sorry we missed you" text' : "First text"} goes out now (during texting hours).`;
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
