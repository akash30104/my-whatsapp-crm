import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { gatewayLogout, gatewayStatus, GatewayError } from '@/lib/wa-web/gateway'
import { SESSION_COLUMNS, waWebAdmin } from '@/lib/wa-web/admin'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

type Params = { params: Promise<{ id: string }> }

/**
 * GET /api/wa-web/sessions/:id — live status plus the QR code to scan
 * (admins only: the QR code links a phone to this account).
 */
export async function GET(_request: Request, { params }: Params) {
  try {
    const { accountId } = await requireRole('admin')
    const { id } = await params
    if (!UUID_RE.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    const { data: session } = await waWebAdmin()
      .from('wa_web_sessions')
      .select(SESSION_COLUMNS)
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle()
    if (!session) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    try {
      const live = await gatewayStatus(id)
      return NextResponse.json({
        session,
        live: { status: live.status, qr: live.qr, phone: live.phone, error: live.error },
      })
    } catch (err) {
      const message = err instanceof GatewayError ? err.message : 'The WhatsApp gateway did not respond.'
      return NextResponse.json({ session, live: null, gateway_error: message })
    }
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * DELETE /api/wa-web/sessions/:id — unlink the number (logs the CRM out
 * of that WhatsApp) and remove it. Its chats stay in the inbox; replies
 * to them then need a linked number again.
 */
export async function DELETE(_request: Request, { params }: Params) {
  try {
    const { accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`whatsapp-admin:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)
    const { id } = await params
    if (!UUID_RE.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    const db = waWebAdmin()
    const { data: session } = await db
      .from('wa_web_sessions')
      .select('id')
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle()
    if (!session) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    try {
      await gatewayLogout(id)
    } catch (err) {
      // Still remove it here; the gateway forgets unknown sessions anyway.
      console.warn('[wa-web] gateway logout failed:', err instanceof Error ? err.message : err)
    }

    const { error } = await db.from('wa_web_sessions').delete().eq('id', id).eq('account_id', accountId)
    if (error) {
      console.error('[wa-web] delete failed:', error)
      return NextResponse.json({ error: 'Could not remove the number.' }, { status: 500 })
    }
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
