import { localDay } from "../achievements/streakProgress";

/**
 * STAGING points policy v1. Only server-verified evidence may reach this
 * function. It does NOT authorize a public client to request points.
 *
 * Persistence must use the unique constraints in the points_history migration;
 * this pure policy is not a replacement for transactional idempotency.
 */
export const POINTS_RULE_VERSION = "v1" as const;

export type PointsActivity =
  | "word_of_the_day"
  | "flashcards"
  | "para"
  | "ore"
  | "owe"
  | "quiz";

export type VerifiedPointsEvidence =
  | { activity: "word_of_the_day"; completedCurrentDailyAudioGoal: true; referenceId: string }
  | { activity: "flashcards"; distinctCardsCompletedInSession: number; referenceId: string }
  | { activity: "para"; receivedValidScoringFeedback: true; referenceId: string }
  | { activity: "ore"; meaningfulLearnerAiExchanges: number; referenceId: string }
  | { activity: "owe"; completedSpeakClicks: number; referenceId: string }
  | { activity: "quiz"; questionId: string; firstAttempt: boolean; correct: boolean };

export type AwardDecision = {
  activity: PointsActivity;
  points: 1 | 5;
  awardLocalDate: string | null;
  /** Canonical server-owned identity, never an arbitrary client idempotency key. */
  activityReference: string;
  ruleVersion: typeof POINTS_RULE_VERSION;
};

/**
 * Return null for non-qualifying events; even valid repeat events are rejected
 * atomically by the database unique indexes, not by this stateless function.
 */
export function decidePointsAward(
  evidence: VerifiedPointsEvidence,
  awardedAt: Date,
  learnerTimeZone: string,
): AwardDecision | null {
  if (!(awardedAt instanceof Date) || !Number.isFinite(awardedAt.getTime())) {
    throw new Error("A valid server award timestamp is required");
  }
  // Reject invalid zone names; callers must use the validated, stored user zone.
  const day = localDay(awardedAt, learnerTimeZone);
  if (evidence.activity === "quiz") {
    if (!evidence.firstAttempt || !evidence.correct || !evidence.questionId.trim()) return null;
    return {
      activity: "quiz",
      points: 1,
      awardLocalDate: null, // A quiz question can be rewarded once EVER.
      activityReference: evidence.questionId,
      ruleVersion: POINTS_RULE_VERSION,
    };
  }

  const qualifies =
    evidence.activity === "word_of_the_day" ? evidence.completedCurrentDailyAudioGoal === true :
    evidence.activity === "flashcards" ? evidence.distinctCardsCompletedInSession >= 5 :
    evidence.activity === "para" ? evidence.receivedValidScoringFeedback === true :
    evidence.activity === "ore" ? evidence.meaningfulLearnerAiExchanges >= 3 :
    evidence.completedSpeakClicks >= 3;
  if (!qualifies || !evidence.referenceId.trim()) return null;

  return {
    activity: evidence.activity,
    points: 5,
    awardLocalDate: day,
    activityReference: evidence.referenceId,
    ruleVersion: POINTS_RULE_VERSION,
  };
}

export const ALL_POINTS_ACTIVITIES: readonly PointsActivity[] = [
  "word_of_the_day", "flashcards", "para", "ore", "owe", "quiz",
];
