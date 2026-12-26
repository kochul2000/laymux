/**
 * Pace: how far through a billing window we are, versus how much of the quota
 * has been used.
 *
 * The backend carries reset times verbatim (`7pm (Asia/Seoul)`,
 * `Mar 6, 12pm (Asia/Seoul)`, `Jan 1, 2027, 12pm (Asia/Seoul) · day 2 of 7`,
 * Grok's `August 20, 16:13` / `Mon 9am`) and never interprets them. Turning one
 * into an elapsed fraction needs local-calendar reasoning, so that lives here —
 * one implementation, on the side that already has a calendar (ADR-0102).
 *
 * Every shape is read from the start of the text and stops at the time. What
 * follows — the zone, the progress Claude Code appends after a `·` — is not part
 * of the instant and is left unread.
 */

/** Length of a Claude session window. */
export const SESSION_WINDOW_HOURS = 5;
/** Length of a weekly window. */
export const WEEK_WINDOW_DAYS = 7;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** `7pm`, `11:59am` — hour, optional minute, meridiem. */
const TIME_ONLY = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i;
/**
 * `Mar 6, 11:59am` — month name, day, then the same time shape. The date may
 * name its year, as Claude Code did for a reset in the next calendar year:
 * `Jan 1, 2027, 12pm`.
 */
const DATE_TIME =
  /^([A-Za-z]{3,})\s+(\d{1,2}),?\s+(?:(\d{4}),?\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i;
/**
 * `August 20, 16:13` / `May 29, 00:00` — Grok's 24-hour dated reset. The year
 * is optional here too, so both dated shapes read a date the same way.
 */
const DATE_TIME_24 = /^([A-Za-z]{3,})\s+(\d{1,2}),?\s+(?:(\d{4}),?\s+)?(\d{1,2}):(\d{2})\b/;
/** `Mon 9am` — Grok's weekday reset. Next occurrence of that weekday. */
const WEEKDAY_TIME = /^(sun|mon|tue|wed|thu|fri|sat)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i;

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

function to24Hour(hour: number, meridiem: string): number {
  const lower = meridiem.toLowerCase();
  if (lower === "pm") return hour === 12 ? 12 : hour + 12;
  return hour === 12 ? 0 : hour;
}

/**
 * Resolve a reset string to the next instant it names.
 *
 * Time-only strings roll forward to the next occurrence. A dated string that
 * names its year is taken as written. One without assumes the current year,
 * rolling to next year only when the result would be more than one window in the
 * past — a Dec/Jan boundary otherwise reads as 11 months ago.
 */
export function resolveResetInstant(
  reset: string,
  windowMs: number,
  now: Date = new Date(),
): Date | null {
  const trimmed = reset.trim();

  const dated = DATE_TIME.exec(trimmed);
  if (dated) {
    const monthIndex = MONTHS.indexOf(dated[1].slice(0, 3).toLowerCase());
    if (monthIndex < 0) return null;
    const day = Number(dated[2]);
    const hour = to24Hour(Number(dated[4]), dated[6]);
    const minute = dated[5] ? Number(dated[5]) : 0;
    return datedCandidate(now, windowMs, namedYear(dated[3]), monthIndex, day, hour, minute);
  }

  const dated24 = DATE_TIME_24.exec(trimmed);
  if (dated24) {
    const monthIndex = MONTHS.indexOf(dated24[1].slice(0, 3).toLowerCase());
    if (monthIndex < 0) return null;
    const day = Number(dated24[2]);
    const hour = Number(dated24[4]);
    const minute = Number(dated24[5]);
    if (hour > 23 || minute > 59) return null;
    return datedCandidate(now, windowMs, namedYear(dated24[3]), monthIndex, day, hour, minute);
  }

  const weekday = WEEKDAY_TIME.exec(trimmed);
  if (weekday) {
    const targetDow = WEEKDAYS.indexOf(weekday[1].slice(0, 3).toLowerCase());
    if (targetDow < 0) return null;
    const hour = to24Hour(Number(weekday[2]), weekday[4]);
    const minute = weekday[3] ? Number(weekday[3]) : 0;
    const candidate = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      hour,
      minute,
      0,
      0,
    );
    const deltaDays = (targetDow - candidate.getDay() + 7) % 7;
    candidate.setDate(candidate.getDate() + deltaDays);
    if (candidate.getTime() <= now.getTime()) {
      candidate.setDate(candidate.getDate() + 7);
    }
    return candidate;
  }

  const timed = TIME_ONLY.exec(trimmed);
  if (!timed) return null;
  const hour = to24Hour(Number(timed[1]), timed[3]);
  const minute = timed[2] ? Number(timed[2]) : 0;
  const candidate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 0, 0);
  if (candidate.getTime() <= now.getTime()) {
    candidate.setDate(candidate.getDate() + 1);
  }
  return candidate;
}

