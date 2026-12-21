/**
 * Reporting date ranges for the admin dashboard.
 *
 * Each range knows how to bucket itself: short ranges are read day by day,
 * long ones month by month, so a year of data doesn't become 365 points.
 * Every range is compared against the equivalent stretch immediately before it.
 *
 * Buckets are the shop's calendar days and months, not UTC's — see
 * `lib/time.ts`. Keyed in UTC, "Today" began at 4pm the afternoon before and an
 * evening sale was counted against tomorrow.
 */
import {
  addDaysToKey,
  addMonthsToKey,
  storeDayKey,
  storeHourKey,
  storeMonthKey,
  storeWallClock,
  storeWallClockToInstant,
} from "@/lib/time";

export type RangeId =
  | "today"
  | "7d"
  | "30d"
  | "90d"
  | "6m"
  | "12m"
  | "ytd"
  | "lastyear";

export const RANGES: { id: RangeId; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "7d", label: "Last 7 days" },
  { id: "30d", label: "Last 30 days" },
  { id: "90d", label: "Last 90 days" },
  { id: "6m", label: "Last 6 months" },
  { id: "12m", label: "Last 12 months" },
  { id: "ytd", label: "This year" },
  { id: "lastyear", label: "Last year" },
];

export const DEFAULT_RANGE: RangeId = "30d";

export function isRangeId(v: unknown): v is RangeId {
  return typeof v === "string" && RANGES.some((r) => r.id === v);
}

export type Bucketing = "hour" | "day" | "month";

export type ResolvedRange = {
  id: RangeId;
  label: string;
  bucketing: Bucketing;
  /** Bucket keys for the selected period and the one before it, oldest first. */
  currentKeys: string[];
  previousKeys: string[];
  /** Human labels for the current buckets (x-axis). */
  labels: string[];
  /** Query window covering both periods. */
  start: Date;
  /** Where the current period begins — anything earlier is the comparison. */
  currentStart: Date;
  rangeLabel: string;
  previousLabel: string;
};

/** Which bucket a timestamp belongs to, for the given granularity. */
export function bucketKey(d: Date, bucketing: Bucketing): string {
  if (bucketing === "month") return storeMonthKey(d);
  if (bucketing === "hour") return storeHourKey(d);
  return storeDayKey(d);
}

/** The instant a `YYYY-MM-DDTHH` bucket starts, for a query bound. */
const hourKeyStart = (key: string): Date => {
  const [day, hour] = key.split("T");
  const [y, m, d] = day.split("-").map(Number);
  return storeWallClockToInstant(y, m, d, Number(hour));
};

/** The instant a `YYYY-MM-DD` bucket starts. */
const dayKeyStart = (key: string): Date => {
  const [y, m, d] = key.split("-").map(Number);
  return storeWallClockToInstant(y, m, d);
};

/** The instant a `YYYY-MM` bucket starts. */
const monthKeyStart = (key: string): Date => {
  const [y, m] = key.split("-").map(Number);
  return storeWallClockToInstant(y, m, 1);
};

/*
 * The labels read a key back as the civil value it is — a wall-clock reading
 * with no zone of its own — so they're formatted in UTC. Shifting a key that
 * already says "the 21st" into another zone is what would move it.
 */
const hourLabel = (key: string) =>
  new Date(`${key}:00:00Z`).toLocaleTimeString("en-US", {
    hour: "numeric",
    timeZone: "UTC",
  });

const dayLabel = (key: string) =>
  new Date(`${key}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });

const monthLabel = (key: string) =>
  new Date(`${key}-01T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    year: "2-digit",
    timeZone: "UTC",
  });

/**
 * The buckets are stepped as calendar keys rather than by subtracting
 * milliseconds: on the two days a year the clocks move, a day isn't 24 hours,
 * and stepping by 86,400,000ms would skip or repeat a day.
 */
