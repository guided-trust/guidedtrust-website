// Guided Trust SDR agent: cadence settings and message templates.
// Wording mirrors the "SDR Lead Cadence (Facebook leads)" doc. Change both together.
//
// Secrets are NEVER stored in this file (the repo is public). They come from
// Netlify environment variables:
//   SDR_ENABLED          "true" to send anything to leads (kill switch; default off)
//   SDR_TEST_NUMBERS     optional comma list of E.164 numbers; when set, lead texts
//                        go ONLY to leads whose phone is on this list (dry-run otherwise)
//   QUO_API_KEY          Quo (OpenPhone) API key
//   QUO_FROM_NUMBER      Quo number to send from (default +13852933313)
//   QUO_PHONE_NUMBER_ID  Quo inbox id for that number (default PNGdRRJdy5)
//   ALERT_PHONES         comma list of Clay's and Jeff's cells, E.164
//   ALERT_EMAILS         comma list of emails for alerts (default hello@guidedtrustco.com)
//   RESEND_API_KEY       Resend key for drip emails
//   EMAIL_FROM           e.g. "Clay & Jeff at Guided Trust <hello@guidedtrustco.com>"
//   BIGIN_CLIENT_ID / BIGIN_CLIENT_SECRET / BIGIN_REFRESH_TOKEN   Zoho self-client
//   BIGIN_ACCOUNTS_URL   default https://accounts.zoho.com
//   BIGIN_API_URL        default https://www.zohoapis.com/bigin/v2
//   BIGIN_PIPELINE_ID    default 7535618000000091023 (Sales Pipeline layout)
//   BIGIN_SUB_PIPELINE   default "Sales Pipeline Standard"
//   BIGIN_STAGE_NEW      API value for new leads, default "Qualification" (Not Yet Contacted)
//   BIGIN_STAGE_TEXTED   default "Needs Analysis" (Texted / Awaiting Reply)
//   SDR_SECRET           random string; protects webhook + unsubscribe links
//   CALENDLY_TOKEN       Calendly personal access token (scope scheduled_events:read).
//                        Turns on morning-of reminders and no-show / cancel re-entry.

export const CALENDLY = "https://calendly.com/clay-guidedtrustco/30min";
export const SITE = "https://guidedtrustco.com";
export const OPS_TZ = "America/Denver";

// Quiet hours for texts, in the LEAD's local time.
export const TEXT_START_HOUR = 8;   // 8:00 am
export const TEXT_END_HOUR = 20;    // 8:00 pm
export const FIRST_TEXT_DELAY_MIN = 7;
// Quo marks an outgoing call that reaches VOICEMAIL as "answered", and a greeting
// plus a message easily runs past a minute. So only a call this long counts as a
// real conversation. Shorter answered calls are treated as voicemail.
export const CONNECTED_CALL_SECONDS = 150;
// Answered calls between these two lengths could be either; the team gets a text
// so they can reply "TALKED 1234" if they actually spoke.
export const AMBIGUOUS_CALL_SECONDS = 40;
// Follow-up text after a missed / voicemail call (must be under 7 minutes).
export const POST_CALL_TEXT_DELAY_MIN = 3;
// Calendly: how long after the start time we decide it was a no-show.
export const NOSHOW_GRACE_MIN = 20;
// Morning-of reminder, lead's local time.
export const REMINDER_HOUR = 8;
export const CALL_FROM_DISPLAY = "(385) 293-3313";

