import { localDay } from "../../../../shared/achievements/streakProgress";

/** A successful fresh completion is eligible; replay and stale goals are not. */
export function dailyGoalCreditDecision(
  goal: { isCompleted: boolean; date: string | Date } | null,
  timeZone: string,
  now: Date = new Date(),
): "missing" | "already_complete" | "wrong_day" | "eligible" {
  if (!goal) return "missing";
  if (goal.isCompleted) return "already_complete";
  let today: string;
  try {
    today = localDay(now, timeZone || "UTC");
  } catch {
    today = localDay(now, "UTC");
  }
  const goalDay = goal.date instanceof Date
    ? goal.date.toISOString().slice(0, 10)
    : String(goal.date);
  return goalDay === today ? "eligible" : "wrong_day";
}
