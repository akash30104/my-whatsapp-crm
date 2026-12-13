import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { gatewayConfigured, gatewayStart, GatewayError } from '@/lib/wa-web/gateway'
import { MAX_SESSIONS_PER_ACCOUNT, SESSION_COLUMNS, waWebAdmin } from '@/lib/wa-web/admin'

/**
 * GET /api/wa-web/sessions — the account's QR-linked numbers (any member).
 */
export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('viewer')
    const { data, error } = await supabase
      .from('wa_web_sessions')
      .select(SESSION_COLUMNS)
      .eq('account_id', accountId)
      .order('created_at', { ascending: true })
    if (error) {
      console.error('[wa-web] list failed:', error)
      return NextResponse.json({ error: 'Could not load linked numbers.' }, { status: 500 })
    }
    return NextResponse.json({ sessions: data ?? [], gateway_configured: gatewayConfigured() })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * POST /api/wa-web/sessions { label } — add a number to link (admins).
 * Starts it on the gateway right away so a QR code is ready to scan.
 */
export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`whatsapp-admin:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)

    if (!gatewayConfigured()) {
      return NextResponse.json(
        { error: 'The WhatsApp gateway is not set up on this server (WA_GATEWAY_SECRET).' },
        { status: 503 }
      )
    }

    const body = (await request.json().catch(() => ({}))) as { label?: unknown }
    const typed = typeof body.label === 'string' ? body.label.trim() : ''
    if (typed.length > 60) {
      return NextResponse.json({ error: 'Keep the name under 60 characters.' }, { status: 400 })
    }

    const db = waWebAdmin()
    const { count } = await db
      .from('wa_web_sessions')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId)
    if ((count ?? 0) >= MAX_SESSIONS_PER_ACCOUNT) {
      return NextResponse.json(
        { error: `You can link up to ${MAX_SESSIONS_PER_ACCOUNT} numbers.` },
        { status: 400 }
      )
    }

    // The name is optional: "Number 2", "Number 3"… until the user renames it.
    const label = typed || `Number ${(count ?? 0) + 1}`

    const { data: session, error } = await db
      .from('wa_web_sessions')
      .insert({ account_id: accountId, created_by: userId, label, status: 'starting' })
      .select(SESSION_COLUMNS)
      .single()
    if (error || !session) {
      console.error('[wa-web] create failed:', error)
      return NextResponse.json({ error: 'Could not add the number.' }, { status: 500 })
    }

    try {
      await gatewayStart(session.id)
    } catch (err) {
      const message = err instanceof GatewayError ? err.message : 'The WhatsApp gateway did not respond.'
      await db
        .from('wa_web_sessions')
        .update({ status: 'disconnected', last_error: message })
        .eq('id', session.id)
        .eq('account_id', accountId)
      return NextResponse.json({ session: { ...session, status: 'disconnected', last_error: message }, error: message }, { status: 502 })
    }

    return NextResponse.json({ session }, { status: 201 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
