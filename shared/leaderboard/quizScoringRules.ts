/**
 * A question is scored only in its first learning round. After it is
 * answered correctly or three graded attempts, the learner can practice
 * indefinitely but may not regain a first-try award.
 *
 * Historical quiz answers predating this ledger are completed legacy work,
 * never eligible for retroactive points.
 */
export function decideQuizScoringMode(
  historicalRecordedAnswer: boolean,
  attempts: readonly { isCorrect: boolean }[],
  answerCorrect: boolean,
): { practiceMode: boolean; firstAttemptAwardEligible: boolean; nextAttemptNumber: number } {
  const practiceMode = historicalRecordedAnswer ||
    attempts.length >= 3 ||
    attempts.some(attempt => attempt.isCorrect);
  return {
    practiceMode,
    firstAttemptAwardEligible: !practiceMode && attempts.length === 0 && answerCorrect,
    nextAttemptNumber: practiceMode ? attempts.length : attempts.length + 1,
  };
}
