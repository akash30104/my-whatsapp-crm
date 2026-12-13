-- WhatsApp numbers linked by QR code through the wa-gateway (WhatsApp Web
-- protocol), as an alternative to Meta's Cloud API. An account can link
-- several numbers; all their chats land in the same inbox.
--
-- Security model:
--   - account members may READ their account's rows (status, phone, label)
--   - only the server (service role) writes: INSERT/UPDATE/DELETE are
--     revoked from anon and authenticated, like whatsapp_config (067)
--   - no login secrets are stored here: the gateway keeps them on its own disk

CREATE TABLE IF NOT EXISTS wa_web_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  -- Who linked it. Used as the audit user on rows the webhook creates;
  -- falls back to the account owner if that person is removed.
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  label TEXT NOT NULL CHECK (char_length(label) BETWEEN 1 AND 60),
  phone TEXT,
  display_name TEXT,
  status TEXT NOT NULL DEFAULT 'starting'
    CHECK (status IN ('starting', 'qr', 'connected', 'disconnected', 'logged_out')),
  last_error TEXT,
  connected_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_wa_web_sessions_account ON wa_web_sessions(account_id);
CREATE INDEX IF NOT EXISTS idx_wa_web_sessions_phone ON wa_web_sessions(phone) WHERE phone IS NOT NULL;

ALTER TABLE wa_web_sessions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS wa_web_sessions_select ON wa_web_sessions;
CREATE POLICY wa_web_sessions_select ON wa_web_sessions
  FOR SELECT USING (is_account_member(account_id));
REVOKE INSERT, UPDATE, DELETE ON wa_web_sessions FROM anon, authenticated;

DROP TRIGGER IF EXISTS set_updated_at ON wa_web_sessions;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON wa_web_sessions
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- Which linked number a chat lives on (the number the customer last wrote
-- to). NULL = the Meta Cloud API number. Replies go out the same way.
ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS wa_web_session_id UUID REFERENCES wa_web_sessions(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_conversations_wa_web_session
  ON conversations(wa_web_session_id) WHERE wa_web_session_id IS NOT NULL;

-- Which linked number carried each message (NULL = Meta Cloud API).
ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS wa_web_session_id UUID REFERENCES wa_web_sessions(id) ON DELETE SET NULL;

-- Joining a team by invite deletes the joiner's old, empty account. A
-- linked number counts as data, so the same guard as migration 047 now
-- also looks at wa_web_sessions (otherwise the delete would cascade and
-- silently drop a linked number). Body otherwise identical to 047.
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