export const TEXTS = {
  t1a: (l) => `Hi ${l.first}, it's Clay & Jeff with Guided Trust. Got your request about a living trust and just tried calling you. When's a good time for a quick 5-minute call, today or tomorrow? Reply STOP to opt out.`,
  t1b: (l) => `Hi ${l.first}, it's Clay & Jeff with Guided Trust. Got your request about a living trust. One of us will call you shortly. If it's easier, grab a time for your free 15-minute call here: ${CALENDLY} Reply STOP to opt out.`,
  t1c: (l) => `Morning ${l.first}, it's Clay & Jeff with Guided Trust. Got your request about a living trust last night. We'll give you a call this morning, or you can pick a time here: ${CALENDLY} Reply STOP to opt out.`,
  t2: (l) => `Hi ${l.first}, Clay & Jeff with Guided Trust again. Just tried you about your estate plan. Would this afternoon or tomorrow morning work better for a quick call?`,
  t3: (l) => `Hi ${l.first}, Clay & Jeff with Guided Trust. Still thinking about your trust? It's one phone call and we handle the paperwork, including your first deed. Grab 15 minutes whenever it works: ${CALENDLY}`,
  // After a missed or voicemail call on a day with no scheduled text.
  tpc: (l) => `Hi ${l.first}, it's Clay & Jeff with Guided Trust. Just tried calling you about your estate plan. When's a good time for a quick 5-minute call?`,
  // Calendly: morning-of reminder, sent from the same number we call from.
  rm: (l) => `${l.booking.greeting} ${l.first}! It's Clay & Jeff with Guided Trust. Reminder: we'll call you today at ${l.booking.when} for your free 15-minute call. We'll call from this number, ${CALL_FROM_DISPLAY}, so save it so you know it's us. Need a new time? ${l.booking.rescheduleUrl || CALENDLY}`,
  // Calendly no-show: they go back into the cadence starting with this.
  tns: (l) => `Hi ${l.first}, it's Clay & Jeff with Guided Trust. We called at ${l.booking?.when || "your scheduled time"} for your free call but couldn't reach you. No problem! Reply with a better time and we'll call you then, or grab a new spot here: ${CALENDLY}`,
  // Calendly cancellation (not a reschedule).
  tcx: (l) => `Hi ${l.first}, it's Clay & Jeff with Guided Trust. Saw your call got canceled, no problem. Want to find a better time? Reply here, or pick one: ${CALENDLY}`,
  t5: (l) => `Hi ${l.first}, Clay & Jeff with Guided Trust. We've reached out a few times and don't want to keep bugging you, so we'll close out our follow-ups. If you still want to get your plan done, just reply YES.`,
};

// Day-based steps after day 1. day = calendar days after the lead's local start day.
// kind "callText": call reminder goes to Clay & Jeff at 9am Mountain; the text goes
// after a missed call that day, or at fallbackHour local time if no call is logged.
export const STEPS = [
  { id: "t2", day: 1, kind: "callText", fallbackHour: 14 },
  { id: "t3", day: 2, kind: "text", hour: 10 },
  { id: "t5", day: 4, kind: "callText", fallbackHour: 14 },
  { id: "e1", day: 5, kind: "email", hour: 9 },
  { id: "e2", day: 8, kind: "email", hour: 9 },
  { id: "e3", day: 12, kind: "email", hour: 9 },
  { id: "e4", day: 17, kind: "email", hour: 9 },
  { id: "e5", day: 24, kind: "email", hour: 9 },
];

const FOOTER_TEXT = (unsub) => `\n\nBook a free 15-minute call: ${CALENDLY}\n\nGuided Trust · 78 N. Main St., Unit 104, Pleasant Grove, UT 84062\nGuided Trust is a document preparation service, not a law firm, and doesn't give legal advice.\nUnsubscribe: ${unsub}`;

