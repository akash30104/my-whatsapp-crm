-- WhatsApp Coexistence (a WhatsApp Business app number that also runs on
-- the Cloud API) and Meta Embedded Signup.
--
-- Only adds nullable / defaulted columns to whatsapp_config. Row level
-- security is unchanged: the table keeps the account-member policies from
-- migration 017, and migration 067's REVOKE of INSERT/UPDATE from
-- anon/authenticated also covers these new columns, so only the server
-- (service role) can write them.

ALTER TABLE whatsapp_config
  ADD COLUMN IF NOT EXISTS onboarding_method TEXT NOT NULL DEFAULT 'manual',
  -- Set when the number was connected through the coexistence flow
  -- (FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING). Meta allows the contact
  -- and history sync only within 24 hours of this moment.
  ADD COLUMN IF NOT EXISTS coexistence_onboarded_at TIMESTAMPTZ,
  -- When we asked Meta to send contacts (sync_type smb_app_state_sync)
  -- and chat history (sync_type history). Each can be requested once.
  ADD COLUMN IF NOT EXISTS contacts_sync_requested_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS history_sync_requested_at TIMESTAMPTZ,
  -- Latest `progress` (0-100) from a `history` webhook, and Meta's
  -- reason when the business declined to share history (code 2593109).
  ADD COLUMN IF NOT EXISTS history_sync_progress SMALLINT,
  ADD COLUMN IF NOT EXISTS history_sync_error TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_config_onboarding_method_check'
  ) THEN
    ALTER TABLE whatsapp_config
      ADD CONSTRAINT whatsapp_config_onboarding_method_check
      CHECK (onboarding_method IN ('manual', 'embedded_signup', 'coexistence'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_config_history_sync_progress_check'
  ) THEN
    ALTER TABLE whatsapp_config
      ADD CONSTRAINT whatsapp_config_history_sync_progress_check
      CHECK (history_sync_progress IS NULL OR history_sync_progress BETWEEN 0 AND 100);
  END IF;
END $$;
