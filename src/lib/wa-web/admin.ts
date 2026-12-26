import { createClient, type SupabaseClient } from '@supabase/supabase-js'

// Service-role client for wa_web_sessions writes (INSERT/UPDATE/DELETE are
// revoked from signed-in users by migration 072) and for the gateway
// webhook, which has no user session. Every query filters by account_id.
let client: SupabaseClient | null = null
export function waWebAdmin(): SupabaseClient {
  if (!client) {
    client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
  }
  return client
}

export const SESSION_COLUMNS =
  'id, label, phone, display_name, status, last_error, connected_at, created_at, ai_enabled'

/** Max linked numbers per account — keeps one account from overloading the gateway. */
export const MAX_SESSIONS_PER_ACCOUNT = 20
