// Time-zone helpers built on Intl (no dependencies).

export function localParts(date, tz) {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23",
  });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  return {
    y: +p.year, m: +p.month, d: +p.day, hour: +p.hour, minute: +p.minute,
    weekday: p.weekday, // "Sun", "Mon", ...
    ymd: `${p.year}-${p.month}-${p.day}`,
  };
}

// Offset (ms) of tz at a given UTC instant: local wall time minus UTC.
function offsetMs(date, tz) {
  const p = localParts(date, tz);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.hour, p.minute);
  return asUtc - Math.floor(date.getTime() / 60000) * 60000;
}

// UTC Date for a wall-clock time (y-m-d hh:mm) in tz.
export function zonedTime(y, m, d, hour, minute, tz) {
  const guess = new Date(Date.UTC(y, m - 1, d, hour, minute));
  const off1 = offsetMs(guess, tz);
  const t = new Date(guess.getTime() - off1);
  const off2 = offsetMs(t, tz);
  return off1 === off2 ? t : new Date(guess.getTime() - off2);
}

// Local calendar day `days` after the local day of `date`, at hour:minute, in tz.
export function dayAt(date, days, hour, minute, tz) {
  const p = localParts(date, tz);
  const base = new Date(Date.UTC(p.y, p.m - 1, p.d + days));
  return zonedTime(base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate(), hour, minute, tz);
}

export function inTextWindow(date, tz, startHour, endHour) {
  const p = localParts(date, tz);
  return p.hour >= startHour && p.hour < endHour;
}

// Next moment at hour:minute local that is >= date.
export function nextLocal(date, hour, minute, tz) {
  const today = dayAt(date, 0, hour, minute, tz);
  return today >= date ? today : dayAt(date, 1, hour, minute, tz);
}
