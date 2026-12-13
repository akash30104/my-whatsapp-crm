-- Bulk text messages sent through a QR-linked number (wa-gateway).
-- Kept apart from `broadcasts`, whose engine and resume job only send
-- Meta templates. Members can read progress; all writes go through the
-- server (service role), which paces the sends.
CREATE TABLE IF NOT EXISTS wa_web_bulk_sends (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  session_id UUID REFERENCES wa_web_sessions(id) ON DELETE SET NULL,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  message_text TEXT NOT NULL CHECK (char_length(message_text) BETWEEN 1 AND 4096),
  status TEXT NOT NULL DEFAULT 'sending'
    CHECK (status IN ('sending', 'paused', 'sent', 'failed', 'cancelled')),
  total_recipients INTEGER NOT NULL DEFAULT 0,
  sent_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  -- Whoever holds an unexpired lease is the one sending; a sender that
  -- died (server restart) lets it lapse and the per-minute job resumes.
  lease_until TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_wa_web_bulk_sends_account ON wa_web_bulk_sends(account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wa_web_bulk_sends_active ON wa_web_bulk_sends(status) WHERE status = 'sending';

CREATE TABLE IF NOT EXISTS wa_web_bulk_recipients (
  id BIGSERIAL PRIMARY KEY,
  bulk_id UUID NOT NULL REFERENCES wa_web_bulk_sends(id) ON DELETE CASCADE,
  contact_id UUID REFERENCES contacts(id) ON DELETE SET NULL,
  phone TEXT NOT NULL,
  name TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  error TEXT,
  wa_message_id TEXT,
  sent_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_wa_web_bulk_recipients_pending
  ON wa_web_bulk_recipients(bulk_id, id) WHERE status = 'pending';

ALTER TABLE wa_web_bulk_sends ENABLE ROW LEVEL SECURITY;
ALTER TABLE wa_web_bulk_recipients ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Members read bulk sends" ON wa_web_bulk_sends;
CREATE POLICY "Members read bulk sends" ON wa_web_bulk_sends
  FOR SELECT USING (is_account_member(account_id));
DROP POLICY IF EXISTS "Members read bulk recipients" ON wa_web_bulk_recipients;
CREATE POLICY "Members read bulk recipients" ON wa_web_bulk_recipients
  FOR SELECT USING (EXISTS (
    SELECT 1 FROM wa_web_bulk_sends b
    WHERE b.id = wa_web_bulk_recipients.bulk_id AND is_account_member(b.account_id)
  ));
REVOKE INSERT, UPDATE, DELETE ON wa_web_bulk_sends FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON wa_web_bulk_recipients FROM anon, authenticated;

DROP TRIGGER IF EXISTS set_wa_web_bulk_sends_updated_at ON wa_web_bulk_sends;
CREATE TRIGGER set_wa_web_bulk_sends_updated_at
  BEFORE UPDATE ON wa_web_bulk_sends
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- A bulk send counts as account data for the invite guard (see 072).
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
