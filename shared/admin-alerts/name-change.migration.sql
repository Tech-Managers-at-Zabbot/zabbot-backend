-- STAGING ONLY. Run after existing shared/admin-alerts/migration.sql,
-- and before deploying backend with name_change notifications.
-- Existing registration and subscription email outbox rows are preserved.
BEGIN;
ALTER TABLE public.zabbot_admin_email_outbox
  ADD COLUMN IF NOT EXISTS payload JSONB;
ALTER TABLE public.zabbot_admin_email_outbox
  DROP CONSTRAINT IF EXISTS zabbot_admin_email_outbox_event_type_check;
ALTER TABLE public.zabbot_admin_email_outbox
  ADD CONSTRAINT zabbot_admin_email_outbox_event_type_check
  CHECK (event_type IN ('registration', 'subscription', 'name_change'));
COMMIT;
