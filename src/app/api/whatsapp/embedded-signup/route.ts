import { NextResponse } from 'next/server'
import { createClient as createAdminClient } from '@supabase/supabase-js'
import {
  ForbiddenError,
  UnauthorizedError,
  requireRole,
  toErrorResponse,
} from '@/lib/auth/account'
import {
  exchangeEmbeddedSignupCode,
  listWabaPhoneNumbers,
  registerPhoneNumber,
  subscribeWabaToApp,
  verifyPhoneNumber,
} from '@/lib/whatsapp/meta-api'
import {
  explainMetaError,
  metaErrorPayload,
  type MetaConnectStep,
  type MetaErrorContext,
} from '@/lib/whatsapp/meta-error-explain'
import { isNumericMetaId, phoneNumberBelongsToWaba } from '@/lib/whatsapp/waba-pairing'
import { encrypt } from '@/lib/whatsapp/encryption'
import { parseAppSecrets } from '@/lib/whatsapp/webhook-signature'
import { metaApiVersion } from '@/lib/whatsapp/meta-version'
import { startCoexistenceSync } from '@/lib/whatsapp/coexistence-sync'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

// Service-role client — same reason as /api/whatsapp/config: RLS hides
// other accounts' rows, and spotting a number claimed elsewhere needs them.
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
 * Embedded Signup needs the Meta App ID, the app secret (server only, to
 * swap the code for a token) and a Facebook Login for Business
 * configuration id. When any is missing the button is hidden.
 */
function signupSettings() {
  const appId = process.env.META_APP_ID?.trim() || ''
  const configId = process.env.META_EMBEDDED_SIGNUP_CONFIG_ID?.trim() || ''
  // With several apps listed (docs/multi-waba.md) the first secret is
  // the one belonging to META_APP_ID.
  const appSecret = parseAppSecrets(process.env.META_APP_SECRET)[0] ?? ''
  return { appId, configId, appSecret, enabled: !!(appId && configId && appSecret) }
}

function metaFailure(err: unknown, step: MetaConnectStep, ctx: MetaErrorContext) {
  const explained = explainMetaError(err, step, ctx)
  console.error(`[whatsapp/embedded-signup] Meta ${step} failed:`, explained.metaMessage, {
    code: explained.code,
    subcode: explained.subcode,
    fbtrace_id: explained.fbtraceId,
  })
  return NextResponse.json(
    { error: explained.summary, meta: metaErrorPayload(explained) },
    { status: explained.httpStatus },
  )
}

/**
 * GET /api/whatsapp/embedded-signup
 *
 * Public, non-secret values the "Connect with WhatsApp" button needs to
 * open Meta's popup. Never returns the app secret.
 */
export async function GET() {
  try {
    await requireRole('admin')
    const { appId, configId, enabled } = signupSettings()
    return NextResponse.json({
      enabled,
      app_id: enabled ? appId : null,
      config_id: enabled ? configId : null,
      graph_version: metaApiVersion(),
    })
  } catch (error) {
    if (error instanceof UnauthorizedError || error instanceof ForbiddenError) {
      return toErrorResponse(error)
    }
    console.error('Error in embedded-signup GET:', error)
    return NextResponse.json({ error: t('common.internalServerError') }, { status: 500 })
  }
}

