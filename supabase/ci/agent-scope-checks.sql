-- Migration 078: agents see their own numbers' chats, admins see all.
BEGIN;

INSERT INTO auth.users (id, email) VALUES
  ('a0000000-0000-4000-8000-000000000001', 'owner@ci.test'),
  ('a0000000-0000-4000-8000-000000000002', 'agent1@ci.test'),
  ('a0000000-0000-4000-8000-000000000003', 'agent2@ci.test'),
  ('a0000000-0000-4000-8000-000000000004', 'viewer@ci.test');

DO $$
DECLARE
  v UUID;
BEGIN
  SELECT account_id INTO v FROM profiles WHERE user_id = 'a0000000-0000-4000-8000-000000000001';
  UPDATE profiles SET account_id = v, account_role = 'agent'
  WHERE user_id IN ('a0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000003');
  UPDATE profiles SET account_id = v, account_role = 'viewer'
  WHERE user_id = 'a0000000-0000-4000-8000-000000000004';
  PERFORM set_config('ci.account', v::text, true);

  INSERT INTO wa_web_sessions (id, account_id, created_by, label, status) VALUES
    ('50000000-0000-4000-8000-000000000001', v, 'a0000000-0000-4000-8000-000000000001', 'Owner', 'connected'),
    ('50000000-0000-4000-8000-000000000002', v, 'a0000000-0000-4000-8000-000000000002', 'Agent 1', 'connected'),
    ('50000000-0000-4000-8000-000000000003', v, 'a0000000-0000-4000-8000-000000000003', 'Agent 2', 'connected');

  INSERT INTO contacts (id, user_id, account_id, phone)
  SELECT ('c0000000-0000-4000-8000-00000000000' || n)::uuid, 'a0000000-0000-4000-8000-000000000001', v, '1555000000' || n
  FROM generate_series(1, 4) n;

  -- chat n lives on number n; contact 4 has no chat
  INSERT INTO conversations (id, user_id, account_id, contact_id, wa_web_session_id)
  SELECT ('d0000000-0000-4000-8000-00000000000' || n)::uuid, 'a0000000-0000-4000-8000-000000000001', v,
         ('c0000000-0000-4000-8000-00000000000' || n)::uuid, ('50000000-0000-4000-8000-00000000000' || n)::uuid
  FROM generate_series(1, 3) n;
  INSERT INTO messages (conversation_id, sender_type, content_text, wa_web_session_id)
  SELECT ('d0000000-0000-4000-8000-00000000000' || n)::uuid, 'customer', 'on number ' || n,
         ('50000000-0000-4000-8000-00000000000' || n)::uuid
  FROM generate_series(1, 3) n;
  -- chat 2 has older history from the owner's number
  INSERT INTO messages (conversation_id, sender_type, content_text, wa_web_session_id)
  VALUES ('d0000000-0000-4000-8000-000000000002', 'customer', 'old history', '50000000-0000-4000-8000-000000000001');
  INSERT INTO wa_web_reminders (account_id, created_by, session_id, phone, message_text, send_at)
  VALUES (v, 'a0000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001', '15550000001', 'x', now());
  INSERT INTO wa_web_bulk_sends (account_id, created_by, session_id, name, message_text, status)
  VALUES (v, 'a0000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001', 'x', 'x', 'sent');
END;
$$;

CREATE FUNCTION public.ci_be(p_user TEXT) RETURNS VOID LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;
CREATE FUNCTION public.ci_expect(p_what TEXT, p_got BIGINT, p_want BIGINT) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  IF p_got IS DISTINCT FROM p_want THEN
    RAISE EXCEPTION '%: got %, expected %', p_what, p_got, p_want;
  END IF;
END;
$$;
GRANT EXECUTE ON FUNCTION public.ci_be(TEXT), public.ci_expect(TEXT, BIGINT, BIGINT) TO authenticated;

SET LOCAL ROLE authenticated;

DO $$
DECLARE
  d JSONB;
  v_owner TEXT := 'a0000000-0000-4000-8000-000000000001';
  v_agent TEXT := 'a0000000-0000-4000-8000-000000000002';
  v_agent2 TEXT := 'a0000000-0000-4000-8000-000000000003';
  v_viewer TEXT := 'a0000000-0000-4000-8000-000000000004';
  v_chat1 UUID := 'd0000000-0000-4000-8000-000000000001';
  v_rows BIGINT;
