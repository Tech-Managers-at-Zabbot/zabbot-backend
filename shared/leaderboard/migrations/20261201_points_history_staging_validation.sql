-- READ ONLY STAGING validation for My Points v1. Run before and after
-- applying 20261201_points_history_staging.sql; compare saved output.
-- DO NOT use these SQL queries as a data reset or backfill.

-- A. Capture baseline BEFORE migration; all existing totals must be identical after.
SELECT COUNT(*) AS leaderboard_rows,
       COALESCE(SUM("allTimeScore"), 0) AS lifetime_points_sum,
       COALESCE(SUM("dailyScore"), 0) AS today_points_sum,
       COALESCE(SUM("weeklyScore"), 0) AS week_points_sum
  FROM public.user_leaderboard;

SELECT COUNT(*) AS user_rows,
       COALESCE(SUM("currentStreak"), 0) AS current_streak_days_sum,
       COALESCE(SUM("longestStreak"), 0) AS longest_streak_days_sum
  FROM public.users;

-- B. Run only AFTER the migration: verify the three new audit tables and
-- exact unique index definitions. An index name existing is not sufficient.
SELECT to_regclass('public.points_history') AS points_history,
       to_regclass('public.quiz_question_attempts') AS quiz_question_attempts,
       to_regclass('public.points_flashcard_sessions') AS flashcard_sessions,
       to_regclass('public.points_flashcard_reveals') AS flashcard_reveals,
       to_regclass('public.points_owe_speech_events') AS owe_events;

SELECT indexname, indexdef
  FROM pg_indexes
 WHERE schemaname = 'public'
   AND indexname IN (
     'points_history_activity_daily_once',
     'points_history_quiz_question_once',
     'points_history_user_date',
     'points_history_user_category',
     'points_flashcards_user_sessions',
     'points_owe_daily_events'
   )
 ORDER BY indexname;

-- C. Before any flags are enabled, no fabricated award history should exist.
SELECT COUNT(*) AS points_history_rows FROM public.points_history;
SELECT COUNT(*) AS quiz_question_attempt_rows FROM public.quiz_question_attempts;
SELECT COUNT(*) AS flashcard_study_events FROM public.points_flashcard_reveals;
SELECT COUNT(*) AS owe_speech_events FROM public.points_owe_speech_events;

-- D. AFTER scoring activation: check each non-quiz category awards at most 5
-- once per local day, and each quiz question earns a maximum of one point.
SELECT "userId", "activityType", "awardLocalDate",
       COUNT(*) AS awards, SUM(points) AS points
  FROM public.points_history
 WHERE "activityType" <> 'quiz'
 GROUP BY "userId", "activityType", "awardLocalDate"
HAVING COUNT(*) > 1 OR SUM(points) > 5;

SELECT "userId", "activityReference", COUNT(*) AS awards
  FROM public.points_history
 WHERE "activityType" = 'quiz'
 GROUP BY "userId", "activityReference"
HAVING COUNT(*) > 1;

-- E. Check no negative point awards or unsupported activity categories.
SELECT COUNT(*) AS invalid_awards
  FROM public.points_history
 WHERE points NOT IN (1, 5)
    OR ("activityType" = 'quiz' AND points <> 1)
    OR ("activityType" <> 'quiz' AND points <> 5);
