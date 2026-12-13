import { NextResponse, after } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { waWebAdmin } from '@/lib/wa-web/admin'
import { runBulkSend } from '@/lib/wa-web/bulk'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** POST /api/wa-web/bulk/:id { action: 'cancel' | 'resume' } (agents+). */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { accountId, userId } = await requireRole('agent')
    const limit = checkRateLimit(`wa-web-bulk:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)
    const { id } = await params
    if (!UUID_RE.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const { action } = (await request.json().catch(() => ({}))) as { action?: string }

    const db = waWebAdmin()
    const { data: bulk } = await db
      .from('wa_web_bulk_sends')
      .select('id, status')
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle()
    if (!bulk) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    if (action === 'cancel') {
      if (bulk.status !== 'sending' && bulk.status !== 'paused') return NextResponse.json({ ok: true })
      await db
        .from('wa_web_bulk_sends')
        .update({ status: 'cancelled', finished_at: new Date().toISOString() })
        .eq('id', id)
        .eq('account_id', accountId)
      return NextResponse.json({ ok: true })
    }
    if (action === 'resume') {
      if (bulk.status !== 'paused') return NextResponse.json({ error: 'Only a paused bulk message can be resumed.' }, { status: 409 })
      await db
        .from('wa_web_bulk_sends')
        .update({ status: 'sending', last_error: null, lease_until: null })
        .eq('id', id)
        .eq('account_id', accountId)
      after(() => runBulkSend(db, id).catch((err) => console.error('[wa-web] bulk resume failed:', err)))
      return NextResponse.json({ ok: true })
    }
    return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