BEGIN
  -- Agent 1: own number only, contacts still shared.
  PERFORM public.ci_be(v_agent);
  PERFORM public.ci_expect('agent chats', (SELECT count(*) FROM conversations), 1);
  PERFORM public.ci_expect('agent messages', (SELECT count(*) FROM messages), 1);
  PERFORM public.ci_expect('agent numbers', (SELECT count(*) FROM wa_web_sessions), 1);
  PERFORM public.ci_expect('agent contacts', (SELECT count(*) FROM contacts), 4);
  PERFORM public.ci_expect('agent reminders', (SELECT count(*) FROM wa_web_reminders), 0);
  PERFORM public.ci_expect('agent bulk sends', (SELECT count(*) FROM wa_web_bulk_sends), 0);
  d := public.dashboard_overview(7, 'UTC');
  IF d ->> 'scope' <> 'own' THEN RAISE EXCEPTION 'agent dashboard scope is %', d ->> 'scope'; END IF;
  PERFORM public.ci_expect('agent dashboard numbers', jsonb_array_length(d -> 'numbers'), 1);
  PERFORM public.ci_expect('agent dashboard team', jsonb_array_length(d -> 'replies' -> 'team'), 1);
  PERFORM public.ci_expect('agent dashboard new chats', (d -> 'kpis' ->> 'newConversations')::bigint, 1);
  PERFORM public.ci_expect('agent dashboard incoming',
    (SELECT sum((s ->> 'incoming')::int) FROM jsonb_array_elements(d -> 'volume' -> 'series') s), 1);

  -- An agent cannot take, change or delete someone else's chat.
  UPDATE conversations SET assigned_agent_id = v_agent::uuid WHERE id = v_chat1;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  PERFORM public.ci_expect('agent took a hidden chat', v_rows, 0);
  DELETE FROM conversations WHERE id = v_chat1;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  PERFORM public.ci_expect('agent deleted a hidden chat', v_rows, 0);
  BEGIN
    INSERT INTO messages (conversation_id, sender_type, sender_id, content_text)
    VALUES (v_chat1, 'agent', v_agent::uuid, 'forged');
    RAISE EXCEPTION 'agent wrote into a hidden chat';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- A chat the agent starts is theirs, and agent_access cannot be forged.
  INSERT INTO conversations (user_id, account_id, contact_id, agent_access)
  VALUES (v_agent::uuid, current_setting('ci.account')::uuid, 'c0000000-0000-4000-8000-000000000004', ARRAY[v_agent2::uuid]);
  PERFORM public.ci_expect('agent sees the chat they started', (SELECT count(*) FROM conversations), 2);

  -- Owner sees everything.
  PERFORM public.ci_be(v_owner);
  PERFORM public.ci_expect('owner chats', (SELECT count(*) FROM conversations), 4);
  PERFORM public.ci_expect('forged access', (SELECT count(*) FROM conversations WHERE v_agent2::uuid = ANY(agent_access)), 0);
  PERFORM public.ci_expect('owner messages', (SELECT count(*) FROM messages), 4);
  PERFORM public.ci_expect('owner numbers', (SELECT count(*) FROM wa_web_sessions), 3);
  d := public.dashboard_overview(7, 'UTC');
  IF d ->> 'scope' <> 'all' THEN RAISE EXCEPTION 'owner dashboard scope is %', d ->> 'scope'; END IF;
  PERFORM public.ci_expect('owner dashboard numbers', jsonb_array_length(d -> 'numbers'), 3);
  PERFORM public.ci_expect('owner dashboard new chats', (d -> 'kpis' ->> 'newConversations')::bigint, 4);

  -- Assigning a chat shares it.
  UPDATE conversations SET assigned_agent_id = v_agent::uuid WHERE id = v_chat1;
  PERFORM public.ci_be(v_agent);
  PERFORM public.ci_expect('assigned chat visible', (SELECT count(*) FROM conversations WHERE id = v_chat1), 1);
  PERFORM public.ci_expect('assigned chat messages', (SELECT count(*) FROM messages WHERE conversation_id = v_chat1), 1);
  -- Passing it on and releasing it work, and do not lock the agent out.
  UPDATE conversations SET assigned_agent_id = v_agent2::uuid WHERE id = v_chat1;
  UPDATE conversations SET assigned_agent_id = NULL WHERE id = v_chat1;
  PERFORM public.ci_expect('still visible after release', (SELECT count(*) FROM conversations WHERE id = v_chat1), 1);
  PERFORM public.ci_be(v_agent2);
  PERFORM public.ci_expect('passed-on chat visible', (SELECT count(*) FROM conversations WHERE id = v_chat1), 1);

  -- An admin giving it to one agent takes it from the other.
  PERFORM public.ci_be(v_owner);
  UPDATE conversations SET assigned_agent_id = v_agent2::uuid WHERE id = v_chat1;
  PERFORM public.ci_be(v_agent);
  PERFORM public.ci_expect('reassigned chat hidden', (SELECT count(*) FROM conversations WHERE id = v_chat1), 0);

  -- Viewers keep their read-only view of everything.
  PERFORM public.ci_be(v_viewer);
  PERFORM public.ci_expect('viewer chats', (SELECT count(*) FROM conversations), 4);
  UPDATE conversations SET status = 'closed';
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  PERFORM public.ci_expect('viewer changed chats', v_rows, 0);

  RAISE NOTICE 'agent scope checks passed';
END;
$$;

ROLLBACK;
