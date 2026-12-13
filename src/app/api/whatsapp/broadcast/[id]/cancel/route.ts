// POST /api/whatsapp/broadcast/[id]/cancel
//
// Stops a broadcast that is sending (or scheduled). Clears the delivery
// lease so a send loop in the browser stops at its next batch, and the
// server-side loop (resume) stops at its next recipient. Recipients
// still waiting are marked failed with "Cancelled"; messages already
// sent cannot be recalled.

import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')
    const limit = checkRateLimit(`broadcast-cancel:${userId}`, RATE_LIMITS.broadcast)
    if (!limit.success) return rateLimitResponse(limit)

    const { id } = await params
    if (!UUID_RE.test(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    const { data: stopped, error } = await supabase
      .from('broadcasts')
      .update({ status: 'failed', delivery_lease_until: null })
      .eq('id', id)
      .eq('account_id', accountId)
      .in('status', ['sending', 'scheduled'])
      .select('id')
    if (error) return NextResponse.json({ error: 'Could not cancel the broadcast.' }, { status: 500 })
    if (!stopped || stopped.length === 0) {
      return NextResponse.json({ error: 'Only a broadcast that is sending or scheduled can be cancelled.' }, { status: 409 })
    }

    const { data: cancelled } = await supabase
      .from('broadcast_recipients')
      .update({ status: 'failed', error_message: 'Cancelled' })
      .eq('broadcast_id', id)
      .eq('status', 'pending')
      .select('id')

    return NextResponse.json({ ok: true, cancelled: cancelled?.length ?? 0 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
