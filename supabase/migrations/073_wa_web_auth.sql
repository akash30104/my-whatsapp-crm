-- WhatsApp login data (Signal keys + creds) for QR-linked numbers, so the
-- wa-gateway can run on hosts whose disk is wiped on restart (Render free)
-- without asking for a new QR scan. Only the gateway reads or writes it,
-- with the service-role key: RLS is on with no policies and signed-in
-- users get no grants at all. Rows go when the number is removed.
CREATE TABLE IF NOT EXISTS wa_web_auth (
  session_id UUID NOT NULL REFERENCES wa_web_sessions(id) ON DELETE CASCADE,
  key TEXT NOT NULL CHECK (char_length(key) BETWEEN 1 AND 300),
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (session_id, key)
);

ALTER TABLE wa_web_auth ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON wa_web_auth FROM anon, authenticated;

DROP TRIGGER IF EXISTS set_wa_web_auth_updated_at ON wa_web_auth;
CREATE TRIGGER set_wa_web_auth_updated_at
  BEFORE UPDATE ON wa_web_auth
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
