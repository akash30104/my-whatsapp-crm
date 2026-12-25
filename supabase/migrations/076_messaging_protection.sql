-- Messaging protection: consent history, suppression (unsubscribed)
-- list, account-wide campaign pause, compliance events, admin audit log.
-- Additive only: no existing table or row is changed.
-- `phone` is digits only (country code first), so a person stays
-- unsubscribed even if their contact is deleted and imported again.
-- Members can read; every write goes through the server (service role).

CREATE TABLE IF NOT EXISTS contact_consents (
  id BIGSERIAL PRIMARY KEY,
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  phone TEXT NOT NULL CHECK (phone ~ '^[0-9]{7,15}$'),
  status TEXT NOT NULL CHECK (status IN ('granted', 'revoked')),
  source TEXT NOT NULL
    CHECK (source IN ('whatsapp_message', 'website_form', 'paper_form', 'in_person', 'phone_call', 'other')),
  note TEXT CHECK (note IS NULL OR char_length(note) <= 500),
  recorded_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- History table: the newest row per phone is the current state.
CREATE INDEX IF NOT EXISTS idx_contact_consents_phone ON contact_consents(account_id, phone, id DESC);

CREATE TABLE IF NOT EXISTS suppression_list (
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  phone TEXT NOT NULL CHECK (phone ~ '^[0-9]{7,15}$'),
  reason TEXT NOT NULL CHECK (reason IN ('customer_request', 'manual', 'meta_opt_out')),
  detail TEXT CHECK (detail IS NULL OR char_length(detail) <= 500),
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (account_id, phone)
);

CREATE TABLE IF NOT EXISTS messaging_protection (
  account_id UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  paused BOOLEAN NOT NULL DEFAULT FALSE,
  pause_kind TEXT CHECK (pause_kind IN ('manual', 'automatic')),
  pause_reason TEXT,
  paused_at TIMESTAMPTZ,
  paused_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  resumed_at TIMESTAMPTZ,
  resumed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS compliance_events (
  id BIGSERIAL PRIMARY KEY,
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
  summary TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_compliance_events_account ON compliance_events(account_id, id DESC);

CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id BIGSERIAL PRIMARY KEY,
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_account ON admin_audit_logs(account_id, id DESC);

ALTER TABLE contact_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE suppression_list ENABLE ROW LEVEL SECURITY;
ALTER TABLE messaging_protection ENABLE ROW LEVEL SECURITY;
ALTER TABLE compliance_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Members read consents" ON contact_consents;
CREATE POLICY "Members read consents" ON contact_consents
  FOR SELECT USING (is_account_member(account_id));
DROP POLICY IF EXISTS "Members read suppression list" ON suppression_list;
CREATE POLICY "Members read suppression list" ON suppression_list
  FOR SELECT USING (is_account_member(account_id));
DROP POLICY IF EXISTS "Members read messaging protection" ON messaging_protection;
CREATE POLICY "Members read messaging protection" ON messaging_protection
  FOR SELECT USING (is_account_member(account_id));
DROP POLICY IF EXISTS "Members read compliance events" ON compliance_events;
CREATE POLICY "Members read compliance events" ON compliance_events
  FOR SELECT USING (is_account_member(account_id));
DROP POLICY IF EXISTS "Admins read audit logs" ON admin_audit_logs;
CREATE POLICY "Admins read audit logs" ON admin_audit_logs
  FOR SELECT USING (is_account_member(account_id, 'admin'));

-- Explicit grants (see 064): read for members through RLS, no direct writes.
REVOKE ALL ON contact_consents, suppression_list, messaging_protection, compliance_events, admin_audit_logs
  FROM anon, authenticated;
GRANT SELECT ON contact_consents, suppression_list, messaging_protection, compliance_events, admin_audit_logs
  TO authenticated;
GRANT ALL ON contact_consents, suppression_list, messaging_protection, compliance_events, admin_audit_logs
  TO service_role;
GRANT USAGE, SELECT ON SEQUENCE contact_consents_id_seq, compliance_events_id_seq, admin_audit_logs_id_seq
  TO service_role;

-- Protection records count as account data for the invite guard (see 072).
CREATE OR REPLACE FUNCTION public.redeem_invitation(
  p_token_hash TEXT
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_inv account_invitations%ROWTYPE;
  v_old_account_id UUID;
  v_old_account_owner UUID;
  v_has_other_members BOOLEAN;
  v_has_data BOOLEAN;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_inv
  FROM account_invitations
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation not found' USING ERRCODE = '22023';
  END IF;
  IF v_inv.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invitation has already been redeemed'
      USING ERRCODE = '22023';
  END IF;
  IF v_inv.expires_at <= NOW() THEN
    RAISE EXCEPTION 'Invitation has expired' USING ERRCODE = '22023';
  END IF;

  SELECT p.account_id, a.owner_user_id
  INTO v_old_account_id, v_old_account_owner
  FROM profiles p
  JOIN accounts a ON a.id = p.account_id
  WHERE p.user_id = v_caller_id
  FOR UPDATE OF p, a;

  IF v_old_account_id IS NULL THEN
    RAISE EXCEPTION 'Caller has no profile' USING ERRCODE = '42501';
  END IF;

  IF v_old_account_id = v_inv.account_id THEN
    RAISE EXCEPTION 'You are already a member of this account'
      USING ERRCODE = '23505';
  END IF;

  IF v_old_account_owner <> v_caller_id THEN
    RAISE EXCEPTION 'You are already in a shared account; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM profiles
    WHERE account_id = v_old_account_id
      AND user_id <> v_caller_id
  ) INTO v_has_other_members;

  IF v_has_other_members THEN
    RAISE EXCEPTION 'Your account has other members; remove them or transfer ownership before joining another account'
      USING ERRCODE = '23505';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM contacts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM conversations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM broadcasts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automation_logs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automation_pending_executions WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flows WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flow_runs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM pipelines WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM deals WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM message_templates WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM tags WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM custom_fields WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM contact_notes WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM whatsapp_config WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM api_keys WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM webhook_endpoints WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM quick_replies WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM notifications WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_configs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_documents WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_chunks WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_usage_log WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM wa_web_sessions WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM wa_web_bulk_sends WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM wa_web_reminders WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM contact_consents WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM suppression_list WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM messaging_protection WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM compliance_events WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM admin_audit_logs WHERE account_id = v_old_account_id
    LIMIT 1
  ) INTO v_has_data;

  IF v_has_data THEN
    RAISE EXCEPTION 'Your account already contains data; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  END IF;

  UPDATE profiles
  SET account_id = v_inv.account_id,
      account_role = v_inv.role
  WHERE user_id = v_caller_id;

  UPDATE account_invitations
  SET accepted_at = NOW(),
      accepted_by_user_id = v_caller_id
  WHERE id = v_inv.id;

  DELETE FROM accounts WHERE id = v_old_account_id;

  RETURN v_inv.account_id;
END;
$$;

ALTER FUNCTION public.redeem_invitation(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.redeem_invitation(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.redeem_invitation(TEXT) TO authenticated;
