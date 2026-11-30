# Zabbot administrator notification release — STAGING checklist

## Scope
- Registration alert after first successful email OTP verification.
- Registration alert after first successful Google user creation.
- New subscription alert after first processed Stripe checkout (trial or paid).
- No new-subscription alert for failed/abandoned checkouts, recurring renewals, or repeated webhook deliveries.
- To: **FINANCE@Zabbot.com** (override using ZABBOT_ADMIN_NOTIFICATION_EMAIL if desired).
- Transport: existing notification-service Nodemailer -> SendGrid SMTP.
- No frontend changes.

## Before enabling in STAGING
1. Run `shared/admin-alerts/migration.sql` against STAGING Neon only.
2. Confirm SendGrid SMTP environment variables exist in STAGING:
   SENDGRID_SMTP_HOST, SENDGRID_SMTP_USERNAME, SENDGRID_API_KEY, SENDGRID_FROM_EMAIL.
   Never paste secret values into the PR.
3. Set `ZABBOT_ADMIN_ALERTS_ENABLED=true` in STAGING backend and redeploy.
   Default is OFF; PROD must remain OFF until production migration/deployment approval.
4. Confirm finance@zabbot.com can receive emails from the verified SendGrid sender.

## Test cases
1. New email signup without verification: NO alert; complete OTP: ONE registration alert.
2. Resend OTP, log out/in and repeat verification: NO additional alert.
3. New Google account: ONE registration alert; repeated Google login: NO additional alert.
4. Monthly and annual Stripe TEST checkout with trial: ONE trial-started alert for each.
5. Lifetime Stripe TEST setup/trial or immediate purchase: ONE accurate alert.
6. Replay the identical Stripe webhook: NO duplicate outbox event or extra email.
7. Abandoned/failed checkout and paid renewal: NO new-subscription alert.
8. Temporarily misconfigure SMTP in staging: outbox event remains pending with attempts and retry; signup/payment succeeds.
9. Restore SMTP: pending alert eventually changes to `sent` and finance mailbox receives email.

## Read-only verification (STAGING)
```sql
SELECT event_key, event_type, status, attempts, created_at, delivered_at, last_error
FROM public.zabbot_admin_email_outbox
ORDER BY created_at DESC LIMIT 30;
```

## Production safety
No production Neon migration, code merge, SendGrid changes or enabled flag without separate approval.
Outbox claims prevent ordinary concurrent duplicate sends; an SMTP success followed by a DB failure can produce a duplicate on retry, so delivery is **at least once**, not mathematically exactly once.
Events are queued only while the flag is enabled; earlier account creations and checkouts are not retroactively emailed.
