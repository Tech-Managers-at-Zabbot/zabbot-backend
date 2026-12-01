/**
 * A legacy incorrect answer represents one unsuccessful attempt, NOT proof
 * that a learner completed three attempts. Historical answers never become
 * eligible for a new first-try reward.
 *
 * We retain the original three-attempt learning round, with unlimited
 * zero-point practice after correctness or exhausted attempts.
 */
export type HistoricalQuizAnswer = { isCorrect: boolean } | null;
export type PersistedQuizAttempt = { attemptNumber: number; isCorrect: boolean };

export function decideQuizScoringMode(
  previous: HistoricalQuizAnswer,
  attempts: readonly PersistedQuizAttempt[],
  answerCorrect: boolean,
): {
  practiceMode: boolean;
  completed: boolean;
  firstAttemptAwardEligible: boolean;
  nextAttemptNumber: number;
  usedAttempts: number;
} {
  const priorCorrect = previous?.isCorrect === true;
  const priorIncorrect = previous?.isCorrect === false;
  // Legacy wrong answers without a recorded attempt #1 count as the first
  // attempt; existing first-attempt records must not be counted twice.
  const legacyAttempts = priorIncorrect && !attempts.some(a => a.attemptNumber === 1) ? 1 : 0;
  const highestRecorded = attempts.reduce((max, a) => Math.max(max, a.attemptNumber), 0);
  const usedAttempts = Math.max(highestRecorded, legacyAttempts);
  const completed = priorCorrect || attempts.some(a => a.isCorrect) || usedAttempts >= 3;
  return {
    practiceMode: completed,
    completed,
    firstAttemptAwardEligible: !previous && usedAttempts === 0 && answerCorrect,
    nextAttemptNumber: completed ? usedAttempts : usedAttempts + 1,
    usedAttempts,
  };
}
