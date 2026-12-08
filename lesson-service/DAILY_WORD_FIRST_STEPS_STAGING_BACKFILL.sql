-- STAGING ONLY: optional one-time backfill for learners whose first
-- qualifying activity was a completed Word of the Day goal.
-- Uses existing firstVerifiedActivityAt column from Achievements migration.
-- Does NOT change streaks, badges, scores, completed goal counts or payments.
-- "updatedAt" is the last recorded write, not necessarily the exact audio-play time.
BEGIN;
WITH prior AS (
  SELECT "userId", MIN("updatedAt") AS first_completed_goal_at
  FROM public."userDailyGoals"
  WHERE "isCompleted" = TRUE AND "updatedAt" IS NOT NULL
  GROUP BY "userId"
)
UPDATE public.users u
SET "firstVerifiedActivityAt" = prior.first_completed_goal_at
FROM prior
WHERE u.id = prior."userId"
  AND u."firstVerifiedActivityAt" IS NULL;
COMMIT;
