// Time helpers. The server clock on Cloudflare is UTC; patients live in their own state's time zone.
// Every time a person sees is formatted in the patient's state time zone, never in the server's.

const QUARTER_HOUR_MS = 15 * 60 * 1000;

/** The clinician's next opening: now + offset, rounded up to the next quarter hour. */
export function nextOpening(now: Date, offsetMinutes: number): Date {
  const t = now.getTime() + offsetMinutes * 60 * 1000;
  return new Date(Math.ceil(t / QUARTER_HOUR_MS) * QUARTER_HOUR_MS);
}

function localDateKey(d: Date, timeZone: string): string {
  // en-CA gives YYYY-MM-DD
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

/** "Today 3:45 PM EST", "Tomorrow 9:00 AM EST" or "Mon, Nov 30, 9:00 AM EST", in the given time zone. */
export function formatLocal(when: Date, now: Date, timeZone: string): string {
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(when);
  const whenKey = localDateKey(when, timeZone);
  if (whenKey === localDateKey(now, timeZone)) return `Today ${time}`;
  const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  if (whenKey === localDateKey(tomorrow, timeZone)) return `Tomorrow ${time}`;
  const day = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", month: "short", day: "numeric" }).format(when);
  return `${day}, ${time}`;
}

/** Day-level phrase in the given time zone: "today", "tomorrow" or "Mon, Nov 30" (no clock time, so no odd hours). */
export function formatDay(when: Date, now: Date, timeZone: string): string {
  const whenKey = localDateKey(when, timeZone);
  if (whenKey === localDateKey(now, timeZone)) return "today";
  const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  if (whenKey === localDateKey(tomorrow, timeZone)) return "tomorrow";
  return new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", month: "short", day: "numeric" }).format(when);
}