/** The year a dated reset names, or `null` when it leaves the year out. */
function namedYear(digits: string | undefined): number | null {
  return digits ? Number(digits) : null;
}

function datedCandidate(
  now: Date,
  windowMs: number,
  year: number | null,
  monthIndex: number,
  day: number,
  hour: number,
  minute: number,
): Date {
  if (year != null) return new Date(year, monthIndex, day, hour, minute, 0, 0);
  const candidate = new Date(now.getFullYear(), monthIndex, day, hour, minute, 0, 0);
  if (candidate.getTime() < now.getTime() - windowMs) {
    candidate.setFullYear(now.getFullYear() + 1);
  }
  return candidate;
}

/**
 * Percentage of a window that has elapsed, or `null` when the reset text could
 * not be read.
 *
 * A window is defined backwards from its reset instant, which is the only anchor
 * Claude Code gives us.
 */
export function elapsedPercent(
  reset: string | null | undefined,
  windowMs: number,
  now: Date = new Date(),
): number | null {
  if (!reset) return null;
  const resetAt = resolveResetInstant(reset, windowMs, now);
  if (!resetAt) return null;
  const startedAt = resetAt.getTime() - windowMs;
  const elapsed = ((now.getTime() - startedAt) / windowMs) * 100;
  if (!Number.isFinite(elapsed)) return null;
  return Math.max(0, Math.min(100, Math.round(elapsed)));
}

export const SESSION_WINDOW_MS = SESSION_WINDOW_HOURS * 60 * 60 * 1000;
export const WEEK_WINDOW_MS = WEEK_WINDOW_DAYS * 24 * 60 * 60 * 1000;

/** Elapsed percentage of the 5-hour session window. */
export function sessionElapsedPercent(
  reset: string | null | undefined,
  now: Date = new Date(),
): number | null {
  return elapsedPercent(reset, SESSION_WINDOW_MS, now);
}

/** Elapsed percentage of the 7-day weekly window. */
export function weekElapsedPercent(
  reset: string | null | undefined,
  now: Date = new Date(),
): number | null {
  return elapsedPercent(reset, WEEK_WINDOW_MS, now);
}

/** How usage compares to elapsed time. */
export type PaceVerdict = "ahead" | "onTrack" | "behind" | "unknown";

/** Percentage points of slack before usage counts as running hot. */
export const PACE_TOLERANCE_POINTS = 5;

/**
 * Compare quota used against window elapsed.
 *
 * `ahead` means burning faster than the clock — the state worth warning about.
 * `behind` means under-using. Both need both numbers, so a missing one is
 * `unknown` rather than an optimistic default.
 */
export function paceVerdict(
  usedPercent: number | null | undefined,
  elapsed: number | null | undefined,
): PaceVerdict {
  if (usedPercent == null || elapsed == null) return "unknown";
  const delta = usedPercent - elapsed;
  if (delta > PACE_TOLERANCE_POINTS) return "ahead";
  if (delta < -PACE_TOLERANCE_POINTS) return "behind";
  return "onTrack";
}

/** Human-readable time remaining until a reset, e.g. `2h 14m`. */
export function formatTimeUntil(
  reset: string | null | undefined,
  windowMs: number,
  now: Date = new Date(),
): string | null {
  if (!reset) return null;
  const resetAt = resolveResetInstant(reset, windowMs, now);
  if (!resetAt) return null;
  const remainingMs = resetAt.getTime() - now.getTime();
  if (remainingMs <= 0) return null;
  const totalMinutes = Math.floor(remainingMs / 60000);
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}
