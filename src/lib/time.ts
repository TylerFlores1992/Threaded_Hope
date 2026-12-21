/**
 * The shop's clock.
 *
 * The app runs on Vercel, whose servers are UTC, so a server-rendered
 * `toLocaleString()` with no zone printed UTC: an order placed at 5pm Pacific
 * showed up dated the next day, and the dashboard's "Today" began at 4pm the
 * afternoon before. Every date the admin shows, and every reporting bucket,
 * goes through this module so the whole site reads in one zone — the one the
 * shop actually works in.
 *
 * `America/Los_Angeles`, not a fixed −8, so the clock follows daylight saving:
 * "PST" in the winter and "PDT" in the summer, which is what a wall clock in
 * California does. A fixed offset would read an hour early for most of the year.
 */
export const STORE_TIME_ZONE = "America/Los_Angeles";

/**
 * Format an instant in the shop's zone. Takes the same options as
 * `toLocaleString`; the zone is filled in so no call site has to remember it.
 */
export function formatStoreDate(
  value: Date | string | number,
  options: Intl.DateTimeFormatOptions,
): string {
  return new Intl.DateTimeFormat("en-US", {
    ...options,
    timeZone: STORE_TIME_ZONE,
  }).format(new Date(value));
}

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

const PARTS = new Intl.DateTimeFormat("en-US", {
  timeZone: STORE_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

export type WallClock = {
  year: number;
  month: number; // 1–12
  day: number;
  hour: number; // 0–23
  minute: number;
  second: number;
};

/** What a clock on the shop's wall read at this instant. */
export function storeWallClock(value: Date | string | number): WallClock {
  const parts: Record<string, string> = {};
  for (const p of PARTS.formatToParts(new Date(value))) {
    if (p.type !== "literal") parts[p.type] = p.value;
  }
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

/** How far the shop's clock is from UTC at this instant (−8h, or −7h on DST). */
function offsetMs(d: Date): number {
  const w = storeWallClock(d);
  const asIfUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  // The parts carry no milliseconds, so compare against a whole second.
  return asIfUtc - (d.getTime() - d.getMilliseconds());
}

/**
 * The instant at which the shop's clock read this wall-clock time — the
 * inverse of `storeWallClock`, and what a database query needs as its bound.
 *
 * The offset has to be read at the answer, not the question, so the first
 * guess is taken at the naive instant and then re-read at the corrected one.
 * That second read is what gets the two days a year when the offset changes
 * right. A wall-clock hour that daylight saving skipped (2am on the spring
 * forward day) never existed, and resolves to an hour before the jump; nothing
 * asks for one, since every bucket key is read off a real instant.
 */
export function storeWallClockToInstant(
  year: number,
  month: number,
  day: number,
  hour = 0,
): Date {
  const naive = Date.UTC(year, month - 1, day, hour);
  const firstGuess = naive - offsetMs(new Date(naive));
  const corrected = naive - offsetMs(new Date(firstGuess));
  return new Date(corrected);
}

/** `2026-12-21T17` — the shop-zone hour an instant falls in. */
export function storeHourKey(value: Date | string | number): string {
  const w = storeWallClock(value);
  return `${pad(w.year, 4)}-${pad(w.month)}-${pad(w.day)}T${pad(w.hour)}`;
}

/** `2026-12-21` — the shop-zone calendar day an instant falls in. */
export function storeDayKey(value: Date | string | number): string {
  const w = storeWallClock(value);
  return `${pad(w.year, 4)}-${pad(w.month)}-${pad(w.day)}`;
}

/** `2026-12` — the shop-zone calendar month an instant falls in. */
export function storeMonthKey(value: Date | string | number): string {
  const w = storeWallClock(value);
  return `${pad(w.year, 4)}-${pad(w.month)}`;
}

/**
 * Calendar arithmetic on the key strings above. Pure civil maths — no zone and
 * no instant is involved, so adding a day never lands an hour out across a
 * daylight-saving boundary the way stepping by 86,400,000ms would.
 */
export function addDaysToKey(dayKey: string, n: number): string {
  const [y, m, d] = dayKey.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${pad(t.getUTCFullYear(), 4)}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

export function addMonthsToKey(monthKey: string, n: number): string {
  const [y, m] = monthKey.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${pad(t.getUTCFullYear(), 4)}-${pad(t.getUTCMonth() + 1)}`;
}
