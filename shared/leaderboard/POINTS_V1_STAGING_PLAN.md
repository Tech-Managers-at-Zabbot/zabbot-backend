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


## Implementation progress (December 1, 2026)

The isolated draft now contains server-side award integrations for all six
approved earning categories:

| Category | Authoritative evidence |
| --- | --- |
| Word of the Day | Atomic first completed daily audio goal for the authenticated learner |
| Flashcards | Five distinct card-reveal events in one authenticated, unexpired study session |
| Pàrà | Successful pronunciation comparison with valid scored feedback |
| Ọ̀rẹ́ | Three nontrivial distinct learner messages and three persisted AI replies, in a single owned conversation on the same learner-local day |
| Òwe | Three unique, successfully generated TTS responses, each attested by the Next server with an HMAC covering the learner access token, event UUID, and short-lived timestamp |
| Quiz | Correct answer to a canonical question on the first persisted server-graded attempt, once per learner |

Quiz answer keys are removed from the learner lesson/quiz APIs when scoring
v1 is activated. The frontend uses the server grading result. Existing
Word-of-the-Day and quiz client-supplied score updates are suppressed under
the matching frontend feature flag. Duplicate and concurrent grants are
arbitrated by the database's unique constraints.

Achievement streak updates remain independent of leaderboard points.
Only a newly verified completion contributes to a streak; no reward is
granted merely for opening an activity.

### STAGING configuration (do not set TRUE before migration and acceptance tests)

Backend:
- `ZABBOT_POINTS_V1_ENFORCE=false` (new award integrations, disables legacy direct client scoring when TRUE)
- `ZABBOT_POINTS_V1_READS_ENABLED=false` (authenticated /my-points history, after migration)
- `ZABBOT_POINTS_OWE_ATTESTATION_SECRET` (random shared server-only secret, >=32 bytes; same value on backend and Next frontend)

Next frontend:
- `NEXT_PUBLIC_ZABBOT_MY_POINTS_V1_ENABLED=false` (dashboard card and server-graded quiz flow)
- `ZABBOT_POINTS_V1_ENFORCE=false` (server-only successful Òwe speech callback)
- `ZABBOT_POINTS_OWE_ATTESTATION_SECRET` (the same server-only signing secret)
- `ZABBOT_API_INTERNAL_URL` (optional trusted backend base URL; otherwise uses NEXT_PUBLIC_API_URL)

**Deployment order:** merge draft PRs into STAGING only after successful
review and static CI; apply the additive ledger migration to STAGING Neon;
verify table/index constraints before enabling backend read-only flag.
Enable backend scoring and frontend quiz/UI flags together in isolated
STAGING settings. Verify no subscription bypass or accidental client-authoritative
score update remains. Test replay, concurrent requests, DST boundaries,
historical balances, six earning categories, quiz retries, and streak milestones.
Only then propose an isolated PRODUCTION release.

Do not apply the migration in PRODUCTION without a separately approved
production release. Backend + frontend PRs stay draft until STAGING passes.

### Invariant requiring staging integration tests

The legacy leaderboard writer and dashboard used UTC reset boundaries.
The new award writer and rank filters use learner-local calendar dates.
Before enabling scoring, verify consistency of learner-local day/week
from an actual STAGING Postgres database in multiple time zones.
The new points ledger is additive: never backfill a fabricated legacy
activity or reset existing all-time/achievements data.
