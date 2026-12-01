-- ADDITIVE STAGING ONLY. Must be applied and checked BEFORE enabling new
-- Pàrà recovery code in STAGING. Does not alter scores, streaks or old history.
BEGIN;
CREATE TABLE IF NOT EXISTS public.points_para_pending (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "userId" uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  "activityReference" uuid NOT NULL,
  "scoredAt" timestamptz NOT NULL DEFAULT NOW(),
  "learnerTimeZone" text NOT NULL,
  "state" text NOT NULL DEFAULT 'pending' CHECK ("state" IN ('pending','processed')),
  "createdAt" timestamptz NOT NULL DEFAULT NOW(),
  "processedAt" timestamptz,
  "lastAttemptAt" timestamptz,
  "attempts" integer NOT NULL DEFAULT 0,
  CONSTRAINT points_para_pending_unique UNIQUE ("userId", "activityReference")
);
CREATE INDEX IF NOT EXISTS points_para_pending_user_unprocessed
 ON public.points_para_pending ("userId", "createdAt")
 WHERE "state" = 'pending';
COMMIT;

-- Post-migration READ ONLY checks:
-- SELECT to_regclass('public.points_para_pending');
-- SELECT indexname, indexdef FROM pg_indexes
--   WHERE schemaname='public' AND tablename='points_para_pending';
-- SELECT COUNT(*) AS pending, COUNT(*) FILTER (WHERE state='processed') AS processed
-- FROM public.points_para_pending;
