# STAGING Achievements: validated-learning streak release

**Do not deploy backend until the STAGING Neon migration has succeeded.**
Run `user-service/ACHIEVEMENTS_STAGING_MIGRATION.sql` in STAGING Neon only.
No production schema, backend, or frontend change is authorized.

## What credits a learning day
- Backend persists a completed Step (first completion or completed status update)
- Backend records a submitted completed quiz via existing scoring endpoint
- Pàrà returns successful scored pronunciation feedback (not a failed/422 recording)
- Ọ̀rẹ́ standalone or in-lesson AI returns a nonempty reply after success; standalone chat is persisted
- Other behaviors (opening a Step, navigating to Flashcards, visiting Pàrà or Ọ̀rẹ́, playing audio, logging in, and the old /log-streak endpoint) **do not** credit streaks
- Only one credited day is recorded per learner-local calendar date. Concurrent requests serialize via a database row lock.
- `longestStreak` and already earned 7/14/30 milestones are never reduced.

## First Steps
`users."firstVerifiedActivityAt"` is set once at first credited server learning activity; existing completed Steps are backfilled using their persisted completedAt date.
No preexisting navigation-only streak is treated as proof of First Steps.

## Acceptance checks
1. Fresh account with no completed activities: 0/4, all locked.
2. Open Steps, Daily Word, Flashcards, Pàrà, or Ọ̀rẹ́ without completing an activity; refresh profile: no streak or First Steps change.
3. Complete one real Step/quiz, scored Pàrà recording, or successful AI exchange: First Steps unlocked, 1/4.
4. Additional qualifying actions on same local day: streak unchanged; First Steps remains unlocked.
5. On different local consecutive calendar days, after 7, 14, and 30 days, each threshold badge unlocks; 2/4, 3/4, 4/4.
6. Missing a calendar day resets currentStreak on next completed activity but leaves longestStreak and unlocked badges unchanged.
7. Switch browser/reload/log back in: Achievements and User Analytics show the latest backend values (and Current Streak is really current, not longest).
8. Existing learner with completed Step history gets First Steps after migration. Scores, subscriptions, and leaderboard remain untouched.
9. Existing routes: /users/users/log-streak returns streak summary without incrementing; attendance cannot be simulated by client navigation.
10. Test both STAGING CI workflows and production still untouched.

**Existing quiz-score trust boundary:** the backend currently accepts quiz-completed information from the existing authenticated scoring endpoint. This release does not redesign server-side quiz grading. Completion/quiz evidence remains bounded by the already-approved API conventions.
