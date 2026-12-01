/** Calendar-day streak decisions in the learner's configured IANA time zone. */
export const STREAK_MILESTONES = [1, 7, 14, 30] as const;

export type StreakState = {
  currentStreak: number;
  longestStreak: number;
  lastStreakDate: Date | string | null;
};

export function localDay(date: Date, timeZone: string): string {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric", month: "2-digit", day: "2-digit",
  });
  const fields = Object.fromEntries(format.formatToParts(date).map(x => [x.type, x.value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}

function precedingDay(day: string): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

export function nextStreak(
  previous: StreakState,
  now: Date,
  timeZone: string,
): { currentStreak: number; longestStreak: number; badges: number } | null {
  const today = localDay(now, timeZone);
  const last = previous.lastStreakDate
    ? localDay(new Date(previous.lastStreakDate), timeZone)
    : null;
  if (last === today) return null; // only one credited day, even for multiple activities
  const currentStreak = last === precedingDay(today) ? (previous.currentStreak || 0) + 1 : 1;
  const longestStreak = Math.max(previous.longestStreak || 0, currentStreak);
  return {
    currentStreak,
    longestStreak,
    badges: STREAK_MILESTONES.filter(day => longestStreak >= day).length,
  };
}
