# Zabbot production admin email alert rollout

**Recipient:** FINANCE@Zabbot.com
**Scope:** FUTURE verified registrations and completed NEW Stripe subscriptions only.
**Release:** PR #286 and PR #287 STAGING implementation combined, without unrelated STAGING changes.

## Release order

1. Confirm CI on the production-scoped PR.
2. Merge the production PR into `main`, keeping `ZABBOT_ADMIN_ALERTS_ENABLED` unset/false.
3. Confirm successful deployment of the production backend app.
4. Execute `shared/admin-alerts/migration.sql` in the **PRODUCTION Neon database** (the same database used by the production `USERS_SERVICE_DB` connection). Additive new table only; no existing table changes.
5. Verify the production outbox starts empty:
   ```sql
   SELECT COUNT(*) FROM public.zabbot_admin_email_outbox;
   ```
6. Confirm the production DigitalOcean app has the current working SMTP configuration:
   `SENDGRID_SMTP_HOST`, `SENDGRID_SMTP_USERNAME`, `SENDGRID_API_KEY`, `SENDGRID_FROM_EMAIL`.
7. Set `ZABBOT_ADMIN_NOTIFICATION_EMAIL=FINANCE@Zabbot.com` and `ZABBOT_ADMIN_ALERTS_ENABLED=true` **in PRODUCTION**; redeploy.
8. Verify the log `Zabbot admin email outbox enabled: minutely delivery`.
9. Perform ONE controlled new registration/OTP verification; confirm exactly one row and a received email. Check subscriptions using ONE fresh Stripe checkout once ready.

## Outbox inspection

```sql
SELECT event_key,event_type,status,attempts,created_at,delivered_at,last_error
FROM public.zabbot_admin_email_outbox ORDER BY created_at DESC LIMIT 20;
```

## Rollback

Set `ZABBOT_ADMIN_ALERTS_ENABLED=false` and redeploy. This disables enqueue and sending without affecting registration, checkout or existing subscriptions. Leave the table in place for later recovery.

**Important:** Enabling only the feature flag without the new table will silently fail to queue events; apply the production database migration first. An SMTP acceptance is not itself proof of inbox delivery; check recipient mailbox and SendGrid delivery activity. The outbox provides at-least-once, not mathematically exactly-once, sending.