function hourKeysOfDay(dayKey: string, count: number): string[] {
  const keys: string[] = [];
  for (let h = 0; h < count; h++) keys.push(`${dayKey}T${String(h).padStart(2, "0")}`);
  return keys;
}

function dayKeysEndingAt(endKey: string, count: number): string[] {
  const keys: string[] = [];
  for (let i = count - 1; i >= 0; i--) keys.push(addDaysToKey(endKey, -i));
  return keys;
}

function monthKeysEndingAt(endKey: string, count: number): string[] {
  const keys: string[] = [];
  for (let i = count - 1; i >= 0; i--) keys.push(addMonthsToKey(endKey, -i));
  return keys;
}

/**
 * Turn a range id into everything the dashboard needs. `now` is passed in so
 * the caller owns the single impure clock read.
 */
export function resolveRange(id: RangeId, now: Date): ResolvedRange {
  const label = RANGES.find((r) => r.id === id)?.label ?? id;

  // Where the shop's clock stands right now — every range counts back from it.
  const wall = storeWallClock(now);
  const todayKey = storeDayKey(now);

  /**
   * Today is read hour by hour — a single day bucket would plot one point.
   * It runs from midnight to the hour in progress, and is compared against the
   * *same* hours yesterday rather than yesterday's whole day, so a morning
   * check-in isn't measured against a full 24 hours and always looks down.
   */
  if (id === "today") {
    const hours = wall.hour + 1;
    const currentKeys = hourKeysOfDay(todayKey, hours);
    const previousKeys = hourKeysOfDay(addDaysToKey(todayKey, -1), hours);
    return {
      id,
      label,
      bucketing: "hour",
      currentKeys,
      previousKeys,
      labels: currentKeys.map(hourLabel),
      start: hourKeyStart(previousKeys[0]),
      currentStart: hourKeyStart(currentKeys[0]),
      rangeLabel: dayLabel(currentKeys[0].slice(0, 10)),
      previousLabel: dayLabel(previousKeys[0].slice(0, 10)),
    };
  }

  // Day-bucketed ranges are a straight count back from today.
  const days: Partial<Record<RangeId, number>> = { "7d": 7, "30d": 30, "90d": 90 };
  const n = days[id];
  if (n) {
    const currentKeys = dayKeysEndingAt(todayKey, n);
    const previousKeys = dayKeysEndingAt(addDaysToKey(todayKey, -n), n);
    return {
      id,
      label,
      bucketing: "day",
      currentKeys,
      previousKeys,
      labels: currentKeys.map(dayLabel),
      start: dayKeyStart(previousKeys[0]),
      currentStart: dayKeyStart(currentKeys[0]),
      rangeLabel: `${dayLabel(currentKeys[0])} – ${dayLabel(currentKeys[n - 1])}`,
      previousLabel: `${dayLabel(previousKeys[0])} – ${dayLabel(previousKeys[n - 1])}`,
    };
  }

  // Month-bucketed ranges. "This year"/"Last year" are calendar-aligned; the
  // rolling ones end on the current month.
  let months: number;
  let endMonth: string;
  if (id === "ytd") {
    months = wall.month;
    endMonth = storeMonthKey(now);
  } else if (id === "lastyear") {
    months = 12;
    endMonth = `${wall.year - 1}-12`;
  } else {
    months = id === "6m" ? 6 : 12;
    endMonth = storeMonthKey(now);
  }

  const currentKeys = monthKeysEndingAt(endMonth, months);
  const previousKeys = monthKeysEndingAt(addMonthsToKey(endMonth, -months), months);
  return {
    id,
    label,
    bucketing: "month",
    currentKeys,
    previousKeys,
    labels: currentKeys.map(monthLabel),
    start: monthKeyStart(previousKeys[0]),
    currentStart: monthKeyStart(currentKeys[0]),
    rangeLabel: `${monthLabel(currentKeys[0])} – ${monthLabel(currentKeys[months - 1])}`,
    previousLabel: `${monthLabel(previousKeys[0])} – ${monthLabel(previousKeys[months - 1])}`,
  };
}
