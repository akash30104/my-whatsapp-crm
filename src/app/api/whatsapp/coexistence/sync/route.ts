import { NextResponse } from 'next/server'
import { createClient as createAdminClient } from '@supabase/supabase-js'
import {
  ForbiddenError,
  UnauthorizedError,
  requireRole,
  toErrorResponse,
} from '@/lib/auth/account'
import { decrypt } from '@/lib/whatsapp/encryption'
import { startCoexistenceSync } from '@/lib/whatsapp/coexistence-sync'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _adminClient: any = null
function supabaseAdmin() {
  if (!_adminClient) {
    _adminClient = createAdminClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    )
  }
  return _adminClient
}

/**
 * POST /api/whatsapp/coexistence/sync
 *
 * Retry the contact / chat-history copy for a coexistence number when
 * the automatic request right after connecting failed. Each sync type is
 * requested at most once and only within 24 hours of onboarding — the
 * helper enforces both, so pressing the button twice is harmless.
 */
export async function POST() {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')

    const limit = checkRateLimit(`whatsapp-admin:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)

    const { data: config, error } = await supabase
      .from('whatsapp_config')
      .select(
        'id, account_id, phone_number_id, access_token, onboarding_method, coexistence_onboarded_at, contacts_sync_requested_at, history_sync_requested_at'
      )
      .eq('account_id', accountId)
      .maybeSingle()

    if (error) {
      console.error('Error fetching whatsapp_config:', error)
      return NextResponse.json({ error: t('whatsappConfig.fetchFailed') }, { status: 500 })
    }
    if (!config || config.onboarding_method !== 'coexistence') {
      return NextResponse.json({ error: t('embeddedSignup.notCoexistence') }, { status: 400 })
    }

    let accessToken: string
    try {
      accessToken = decrypt(config.access_token)
    } catch {
      return NextResponse.json({ error: t('whatsappConfig.tokenCorrupted') }, { status: 400 })
    }

    const sync = await startCoexistenceSync(supabaseAdmin(), config, accessToken)
    return NextResponse.json({ sync })
  } catch (error) {
    if (error instanceof UnauthorizedError || error instanceof ForbiddenError) {
      return toErrorResponse(error)
    }
    console.error('Error in coexistence sync POST:', error)
    return NextResponse.json({ error: t('common.internalServerError') }, { status: 500 })
  }
}
