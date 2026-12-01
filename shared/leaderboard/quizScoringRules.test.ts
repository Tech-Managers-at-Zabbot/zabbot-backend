import assert from "node:assert/strict";
import { test } from "node:test";
import { decideQuizScoringMode } from "./quizScoringRules";

test("correct first try earns one point when question has no history", () => {
  assert.deepEqual(decideQuizScoringMode(false, [], true), {
    practiceMode: false, firstAttemptAwardEligible: true, nextAttemptNumber: 1,
  });
});
test("incorrect first try and correct second try get no first-try award", () => {
  assert.equal(decideQuizScoringMode(false, [], false).firstAttemptAwardEligible, false);
  const second = decideQuizScoringMode(false, [{ isCorrect: false }], true);
  assert.equal(second.firstAttemptAwardEligible, false);
  assert.equal(second.nextAttemptNumber, 2);
});
test("existing historical answers are not recalculated", () => {
  const attempt = decideQuizScoringMode(true, [], true);
  assert.equal(attempt.practiceMode, true);
  assert.equal(attempt.firstAttemptAwardEligible, false);
  assert.equal(attempt.nextAttemptNumber, 0);
});
test("three incorrect attempts or earlier correct attempt allow unscored practice", () => {
  const retry = decideQuizScoringMode(false, [
    { isCorrect: false }, { isCorrect: false }, { isCorrect: false },
  ], true);
  assert.equal(retry.practiceMode, true);
  assert.equal(retry.firstAttemptAwardEligible, false);
  assert.equal(retry.nextAttemptNumber, 3);
  assert.equal(decideQuizScoringMode(false, [{ isCorrect: true }], true).practiceMode, true);
});
