-- Run as postgres, before invite-signup-checks.sql.
INSERT INTO auth.users (id, email) VALUES ('90000000-0000-4000-8000-000000000001', 'invite-owner@ci.test');
INSERT INTO account_invitations (account_id, token_hash, role, expires_at, accepted_at)
SELECT p.account_id, v.hash, 'agent', now() + v.ttl, v.accepted
  FROM profiles p,
       (VALUES ('ci-valid', interval '1 day', NULL::timestamptz),
               ('ci-expired', interval '-1 day', NULL),
               ('ci-accepted', interval '1 day', now())) AS v(hash, ttl, accepted)
 WHERE p.user_id = '90000000-0000-4000-8000-000000000001';