export const EMAILS = {
  e1: {
    subject: "Your estate plan, whenever you're ready",
    body: (l) => `Hi ${l.first},\n\nWe tried to catch you by phone and text this week, and we know life gets busy, so here's everything in one place for whenever you're ready.\n\nFor $1,195 ($1,295 for couples), we build your whole plan with you on one phone call: a revocable living trust, pour-over will, financial and medical powers of attorney, an advance health care directive, and your first deed, prepared for you. Then we ship a printed, bound binder with signing instructions. The documents are attorney-approved, and pay over time is available.\n\nIt starts with a free 15-minute call to see if we're a fit: ${CALENDLY}\n\nClay & Jeff`,
  },
  e2: {
    subject: "The step most living trusts miss",
    body: (l) => `Hi ${l.first},\n\nHere's something most people don't hear until it's too late: a living trust only covers what's actually in it. If your house never gets deeded into the trust, it can still end up in probate, even with a signed trust sitting in a drawer.\n\nThat's why every Guided Trust plan includes your first deed. We prepare it for you, so your trust isn't empty on day one.\n\nIf you'd like to see how it works for your situation, grab 15 minutes here: ${CALENDLY}\n\nClay & Jeff`,
  },
  e3: {
    subject: "What probate can look like for your family",
    body: (l) => `Hi ${l.first},\n\nIf you've ever settled a parent's estate, you know it isn't quick. A typical probate takes 9 to 12 months, and timelines vary by state and estate. During that time your family often can't sell the house or settle things.\n\nA funded living trust lets the person you choose handle what's in the trust without probate court. That's the whole point of doing this now, while it's easy.\n\nWe'd be glad to walk you through it: ${CALENDLY}\n\nClay & Jeff`,
  },
  e4: {
    subject: "Attorney, DIY or us: an honest comparison",
    body: (l) => `Hi ${l.first},\n\nThere are really three ways to get a living trust:\n\n1. Hire an attorney. Often $2,200-$4,000 or more, and you get legal advice.\n2. Buy a DIY kit. About $399-$649, but you fill it out alone, and the deed for your house is usually up to you.\n3. Guided Trust. $1,195 flat ($1,295 for couples). A real person builds your plan with you on one call, using attorney-approved documents, and we prepare your first deed.\n\nIf your situation needs a lawyer, we'll tell you. If it doesn't, we're the middle option most people didn't know existed.\n\n${CALENDLY}\n\nClay & Jeff`,
  },
  e5: {
    subject: "Should we close your file?",
    body: (l) => `Hi ${l.first},\n\nWe haven't heard back, so we're guessing the timing isn't right, and that's completely fine. We'll stop reaching out after this one.\n\nIf getting your plan done is still on your list, just reply to this email or book a time here, and we'll pick right back up: ${CALENDLY}\n\nWishing you and your family a great holiday season,\nClay & Jeff`,
  },
};

export function emailParts(id, lead, unsubUrl) {
  const e = EMAILS[id];
  const text = e.body(lead) + FOOTER_TEXT(unsubUrl);
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const linkify = (s) => s.replace(/(https:\/\/[^\s]+)/g, '<a href="$1">$1</a>');
  const html = `<div style="font-family:Georgia,serif;font-size:16px;line-height:1.55;color:#16233F;max-width:560px">${text
    .split("\n\n").map((p) => `<p>${linkify(esc(p)).replace(/\n/g, "<br>")}</p>`).join("")}</div>`;
  return { subject: e.subject, text, html };
}

// Primary time zone by state (good enough for quiet hours; split states use the
// zone most of their population is in).
export const STATE_TZ = {
  Alabama: "America/Chicago", Alaska: "America/Anchorage", Arizona: "America/Phoenix", Arkansas: "America/Chicago",
  California: "America/Los_Angeles", Colorado: "America/Denver", Connecticut: "America/New_York", Delaware: "America/New_York",
  "District of Columbia": "America/New_York", Florida: "America/New_York", Georgia: "America/New_York", Hawaii: "Pacific/Honolulu",
  Idaho: "America/Boise", Illinois: "America/Chicago", Indiana: "America/Indiana/Indianapolis", Iowa: "America/Chicago",
  Kansas: "America/Chicago", Kentucky: "America/New_York", Louisiana: "America/Chicago", Maine: "America/New_York",
  Michigan: "America/Detroit", Minnesota: "America/Chicago", Mississippi: "America/Chicago", Missouri: "America/Chicago",
  Montana: "America/Denver", Nebraska: "America/Chicago", Nevada: "America/Los_Angeles", "New Hampshire": "America/New_York",
  "New Jersey": "America/New_York", "New Mexico": "America/Denver", "New York": "America/New_York", "North Carolina": "America/New_York",
  "North Dakota": "America/Chicago", Oklahoma: "America/Chicago", Oregon: "America/Los_Angeles", Pennsylvania: "America/New_York",
  "Rhode Island": "America/New_York", "South Carolina": "America/New_York", "South Dakota": "America/Chicago", Tennessee: "America/Chicago",
  Texas: "America/Chicago", Utah: "America/Denver", Vermont: "America/New_York", Virginia: "America/New_York",
  Washington: "America/Los_Angeles", "West Virginia": "America/New_York", Wisconsin: "America/Chicago", Wyoming: "America/Denver",
};

export const OPT_OUT_TAG = "Opt Out - Do Not Contact";

export const BLOCKED_STATES = ["Maryland", "Massachusetts", "Ohio"];
