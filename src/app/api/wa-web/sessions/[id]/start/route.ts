import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { gatewayStart, GatewayError } from '@/lib/wa-web/gateway'
import { waWebAdmin } from '@/lib/wa-web/admin'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * POST /api/wa-web/sessions/:id/start — reconnect a number, or show a new
 * QR code if it was unlinked from the phone (admins).
 */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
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
      const live = await gatewayStart(id)
      await db
        .from('wa_web_sessions')
        .update({ status: live.status, last_error: null })
        .eq('id', id)
        .eq('account_id', accountId)
      return NextResponse.json({ live: { status: live.status, qr: live.qr } })
    } catch (err) {
      const message = err instanceof GatewayError ? err.message : 'The WhatsApp gateway did not respond.'
      return NextResponse.json({ error: message }, { status: 502 })
    }
  } catch (err) {
    return toErrorResponse(err)
  }
}
