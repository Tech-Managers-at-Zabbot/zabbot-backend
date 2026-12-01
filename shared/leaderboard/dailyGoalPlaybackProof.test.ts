import assert from "node:assert/strict";
import { test } from "node:test";
import { issueDailyGoalPlaybackTicket, verifyDailyGoalPlaybackTicket } from "./dailyGoalPlaybackProof";

test("Word of the Day completion needs owned signed, fresh, elapsed playback", () => {
  const original = process.env.ZABBOT_POINTS_OWE_ATTESTATION_SECRET;
  process.env.ZABBOT_POINTS_OWE_ATTESTATION_SECRET = "k".repeat(48);
  try {
    const now = 1796070000000, learner = "learner-1", goal = "goal-1";
    const ticket = issueDailyGoalPlaybackTicket(learner, goal, now);
    assert.equal(verifyDailyGoalPlaybackTicket(learner, goal, ticket, now + 1400), true);
    assert.equal(verifyDailyGoalPlaybackTicket(learner, goal, ticket, now), false);
    assert.equal(verifyDailyGoalPlaybackTicket("other", goal, ticket, now + 1400), false);
    assert.equal(verifyDailyGoalPlaybackTicket(learner, "other", ticket, now + 1400), false);
    assert.equal(verifyDailyGoalPlaybackTicket(learner, goal, ticket, now + 15 * 60_000 + 1), false);
    assert.equal(verifyDailyGoalPlaybackTicket(learner, goal, "invalid", now + 1400), false);
  } finally {
    if (original === undefined) delete process.env.ZABBOT_POINTS_OWE_ATTESTATION_SECRET;
    else process.env.ZABBOT_POINTS_OWE_ATTESTATION_SECRET = original;
  }
});