/**
 * POST /api/whatsapp/embedded-signup
 *
 * Body: { code, waba_id, phone_number_id?, coexistence: boolean, pin? }
 *
 *   code            — FB.login authResponse.code (about 5 minutes valid)
 *   waba_id         — from the WA_EMBEDDED_SIGNUP message event
 *   phone_number_id — from the event when Meta sends it; otherwise the
 *                     single number under the WABA is used
 *   coexistence     — true for FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING
 *                     (number stays on the WhatsApp Business app)
 *   pin             — 6-digit two-step PIN, only for a brand-new number
 *
 * Same checks as the manual form (number not claimed by another account,
 * number belongs to the WABA, token verified with Meta, WABA subscribed
 * to the app), and the token is stored encrypted the same way.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')

    const limit = checkRateLimit(`whatsapp-admin:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)

    const settings = signupSettings()
    if (!settings.enabled) {
      return NextResponse.json({ error: t('embeddedSignup.notConfigured') }, { status: 503 })
    }

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    const code = typeof body?.code === 'string' ? body.code.trim() : ''
    const wabaId = typeof body?.waba_id === 'string' ? body.waba_id.trim() : ''
    const requestedPhoneId =
      typeof body?.phone_number_id === 'string' ? body.phone_number_id.trim() : ''
    const coexistence = body?.coexistence === true
    const pin = typeof body?.pin === 'string' ? body.pin.trim() : ''

    if (!code || code.length > 2048) {
      return NextResponse.json({ error: t('embeddedSignup.missingCode') }, { status: 400 })
    }
    if (!isNumericMetaId(wabaId)) {
      return NextResponse.json(
        { error: t('whatsappConfig.wabaIdDigits'), field: 'waba_id' },
        { status: 400 }
      )
    }
    if (requestedPhoneId && !isNumericMetaId(requestedPhoneId)) {
      return NextResponse.json(
        { error: t('whatsappConfig.phoneIdDigits'), field: 'phone_number_id' },
        { status: 400 }
      )
    }
    if (pin && !/^\d{6}$/.test(pin)) {
      return NextResponse.json({ error: t('whatsappConfig.pinDigits') }, { status: 400 })
    }

    // 1. Code → business access token (server-to-server).
    let accessToken: string
    try {
      accessToken = await exchangeEmbeddedSignupCode({
        code,
        appId: settings.appId,
        appSecret: settings.appSecret,
      })
    } catch (err) {
      return metaFailure(err, 'exchange_code', { wabaId })
    }

    // 2. Which number? Must live under the WABA Meta just gave us.
    let wabaNumbers
    try {
      wabaNumbers = await listWabaPhoneNumbers({ wabaId, accessToken })
    } catch (err) {
      return metaFailure(err, 'waba_phone_numbers', { wabaId })
    }
    let phoneNumberId = requestedPhoneId
    if (!phoneNumberId) {
      if (wabaNumbers.length !== 1) {
        return NextResponse.json(
          { error: t('embeddedSignup.pickNumber', { count: wabaNumbers.length }) },
          { status: 400 }
        )
      }
      phoneNumberId = wabaNumbers[0].id
    } else if (!phoneNumberBelongsToWaba(wabaNumbers, phoneNumberId)) {
      return NextResponse.json(
        { error: t('embeddedSignup.numberNotInWaba'), field: 'phone_number_id' },
        { status: 400 }
      )
    }
    const metaCtx: MetaErrorContext = { phoneNumberId, wabaId }

    // 3. One number ↔ one account (issue #136, same as the manual form).
    const { data: claimed, error: claimedError } = await supabaseAdmin()
      .from('whatsapp_config')
      .select('account_id')
      .eq('phone_number_id', phoneNumberId)
      .neq('account_id', accountId)
      .maybeSingle()
    if (claimedError) {
      console.error('Error checking phone_number_id ownership:', claimedError)
      return NextResponse.json({ error: t('whatsappConfig.validateFailed') }, { status: 500 })
    }
    if (claimed) {
      return NextResponse.json(
        { error: t('whatsappConfig.numberLinkedElsewhere') },
        { status: 409 }
      )
    }

    // 4. The token really works for this number.
    let phoneInfo
    try {
      phoneInfo = await verifyPhoneNumber({ phoneNumberId, accessToken })
    } catch (err) {
      return metaFailure(err, 'verify_number', metaCtx)
    }

    // 5. Registration. A coexistence number is already registered by
    //    the WhatsApp Business app — Meta says to skip /register for it.
    //    A brand-new number is registered when a PIN was supplied, like
    //    the manual form; without one it is left for later.
    const nowIso = new Date().toISOString()
    let registeredAt: string | null = coexistence ? nowIso : null
    let registrationError: string | null = null
    if (!coexistence && pin) {
      try {
        await registerPhoneNumber({ phoneNumberId, accessToken, pin })
        registeredAt = nowIso
      } catch (err) {
        registrationError = explainMetaError(err, 'register', metaCtx).summary
      }
    }

    // 6. Webhook delivery for this WABA. Without it nothing arrives.
    try {
      await subscribeWabaToApp({ wabaId, accessToken })
    } catch (err) {
      return metaFailure(err, 'subscribe_waba', metaCtx)
    }

    // 7. Save. Token encrypted at rest, exactly like the manual form.
    let encryptedAccessToken: string
    try {
      encryptedAccessToken = encrypt(accessToken)
    } catch (err) {
      console.error('Encryption failed:', err instanceof Error ? err.message : err)
      return NextResponse.json({ error: t('whatsappConfig.encryptFailed') }, { status: 500 })
    }

    const { data: existing } = await supabase
      .from('whatsapp_config')
      .select('id, phone_number_id, coexistence_onboarded_at, contacts_sync_requested_at, history_sync_requested_at')
      .eq('account_id', accountId)
      .maybeSingle()

    // Reconnecting the same coexistence number keeps the original
    // onboarding time and sync markers: Meta allows each sync once.
    const sameCoexNumber =
      coexistence && existing?.phone_number_id === phoneNumberId && !!existing?.coexistence_onboarded_at

    const row = {
      phone_number_id: phoneNumberId,
      waba_id: wabaId,
      access_token: encryptedAccessToken,
      status: registrationError ? 'disconnected' : 'connected',
      connected_at: registrationError ? null : nowIso,
      registered_at: registeredAt,
      subscribed_apps_at: nowIso,
      last_registration_error: registrationError,
      onboarding_method: coexistence ? 'coexistence' : 'embedded_signup',
      coexistence_onboarded_at: coexistence
        ? sameCoexNumber
          ? existing.coexistence_onboarded_at
          : nowIso
        : null,
      contacts_sync_requested_at: sameCoexNumber ? existing.contacts_sync_requested_at : null,
      history_sync_requested_at: sameCoexNumber ? existing.history_sync_requested_at : null,
      history_sync_progress: sameCoexNumber ? undefined : null,
      history_sync_error: sameCoexNumber ? undefined : null,
      updated_at: nowIso,
    }

    let saved: {
      id: string
      account_id: string
      phone_number_id: string
      coexistence_onboarded_at: string | null
      contacts_sync_requested_at: string | null
      history_sync_requested_at: string | null
    } | null = null
    const selectCols =
      'id, account_id, phone_number_id, coexistence_onboarded_at, contacts_sync_requested_at, history_sync_requested_at'
    if (existing) {
      const { data, error } = await supabaseAdmin()
        .from('whatsapp_config')
        .update(row)
        .eq('account_id', accountId)
        .select(selectCols)
        .single()
      if (error) {
        console.error('Error updating whatsapp_config:', error)
        return NextResponse.json({ error: t('whatsappConfig.updateFailed') }, { status: 500 })
      }
      saved = data
    } else {
      const { data, error } = await supabaseAdmin()
        .from('whatsapp_config')
        .insert({ account_id: accountId, user_id: userId, ...row })
        .select(selectCols)
        .single()
      if (error) {
        console.error('Error inserting whatsapp_config:', error)
        return NextResponse.json({ error: t('whatsappConfig.saveFailed') }, { status: 500 })
      }
      saved = data
    }

    // 8. Coexistence: ask Meta for contacts + history now, inside the
    //    24-hour window. A failure here does not undo the connection —
    //    the settings page offers a retry while the window is open.
    let sync = null
    if (coexistence && saved) {
      sync = await startCoexistenceSync(supabaseAdmin(), saved, accessToken)
    }

    return NextResponse.json({
      success: !registrationError,
      saved: true,
      coexistence,
      registered: registeredAt != null,
      registration_error: registrationError,
      phone_info: phoneInfo,
      sync,
    })
  } catch (error) {
    if (error instanceof UnauthorizedError || error instanceof ForbiddenError) {
      return toErrorResponse(error)
    }
    console.error('Error in embedded-signup POST:', error)
    return NextResponse.json({ error: t('common.internalServerError') }, { status: 500 })
  }
}
