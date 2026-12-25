import { MINUTE } from "./timing.js";

/** Minutes after local midnight, on the listed days (0 is Sunday). */
export interface QuietRange {
  startMinute: number;
  endMinute: number;
  days: number[];
}

export interface LocalTime {
  /** YYYY-MM-DD */
  day: string;
  /** 0 is Sunday */
  weekday: number;
  /** Minutes on the wall clock after midnight */
  minute: number;
}

const MINUTES_PER_DAY = 1440;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timezone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hourCycle: "h23",
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    formatters.set(timezone, formatter);
  }
  return formatter;
}

export function isTimezone(value: unknown): value is string {
  if (typeof value !== "string" || value === "") return false;
  try {
    formatterFor(value);
    return true;
  } catch {
    return false;
  }
}

export function localTime(at: number, timezone: string): LocalTime {
  const parts: Record<string, string> = {};
  for (const { type, value } of formatterFor(timezone).formatToParts(at)) parts[type] = value;
  return {
    day: `${parts.year}-${parts.month}-${parts.day}`,
    weekday: WEEKDAYS.indexOf(parts.weekday ?? ""),
    minute: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

/** Whether a range covers this local time. Equal start and end means all 24 hours. */
function covers(range: QuietRange, { weekday, minute }: LocalTime): boolean {
  const crossesMidnight = range.endMinute <= range.startMinute;
  const startedToday =
    range.days.includes(weekday) &&
    minute >= range.startMinute &&
    (crossesMidnight || minute < range.endMinute);
  const startedYesterday =
    crossesMidnight && range.days.includes((weekday + 6) % 7) && minute < range.endMinute;
  return startedToday || startedYesterday;
}

export function isQuiet(at: number, timezone: string, ranges: QuietRange[]): boolean {
  if (ranges.length === 0) return false;
  const local = localTime(at, timezone);
  return ranges.some((range) => covers(range, local));
}

/**
 * The next instant after `at` when the local clock reads `target`. When a clock change skips
 * that time, this returns the same distance after the gap, at most an hour late.
 */
export function nextTimeClockReads(target: number, at: number, timezone: string): number {
  const wanted = target % MINUTES_PER_DAY;
  const minutesAhead = (wanted - localTime(at, timezone).minute + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  let guess = Math.floor(at / MINUTE) * MINUTE + (minutesAhead || MINUTES_PER_DAY) * MINUTE;
  // If the clocks change before then the guess is off by the change, so correct it.
  for (let i = 0; i < 2; i++) {
    let off = wanted - localTime(guess, timezone).minute;
    if (off > MINUTES_PER_DAY / 2) off -= MINUTES_PER_DAY;
    if (off <= -MINUTES_PER_DAY / 2) off += MINUTES_PER_DAY;
    if (off === 0) break;
    guess += off * MINUTE;
  }
  return Math.max(guess, at + MINUTE);
}

export function nextLocalMidnight(at: number, timezone: string): number {
  return nextTimeClockReads(0, at, timezone);
}

/** When the quiet time covering `at` ends, following ranges that run into each other. */
export function quietEndsAt(at: number, timezone: string, ranges: QuietRange[]): number {
  let time = at;
  for (let i = 0; i < 14; i++) {
    const local = localTime(time, timezone);
    const current = ranges.find((range) => covers(range, local));
    if (!current) return time;
    time = nextTimeClockReads(current.endMinute, time, timezone);
  }
  return time;
}
