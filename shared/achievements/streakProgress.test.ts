import assert from "node:assert/strict";
import { test } from "node:test";
import { localDay, nextStreak } from "./streakProgress";

const d = (value: string) => new Date(value);
const state = (currentStreak: number, longestStreak: number, lastStreakDate: Date | null) =>
  ({ currentStreak, longestStreak, lastStreakDate });

test("a verified first activity awards one day", () => {
  assert.deepEqual(nextStreak(state(0, 0, null), d("2026-12-01T16:00:00Z"), "UTC"),
    { currentStreak: 1, longestStreak: 1, badges: 1 });
});

test("multiple legitimate activities on the same local day cannot inflate streaks", () => {
  assert.equal(nextStreak(state(6, 6, d("2026-12-01T01:00:00Z")),
    d("2026-12-01T23:50:00Z"), "UTC"), null);
});

test("seven, fourteen, and thirty consecutive local days award milestones", () => {
  for (const [prev, earned] of [[6, 7], [13, 14], [29, 30]]) {
    const result = nextStreak(state(prev, prev, d("2026-11-30T12:00:00Z")),
      d("2026-12-01T12:00:00Z"), "UTC");
    assert.equal(result?.currentStreak, earned);
    assert.equal(result?.badges, earned === 7 ? 2 : earned === 14 ? 3 : 4);
  }
});

test("breaking a streak resets current days but preserves the historically earned record", () => {
  assert.deepEqual(nextStreak(state(14, 30, d("2026-11-28T10:00:00Z")),
    d("2026-12-01T12:00:00Z"), "UTC"),
    { currentStreak: 1, longestStreak: 30, badges: 4 });
});

test("local calendar dates, not 24-hour elapsed time, govern credit", () => {
  const zone = "America/New_York";
  const lateNight = d("2026-11-30T04:30:00Z"); // Nov 29, 11:30 pm ET
  const nextMorning = d("2026-11-30T14:00:00Z"); // Nov 30, 9 am ET
  assert.equal(localDay(lateNight, zone), "2026-11-29");
  assert.equal(nextStreak(state(6, 6, lateNight), nextMorning, zone)?.currentStreak, 7);
});

test("DST transition does not double-credit or miss next local calendar day", () => {
  const zone = "America/New_York";
  const before = d("2026-03-08T06:30:00Z"); // 1:30am Mar 8 local
  const sameDay = d("2026-03-08T07:30:00Z"); // 3:30am Mar 8 local
  const nextDay = d("2026-03-09T14:00:00Z");
  assert.equal(nextStreak(state(1, 1, before), sameDay, zone), null);
  assert.equal(nextStreak(state(1, 1, before), nextDay, zone)?.currentStreak, 2);
});
