import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { gatewayConfigured, gatewayStart, GatewayError } from '@/lib/wa-web/gateway'
import { MAX_SESSIONS_PER_ACCOUNT, SESSION_COLUMNS, canManageNumber, nextNumberLabel, waWebAdmin } from '@/lib/wa-web/admin'

/**
 * GET /api/wa-web/sessions — the QR-linked numbers the caller may see:
 * agents their own (RLS, migration 078), everyone else all of them.
 * `can_manage` says whether the caller may link, unlink or send from it.
 */
export async function GET() {
  try {
    const { supabase, accountId, role, userId } = await requireRole('viewer')
    const { data, error } = await supabase
      .from('wa_web_sessions')
      .select(SESSION_COLUMNS)
      .eq('account_id', accountId)
      .order('created_at', { ascending: true })
    if (error) {
      console.error('[wa-web] list failed:', error)
      return NextResponse.json({ error: 'Could not load linked numbers.' }, { status: 500 })
    }
    const { data: people } = await supabase
      .from('profiles')
      .select('user_id, full_name')
      .eq('account_id', accountId)
    const names = new Map((people ?? []).map((p) => [p.user_id, p.full_name]))
    const sessions = (data ?? []).map(({ created_by, ...s }) => ({
      ...s,
      owner_name: (created_by && names.get(created_by)) || null,
      can_manage: canManageNumber({ role, userId }, { created_by }),
    }))
    return NextResponse.json({ sessions, gateway_configured: gatewayConfigured() })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * POST /api/wa-web/sessions { label } — add a number to link (agents+).
 * It belongs to whoever adds it: an agent then sees only its chats.
 * Starts it on the gateway right away so a QR code is ready to scan.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId, role } = await requireRole('agent')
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
    const { data: existing } = await db.from('wa_web_sessions').select('label').eq('account_id', accountId)
    const labels = (existing ?? []).map((s) => s.label as string)
    if (labels.length >= MAX_SESSIONS_PER_ACCOUNT) {
      return NextResponse.json(
        { error: `You can link up to ${MAX_SESSIONS_PER_ACCOUNT} numbers.` },
        { status: 400 }
      )
    }

    // The name is optional. An agent's number is named after them, so
    // admins can tell the numbers apart.
    let label = typed
    if (!label) {
      const { data: me } =
        role === 'agent'
          ? await supabase.from('profiles').select('full_name').eq('user_id', userId).maybeSingle()
          : { data: null }
      const base = (me?.full_name as string | undefined)?.trim() || 'Number'
      label = nextNumberLabel(base, labels, base === 'Number' ? labels.length + 1 : 1)
    }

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
