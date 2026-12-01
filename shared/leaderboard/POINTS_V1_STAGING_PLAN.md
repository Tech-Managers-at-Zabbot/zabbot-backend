# Zabbot My Points v1 — isolated STAGING implementation

**Status:** Foundation only. The migration is reviewed SQL, NOT applied. No scoring
endpoint or frontend behavior is enabled by this foundation PR.

## Approved policy
- Five points each for Word of the Day completed audio goal, five distinct
  flashcards in a session, valid Pàrà scored pronunciation attempt, three
  meaningful Ọ̀rẹ́ learner/AI exchanges, or three Òwe SPEAK interactions.
- At most one award of each of these five categories per learner-local day,
  hence at most 25 activity points per day, plus quiz points.
- One point for a correct **first** attempt for each canonical quiz question,
  at most once per learner across all sessions. Later attempts earn zero.
- Opening a Step/activity, passive navigation, completing a Step, Invite Friends,
  Consonant Toolkit, and Proverbs/History/Humor never earn points.
- Retain all existing leaderboard scores and achievements; NEVER reset or
  backfill historical scores from guessed activities.
- Streaks are independent: valid repeat activities can continue to credit
  streaks even where points are already capped.
- Public leaderboard tabs omit zero-point accounts for that tab, in addition
  to the existing historical subscriber eligibility rules.
- No Legacy Points category. My Points displays existing All-Time score and
  itemized new awards. When unmatched history exists, display the discreet
  note: "Your All-Time total also includes points earned before detailed
  activity tracking began."

## Ledger schema
The additive `points_history` table tracks learner, category, verified server
evidence identity, awarded local day, timestamp, timezone, points and rule
version. Unique partial indexes enforce daily category limits and once-ever
quiz-question awards even for simultaneous requests.

**Critical transactional invariant:** only server-observed and verified
completion events may call the award service. Insert history and increment
leaderboard counts in ONE database transaction. If history insert conflicts,
no score increment. Never accept `scoreToAdd`, `firstAttempt`, `correct`,
`referenceId`, click counts, or exchange counts as sufficient evidence from
an unaudited public request.

## Remaining implementation (not delivered by foundation PR)
1. Verify evidence at the existing backend sources for Word of the Day,
   Flashcards, Pàrà, Ọ̀rẹ́, Òwe and quiz question attempts.
2. Implement an atomic ledger writer with bounded concurrency and switch off
   the existing client-authoritative /update-user-leaderboard scoring path.
3. Backfill **nothing**; preserve the existing allTimeScore fields. Reconcile
   learner-local Today/Week boundaries across reads and writes without
   changing historical totals.
4. Add authenticated read-only My Points totals, six category aggregates and
   recent paginated history; limit queries to the requesting learner.
5. Filter zero-point users for each public leaderboard tab; preserve existing
   subscription eligibility.
6. Implement frontend My Points display and activities' verified award
   integration; keep achievements separate.
7. Test boundary cases: replay, concurrent award, invalid proof, quiz retry,
   DST, timezone change, prior balances, subscriber eligibility, accessibility
   and production promotion safety.

No production promotion without STAGING validation and explicit approval.
