import assert from "node:assert/strict";
import { test } from "node:test";
import { decideQuizScoringMode, isQuizQuestionUuid } from "./quizScoringRules";

test("first try correct earns one, but cannot be awarded twice", () => {
  assert.deepEqual(decideQuizScoringMode(null, [], true), {
    practiceMode: false, completed: false,
    firstAttemptAwardEligible: true, nextAttemptNumber: 1, usedAttempts: 0,
  });
  assert.equal(decideQuizScoringMode({ isCorrect: true }, [], true).firstAttemptAwardEligible, false);
  assert.equal(decideQuizScoringMode({ isCorrect: true }, [], true).usedAttempts, 1);
});
test("legacy incorrect is ONE attempt, never completed or eligible for new first-try points", () => {
  const legacy = decideQuizScoringMode({ isCorrect: false }, [], false);
  assert.equal(legacy.completed, false);
  assert.equal(legacy.practiceMode, false);
  assert.equal(legacy.usedAttempts, 1);
  assert.equal(legacy.nextAttemptNumber, 2);
  assert.equal(decideQuizScoringMode({ isCorrect: false }, [], true).firstAttemptAwardEligible, false);
});
test("historical wrong plus new attempt 2 allows third attempt, never premature answer reveal", () => {
  const state = decideQuizScoringMode({ isCorrect: false }, [
    { attemptNumber: 2, isCorrect: false },
  ], false);
  assert.equal(state.completed, false);
  assert.equal(state.nextAttemptNumber, 3);
  assert.equal(state.usedAttempts, 2);
});
test("persisted attempt 1 isn't counted twice alongside legacy incorrect record", () => {
  const state = decideQuizScoringMode({ isCorrect: false }, [
    { attemptNumber: 1, isCorrect: false },
    { attemptNumber: 2, isCorrect: false },
  ], false);
  assert.equal(state.usedAttempts, 2);
  assert.equal(state.completed, false);
  assert.equal(state.nextAttemptNumber, 3);
});
test("three exhausted attempts and any prior correct question allow unlimited no-point practice", () => {
  const exhausted = decideQuizScoringMode({ isCorrect: false }, [
    { attemptNumber: 1, isCorrect: false },
    { attemptNumber: 2, isCorrect: false },
    { attemptNumber: 3, isCorrect: false },
  ], true);
  assert.equal(exhausted.practiceMode, true);
  assert.equal(exhausted.firstAttemptAwardEligible, false);
  assert.equal(exhausted.usedAttempts, 3);
  assert.equal(decideQuizScoringMode(null, [
    { attemptNumber: 1, isCorrect: true },
  ], true).practiceMode, true);
});
test("second attempt correct is completed but earns zero", () => {
  const state = decideQuizScoringMode(null, [
    { attemptNumber: 1, isCorrect: false },
  ], true);
  assert.equal(state.firstAttemptAwardEligible, false);
  assert.equal(state.nextAttemptNumber, 2);
});

test("QZ-002: canonical five-group quiz UUIDs are accepted", () => {
  for (const id of [
    "65a467c0-952a-4242-be93-45000f891aee",
    "65A467C0-952A-4242-BE93-45000F891AEE",
    "00000000-0000-0000-0000-000000000000",
  ]) assert.equal(isQuizQuestionUuid(id), true, id);
});

test("QZ-002: malformed quiz UUIDs are rejected", () => {
  for (const id of [
    "65a467c0-952a-4242-be93-1234-45000f891aee",
    "65a467c0-952a-4242-45000f891aee",
    "65a467c0-952a-4242-be93-45000f891ae",
    "65a467c0-952a-4242-be93-45000f891aeg",
    "65a467c0952a4242be9345000f891aee",
    "65a467c0-952a-4242-be93-45000f891aee\n",
    "", null, undefined, 42, {},
  ]) assert.equal(isQuizQuestionUuid(id), false, String(id));
});
