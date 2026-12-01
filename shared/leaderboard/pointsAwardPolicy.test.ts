import assert from "node:assert/strict";
import { test } from "node:test";
import { decidePointsAward } from "./pointsAwardPolicy";

const now = new Date("2026-12-01T02:30:00.000Z");
const zone = "America/New_York";

test("all five verified activities earn five points", () => {
  const cases = [
    { activity: "word_of_the_day", completedCurrentDailyAudioGoal: true, referenceId: "goal-1" },
    { activity: "flashcards", distinctCardsCompletedInSession: 5, referenceId: "session-1" },
    { activity: "para", receivedValidScoringFeedback: true, referenceId: "attempt-1" },
    { activity: "ore", meaningfulLearnerAiExchanges: 3, referenceId: "conversation-1" },
    { activity: "owe", completedSpeakClicks: 3, referenceId: "listening-1" },
  ] as const;
  for (const evidence of cases) {
    const decision = decidePointsAward(evidence, now, zone);
    assert.equal(decision?.points, 5);
    assert.equal(decision?.awardLocalDate, "2026-11-30"); // learner-local, not UTC
  }
});

test("incomplete learning never receives activity points", () => {
  assert.equal(decidePointsAward({ activity: "flashcards", distinctCardsCompletedInSession: 4, referenceId: "x" }, now, zone), null);
  assert.equal(decidePointsAward({ activity: "ore", meaningfulLearnerAiExchanges: 2, referenceId: "x" }, now, zone), null);
  assert.equal(decidePointsAward({ activity: "owe", completedSpeakClicks: 2, referenceId: "x" }, now, zone), null);
});

test("correct first-attempt quiz question earns one point once per canonical question ID", () => {
  const answer = { activity: "quiz", questionId: "question-123", firstAttempt: true, correct: true } as const;
  const decision = decidePointsAward(answer, now, zone);
  assert.equal(decision?.points, 1);
  assert.equal(decision?.activityReference, "question-123");
  assert.equal(decision?.awardLocalDate, null);
  assert.equal(decidePointsAward({ ...answer, firstAttempt: false }, now, zone), null);
  assert.equal(decidePointsAward({ ...answer, correct: false }, now, zone), null);
});

test("configured local day rolls across midnight independently of UTC", () => {
  const a = decidePointsAward({ activity: "para", receivedValidScoringFeedback: true, referenceId: "a" }, new Date("2026-12-01T04:59:00Z"), zone);
  const b = decidePointsAward({ activity: "para", receivedValidScoringFeedback: true, referenceId: "b" }, new Date("2026-12-01T05:01:00Z"), zone);
  assert.equal(a?.awardLocalDate, "2026-11-30");
  assert.equal(b?.awardLocalDate, "2026-12-01");
});

test("invalid activity proof references are rejected", () => {
  assert.equal(decidePointsAward({ activity: "para", receivedValidScoringFeedback: true, referenceId: " " }, now, zone), null);
  assert.equal(decidePointsAward({ activity: "quiz", firstAttempt: true, correct: true, questionId: "" }, now, zone), null);
});
