-- Run as supabase_auth_admin, the role Supabase Auth creates users with.
DO $$
DECLARE
  v_meta JSONB;
  v_case RECORD;
BEGIN
  IF session_user <> 'supabase_auth_admin' THEN
    RAISE EXCEPTION 'run this as supabase_auth_admin, not %', session_user;
  END IF;

  INSERT INTO auth.users (id, email, raw_user_meta_data)
  VALUES (gen_random_uuid(), 'invited@ci.test', '{"full_name":"Invited","invite_hash":"ci-valid"}')
  RETURNING raw_user_meta_data INTO v_meta;
  IF v_meta <> '{"full_name":"Invited"}' THEN
    RAISE EXCEPTION 'invite hash was kept in the user metadata: %', v_meta;
  END IF;

  FOR v_case IN
    SELECT * FROM (VALUES
      ('no metadata', NULL::jsonb),
      ('no invite', '{"full_name":"Stranger"}'),
      ('unknown invite', '{"invite_hash":"nope"}'),
      ('expired invite', '{"invite_hash":"ci-expired"}'),
      ('accepted invite', '{"invite_hash":"ci-accepted"}'),
      ('second sign-up with one invite', '{"invite_hash":"ci-valid"}')) AS c(name, meta)
  LOOP
    BEGIN
      INSERT INTO auth.users (id, email, raw_user_meta_data)
      VALUES (gen_random_uuid(), 'blocked@ci.test', v_case.meta);
    EXCEPTION WHEN insufficient_privilege THEN
      IF SQLERRM <> 'A valid invitation is required to sign up' THEN RAISE; END IF;
      CONTINUE;
    END;
    RAISE EXCEPTION 'sign-up was allowed with: %', v_case.name;
  END LOOP;
END $$;
