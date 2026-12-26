-- AI Agent on/off per linked number (AI Agents → Connected numbers).
-- TRUE by default, so every existing number keeps behaving as it does now.
-- The account-wide auto-reply switch in ai_configs still has to be on.
-- Members can read it through the existing SELECT policy; writes stay
-- service-role only (migration 072), behind an admin check in the API.
ALTER TABLE wa_web_sessions
  ADD COLUMN IF NOT EXISTS ai_enabled BOOLEAN NOT NULL DEFAULT TRUE;
