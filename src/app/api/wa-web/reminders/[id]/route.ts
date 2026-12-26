import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { waWebAdmin } from '@/lib/wa-web/admin'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

async function guard(params: Promise<{ id: string }>) {
  const { supabase, accountId, userId } = await requireRole('agent')
  const limit = checkRateLimit(`wa-web-reminders:${userId}`, RATE_LIMITS.whatsappAdmin)
  const { id } = await params
  // Read as the caller: RLS hides reminders an agent has no part in.
  const { data } = UUID_RE.test(id)
    ? await supabase.from('wa_web_reminders').select('id').eq('id', id).eq('account_id', accountId).maybeSingle()
    : { data: null }
  return { accountId, limit, id, visible: !!data }
}

/** POST /api/wa-web/reminders/:id { action: 'cancel' } (agents+). */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { accountId, limit, id, visible } = await guard(params)
    if (!limit.success) return rateLimitResponse(limit)
    if (!visible) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const { action } = (await request.json().catch(() => ({}))) as { action?: string }
    if (action !== 'cancel') return NextResponse.json({ error: 'Unknown action' }, { status: 400 })

    const { data } = await waWebAdmin()
      .from('wa_web_reminders')
      .update({ status: 'cancelled', claimed_at: null })
      .eq('id', id)
      .eq('account_id', accountId)
      .eq('status', 'scheduled')
      .select('id')
    if (!data || data.length === 0) {
      return NextResponse.json({ error: 'Only a scheduled reminder can be cancelled.' }, { status: 409 })
    }
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** DELETE /api/wa-web/reminders/:id — remove it from the list (agents+). */
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { accountId, limit, id, visible } = await guard(params)
    if (!limit.success) return rateLimitResponse(limit)
    if (!visible) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const { data } = await waWebAdmin()
      .from('wa_web_reminders')
      .delete()
      .eq('id', id)
      .eq('account_id', accountId)
      .neq('status', 'sending')
      .select('id')
    if (!data || data.length === 0) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
