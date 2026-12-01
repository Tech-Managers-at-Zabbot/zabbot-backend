-- STAGING ONLY. Apply to STAGING Neon before deploying this backend.
-- Do not apply to production until separate approval.
-- Existing rows stay visible by default; no earned scores are changed.
BEGIN;
ALTER TABLE public.user_leaderboard
  ADD COLUMN IF NOT EXISTS "isVisible" BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE public.user_leaderboard
  ADD COLUMN IF NOT EXISTS "moderationReason" TEXT;
COMMIT;

-- Emergency hide (replace UUID after verified lookup):
-- UPDATE public.user_leaderboard
-- SET "isVisible" = FALSE,
--     "moderationReason" = 'Inappropriate public name'
-- WHERE "userId" = 'REPLACE-WITH-USER-UUID';
--
-- Undo the hide after review:
-- UPDATE public.user_leaderboard
-- SET "isVisible" = TRUE, "moderationReason" = NULL
-- WHERE "userId" = 'REPLACE-WITH-USER-UUID';
