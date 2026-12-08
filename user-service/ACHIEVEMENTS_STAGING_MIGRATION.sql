-- STAGING NEON ONLY. Run before deploying Achievements STAGING backend.
-- Adds a durable record of the first recognized learning activity.
-- Existing currentStreak / longestStreak / badges are NOT reset.
BEGIN;
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS "firstVerifiedActivityAt" TIMESTAMPTZ;

-- Recognize historical server-persisted Step completions, successful
-- standalone Pàrà recordings, recorded quiz completions, and completed AI chat replies.
-- No credit for registration, page views, or legacy navigation-only streaks.
WITH learning_evidence AS (
  SELECT "userId" AS user_id, "completedAt" AS occurred_at
    FROM public.user_lessons
   WHERE "isCompleted" = TRUE AND "completedAt" IS NOT NULL
  UNION ALL
  SELECT "userId", "createdAt"
    FROM public.user_pronunciation
   WHERE "createdAt" IS NOT NULL
  UNION ALL
  -- Existing authenticated quiz scoring receipts; exact first quiz date
  -- was not recorded, so lastUpdated is a conservative available timestamp.
  SELECT "userId", "lastUpdated"
    FROM public.user_leaderboard
   WHERE "quizzesCompleted" > 0 AND "lastUpdated" IS NOT NULL
  UNION ALL
  SELECT c.user_id, m.created_at
    FROM public.chat_conversations c
    JOIN public.chat_messages m ON m.conversation_id = c.id
   WHERE m.role = 'assistant' AND m.created_at IS NOT NULL
), first_activity AS (
  SELECT user_id, MIN(occurred_at) AS occurred_at
    FROM learning_evidence
   GROUP BY user_id
)
UPDATE public.users u
   SET "firstVerifiedActivityAt" = e.occurred_at
  FROM first_activity e
 WHERE u.id = e.user_id
   AND u."firstVerifiedActivityAt" IS NULL;
COMMIT;
