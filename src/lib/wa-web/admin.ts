import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { canEditSettings, canSendMessages, type AccountRole } from '@/lib/auth/roles'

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
  'id, label, phone, display_name, status, last_error, connected_at, created_at, ai_enabled, created_by'

/** Same rule as the RLS in migration 078, for service-role queries:
 *  agents manage only the numbers they linked, admins manage all. */
export function canManageNumber(
  caller: { role: AccountRole; userId: string },
  row: { created_by: string | null }
): boolean {
  return canEditSettings(caller.role) || (canSendMessages(caller.role) && row.created_by === caller.userId)
}

/** Default name for a new number: the first free "<base> N". */
export function nextNumberLabel(base: string, taken: string[], start = 1): string {
  const used = new Set(taken)
  for (let n = start; ; n++) {
    const label = `${base.slice(0, 50)} ${n}`
    if (!used.has(label)) return label
  }
}

/** Max linked numbers per account — keeps one account from overloading the gateway. */
export const MAX_SESSIONS_PER_ACCOUNT = 20
