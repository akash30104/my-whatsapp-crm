import { NextResponse, after } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { waWebAdmin } from '@/lib/wa-web/admin'
import { runBulkSend } from '@/lib/wa-web/bulk'
import { campaignsPaused, PAUSED_MESSAGE } from '@/lib/protection/protection'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** POST /api/wa-web/bulk/:id { action: 'cancel' | 'resume' } (agents+). */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')
    const limit = checkRateLimit(`wa-web-bulk:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)
    const { id } = await params
    if (!UUID_RE.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const { action } = (await request.json().catch(() => ({}))) as { action?: string }

    const db = waWebAdmin()
    // Read as the caller: RLS hides bulk sends an agent has no part in.
    const { data: bulk } = await supabase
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
      if (await campaignsPaused(db, accountId)) return NextResponse.json({ error: PAUSED_MESSAGE }, { status: 409 })
      // The lease is left alone: if the old runner is still in its gap it
      // simply carries on, so two runners never send the same list.
      await db
        .from('wa_web_bulk_sends')
        .update({ status: 'sending', last_error: null })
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
