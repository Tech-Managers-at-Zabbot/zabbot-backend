/**
 * Historical subscriber eligibility for Zabbot public leaderboards.
 *
 * A verified, active learner qualifies after a completed Stripe subscription
 * checkout (including trialing), even if the subscription later expires or
 * is cancelled. A pending/failed/refunded checkout does not qualify.
 *
 * Only the publicly displayed rankings are filtered. Scores are retained
 * independently, including free-lesson scores and former subscriber scores.
 *
 * SQL uses the fixed "l" alias for public.user_leaderboard.
 */
export const PUBLIC_LEADERBOARD_ELIGIBILITY_SQL = `
  l."isVisible" = TRUE
  AND EXISTS (
    SELECT 1
      FROM public.users member
     WHERE member.id = l."userId"
       AND member."deletedAt" IS NULL
       AND member."isVerified" = TRUE
       AND member."isActive" = TRUE
       AND member."isBlocked" = FALSE
       AND member.role IN ('user', 'admin')
  )
  AND EXISTS (
    SELECT 1
      FROM public.user_subscriptions membership
      JOIN public.transactions checkout
        ON checkout."userId" = membership."userId"
       AND checkout."planId" = membership."planId"
     WHERE membership."userId" = l."userId"
       AND checkout."transactionType" = 'subscription'
       AND checkout.status IN ('success', 'trialing')
       AND checkout."refundedAt" IS NULL
       AND (
         (
           membership."gatewaySubscriptionId" = checkout."gatewaySubscriptionId"
           AND checkout."gatewaySubscriptionId" IS NOT NULL
         )
         OR (
           membership."gatewaySubscriptionId" = ('lifetime:' || checkout.id::text)
         )
       )
  )
`;

/** The public UI supports exactly these ranking periods. */
export type PublicLeaderboardPeriod = "daily" | "weekly" | "allTime";

export function leaderboardScoreColumn(period: PublicLeaderboardPeriod): string {
  return period === "daily"
    ? '"dailyScore"'
    : period === "weekly"
      ? '"weeklyScore"'
      : '"allTimeScore"';
}

export function leaderboardLimit(requested: unknown): number {
  const numeric = Number(requested);
  return Number.isFinite(numeric) ? Math.min(100, Math.max(1, Math.floor(numeric))) : 15;
}
