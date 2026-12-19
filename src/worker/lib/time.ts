// Cache Intl.DateTimeFormat instances at module scope to avoid expensive ICU allocations inside Cron loops
const VANCOUVER_DATE_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Vancouver",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const VANCOUVER_PARTS_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Vancouver",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

export function getVancouverDateString(date: Date = new Date()): string {
  return VANCOUVER_DATE_FMT.format(date);
}

export function getVancouverDayStartUtcIso(dateStr: string): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const targetLocalUtcMs = Date.UTC(y, m - 1, d, 0, 0, 0);
  let guessMs = Date.UTC(y, m - 1, d, 8, 0, 0);

  for (let i = 0; i < 2; i++) {
    const parts = VANCOUVER_PARTS_FMT.formatToParts(new Date(guessMs));
    const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    const hr = Number(map.hour) === 24 ? 0 : Number(map.hour);
    const actualLocalAsUtcMs = Date.UTC(
      Number(map.year),
      Number(map.month) - 1,
      Number(map.day),
      hr,
      Number(map.minute),
      Number(map.second)
    );
    const diffMs = actualLocalAsUtcMs - targetLocalUtcMs;
    if (diffMs === 0) break;
    guessMs -= diffMs;
  }

  return new Date(guessMs).toISOString();
}

/**
 * Returns the UTC ISO start timestamp for the Vancouver retention window.
 * retentionDays = 1 => today 00:00:00 America/Vancouver
 * retentionDays = 3 => 2 days ago 00:00:00 America/Vancouver
 */
export function getVancouverRetentionCutoffIso(
  retentionDays = 1,
  now: Date = new Date()
): string {
  const safeDays = Math.max(1, Math.min(30, Math.floor(retentionDays)));
  const todayStr = getVancouverDateString(now);
  const [y, m, d] = todayStr.split("-").map(Number);
  const targetCalendarDate = new Date(Date.UTC(y, m - 1, d - (safeDays - 1), 12, 0, 0));
  const targetDateStr = targetCalendarDate.toISOString().slice(0, 10);
  return getVancouverDayStartUtcIso(targetDateStr);
}

/**
 * Returns the UTC ISO start timestamp for tomorrow 00:00:00 America/Vancouver.
 */
export function getVancouverTomorrowStartUtcIso(now: Date = new Date()): string {
  const todayStr = getVancouverDateString(now);
  const [y, m, d] = todayStr.split("-").map(Number);
  const tomorrowCalendarDate = new Date(Date.UTC(y, m - 1, d + 1, 12, 0, 0));
  return getVancouverDayStartUtcIso(tomorrowCalendarDate.toISOString().slice(0, 10));
}
