-- Sign-up by invite only.
--
-- The sign-up page sends the SHA-256 of the invite token as
-- `invite_hash` in the user metadata. Checked here, not only on the
-- page, because anyone can call the Supabase sign-up endpoint directly
-- with the public key. The hash cannot be used to join the team: that
-- still needs the token itself (redeem_invitation).

-- One new login per invite, so a forwarded link cannot create many.
ALTER TABLE public.account_invitations
  ADD COLUMN IF NOT EXISTS signup_used_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION public.require_signup_invite()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- Direct SQL by the database owner (maintenance, CI) is not a sign-up.
  IF session_user = 'postgres' THEN
    RETURN NEW;
  END IF;

  -- A brand-new installation has nobody who could send an invite.
  IF NOT EXISTS (SELECT 1 FROM public.accounts) THEN
    RETURN NEW;
  END IF;

  -- Rolled back together with the new user if anything later fails.
  UPDATE public.account_invitations
     SET signup_used_at = now()
   WHERE token_hash = NEW.raw_user_meta_data->>'invite_hash'
     AND accepted_at IS NULL
     AND signup_used_at IS NULL
     AND expires_at > now();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'A valid invitation is required to sign up'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  NEW.raw_user_meta_data := NEW.raw_user_meta_data - 'invite_hash';
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.require_signup_invite() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.require_signup_invite() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS require_signup_invite ON auth.users;
CREATE TRIGGER require_signup_invite
  BEFORE INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.require_signup_invite();
