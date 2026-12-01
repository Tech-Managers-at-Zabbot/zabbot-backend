-- STAGING NEON ONLY. Run before deploying Achievements STAGING backend.
-- Adds a durable record of the first completed/confirmed learning action.
-- Existing currentStreak/longestStreak/badges are NOT reset.
BEGIN;
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS "firstVerifiedActivityAt" TIMESTAMPTZ;
-- Recognize already completed Steps: do not award an achievement from
-- login, page views, uncompleted attempts, or legacy navigation-based streaks.
UPDATE public.users u
   SET "firstVerifiedActivityAt" = prior.first_completed
  FROM (
    SELECT "userId", MIN("completedAt") AS first_completed
      FROM public.user_lessons
     WHERE "isCompleted" = TRUE AND "completedAt" IS NOT NULL
     GROUP BY "userId"
  ) prior
 WHERE u.id = prior."userId"
   AND u."firstVerifiedActivityAt" IS NULL;
COMMIT;
