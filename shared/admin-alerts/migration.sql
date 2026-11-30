-- Run explicitly in STAGING Neon before enabling ZABBOT_ADMIN_ALERTS_ENABLED.
-- Repeat in PRODUCTION only after approval and successful STAGING validation.
-- This migration is additive and does not alter existing tables.
BEGIN;
CREATE TABLE IF NOT EXISTS public.zabbot_admin_email_outbox (
  event_key TEXT PRIMARY KEY,
  event_type TEXT NOT NULL CHECK (event_type IN ('registration', 'subscription')),
  user_id UUID NOT NULL,
  reference_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'sent', 'dead')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  delivered_at TIMESTAMPTZ,
  last_error TEXT
);
CREATE INDEX IF NOT EXISTS zabbot_admin_email_outbox_due_idx
  ON public.zabbot_admin_email_outbox (status, next_attempt_at);
COMMIT;
