-- DRAFT STAGING migration. Apply to STAGING only after reviewing the
-- server-side award integration. Never run against production as part of this PR.
-- Additive: does NOT modify existing user_leaderboard points or achievements.
BEGIN;

CREATE TABLE IF NOT EXISTS public.points_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "userId" uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  "activityType" text NOT NULL CHECK ("activityType" IN (
    'word_of_the_day', 'flashcards', 'para', 'ore', 'owe', 'quiz'
  )),
  points integer NOT NULL CHECK (
    ("activityType" = 'quiz' AND points = 1) OR
    ("activityType" <> 'quiz' AND points = 5)
  ),
  "activityReference" text NOT NULL CHECK (length(trim("activityReference")) > 0),
  "awardLocalDate" date,
  "learnerTimeZone" text NOT NULL,
  "ruleVersion" text NOT NULL,
  "awardedAt" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT points_history_date_kind CHECK (
    ("activityType" = 'quiz' AND "awardLocalDate" IS NULL) OR
    ("activityType" <> 'quiz' AND "awardLocalDate" IS NOT NULL)
  )
);

-- Limit each non-quiz category to five points per learner-local calendar day.
-- The UNIQUE index (not a prior lookup) handles concurrent duplicate requests.
CREATE UNIQUE INDEX IF NOT EXISTS points_history_activity_daily_once
  ON public.points_history ("userId", "activityType", "awardLocalDate")
  WHERE "activityType" <> 'quiz';

-- A quiz question can earn one point ONCE PER LEARNER across all sessions/days.
CREATE UNIQUE INDEX IF NOT EXISTS points_history_quiz_question_once
  ON public.points_history ("userId", "activityReference")
  WHERE "activityType" = 'quiz';

CREATE INDEX IF NOT EXISTS points_history_user_date
  ON public.points_history ("userId", "awardedAt" DESC);

CREATE INDEX IF NOT EXISTS points_history_user_category
  ON public.points_history ("userId", "activityType");

-- Persist quiz attempts server-side so refreshes, concurrent requests and later
-- sessions cannot turn a later answer into a fabricated first attempt.
CREATE TABLE IF NOT EXISTS public.quiz_question_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "userId" uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  "quizId" uuid NOT NULL REFERENCES public.quizzes(id) ON DELETE RESTRICT,
  "attemptNumber" integer NOT NULL CHECK ("attemptNumber" BETWEEN 1 AND 3),
  "userAnswer" text NOT NULL,
  "isCorrect" boolean NOT NULL,
  "attemptedAt" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("userId", "quizId", "attemptNumber")
);
CREATE INDEX IF NOT EXISTS quiz_question_attempts_user_quiz
  ON public.quiz_question_attempts ("userId", "quizId", "attemptedAt");

-- Auditable flashcard session evidence. All evidence is recorded by the
-- authenticated backend, never accepted as an aggregate count from a client.
CREATE TABLE IF NOT EXISTS public.points_flashcard_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "userId" uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  "startedAt" timestamptz NOT NULL DEFAULT now(),
  "finishedAt" timestamptz,
  "awardedAt" timestamptz
);
CREATE TABLE IF NOT EXISTS public.points_flashcard_reveals (
  "sessionId" uuid NOT NULL REFERENCES public.points_flashcard_sessions(id) ON DELETE RESTRICT,
  "flashcardId" uuid NOT NULL REFERENCES public.flashcards(id) ON DELETE RESTRICT,
  "revealedAt" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("sessionId", "flashcardId")
);
CREATE INDEX IF NOT EXISTS points_flashcards_user_sessions
  ON public.points_flashcard_sessions ("userId", "startedAt" DESC);


-- Every Òwe credit event is a completed server-side TTS generation,
-- attested using a server-only shared secret and a unique event ID.
CREATE TABLE IF NOT EXISTS public.points_owe_speech_events (
  id uuid PRIMARY KEY,
  "userId" uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  "eventLocalDate" date NOT NULL,
  "generatedAt" timestamptz NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS points_owe_daily_events
  ON public.points_owe_speech_events ("userId", "eventLocalDate");

COMMIT;
