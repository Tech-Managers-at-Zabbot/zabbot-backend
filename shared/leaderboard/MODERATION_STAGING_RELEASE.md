# STAGING-only Leaderboard Moderation Release

Scope: priorities 1-4 ONLY. No admin UI, AI moderation, or production changes.

## Required order (before deploying this STAGING backend)
1. Execute `shared/leaderboard/moderation.migration.sql` against **STAGING Neon**.
2. Execute `shared/admin-alerts/name-change.migration.sql` against **STAGING Neon** after the existing admin alerts migration.
3. Validate the columns and outbox constraint exist. Confirm existing scores and visibility have not been altered.
4. Deploy STAGING backend commit after this PR passes CI.
5. Ensure `ZABBOT_ADMIN_ALERTS_ENABLED=true` and existing SendGrid configuration are set in STAGING, as with existing registration/subscription alerts. Do not change the production flag.

**Do not deploy backend first**: the public leaderboard query expects the new `"isVisible"` column. The outbox expects the `name_change` event_type check and `payload` column.

## Non-destructive manual moderation in STAGING Neon
Look up the user ID **before** editing:

```sql
SELECT u.id, u.email, l.username, l."isVisible", l."moderationReason",
       l."allTimeScore"
FROM public.users u
JOIN public.user_leaderboard l ON l."userId" = u.id
WHERE lower(u.email) = lower('REPLACE_WITH_EXACT_EMAIL');
```

Set hidden status (replace with exact verified ID, in a transaction):

```sql
BEGIN;
UPDATE public.user_leaderboard
SET "isVisible" = FALSE, "moderationReason" = 'Inappropriate name'
WHERE "userId" = 'REPLACE_WITH_VERIFIED_UUID'::uuid;
COMMIT;
```

Restore (after review):
```sql
UPDATE public.user_leaderboard
SET "isVisible" = TRUE, "moderationReason" = NULL
WHERE "userId" = 'REPLACE_WITH_VERIFIED_UUID'::uuid;
```

## Validation
- Hidden eligible subscribed user disappears from Today, This Week, All Time and does not count toward public individual ranks (after cache refresh; UI refetches every minute).
- Their account, subscription, scores and lesson progress remain unchanged; no row deletion.
- Hidden user stays hidden after profile name edit AND after scoring activities.
- Restore returns the eligible user to rankings at correct position according to existing scores and eligibility.
- Free and nonqualifying accounts continue to be excluded; subscribed administrators remain eligible unless hidden.
- Verified email signup admin alert now includes `Leaderboard name`. Google registration uses fallback to actual account name when leaderboard row not yet established.
- Profile edits through both existing backend services send one change alert **only when the actual composed public name changes**, with old and new name preserved in the queued event; unchanged names do not generate alerts.
- Test two rapid name changes, confirm both original changes are individually preserved in alert emails.
- Outbox retries and existing registration/checkout alerts remain functional.
- Check STAGING only. No auto-moderation, admin console or production deployment included.

Warning: ModerationReason is internal-only; do not expose it from public API.
