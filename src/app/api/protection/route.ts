import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { waWebAdmin } from '@/lib/wa-web/admin'
import { pauseCampaigns, resumeCampaigns } from '@/lib/protection/protection'

/** GET /api/protection — pause state, numbers, today's counts, recent events (any member). */
export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('viewer')
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
    const outbound = () =>
      supabase
        .from('messages')
        .select('id, conversations!inner(account_id)', { count: 'exact', head: true })
        .eq('conversations.account_id', accountId)
        .neq('sender_type', 'customer')
        .gte('created_at', since)
    const [state, numbers, events, unsubscribed, meta, sent, delivered, read, failed, bulk] = await Promise.all([
      supabase
        .from('messaging_protection')
        .select('paused, pause_kind, pause_reason, paused_at')
        .eq('account_id', accountId)
        .maybeSingle(),
      supabase.from('wa_web_sessions').select('id, label, status, last_error').eq('account_id', accountId).order('created_at'),
      supabase
        .from('compliance_events')
        .select('id, kind, severity, summary, created_at')
        .eq('account_id', accountId)
        .order('id', { ascending: false })
        .limit(20),
      supabase.from('suppression_list').select('phone', { count: 'exact', head: true }).eq('account_id', accountId),
      supabase.from('whatsapp_config').select('status').eq('account_id', accountId).maybeSingle(),
      outbound(),
      outbound().eq('status', 'delivered'),
      outbound().eq('status', 'read'),
      outbound().eq('status', 'failed'),
      supabase
        .from('wa_web_bulk_sends')
        .select('id', { count: 'exact', head: true })
        .eq('account_id', accountId)
        .in('status', ['sending', 'paused']),
    ])
    if (state.error) return NextResponse.json({ error: 'Could not load account protection.' }, { status: 500 })
    return NextResponse.json({
      paused: state.data?.paused ?? false,
      pause_kind: state.data?.pause_kind ?? null,
      pause_reason: state.data?.pause_reason ?? null,
      paused_at: state.data?.paused_at ?? null,
      numbers: numbers.data ?? [],
      events: events.data ?? [],
      meta_connected: meta.data?.status === 'connected',
      unsubscribed: unsubscribed.count ?? 0,
      last24h: {
        sent: sent.count ?? 0,
        // A read message was also delivered.
        delivered: (delivered.count ?? 0) + (read.count ?? 0),
        read: read.count ?? 0,
        failed: failed.count ?? 0,
      },
      open_bulk: bulk.count ?? 0,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** POST /api/protection { action: 'stop' (agents+) | 'resume' (admins+), note } */
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as { action?: unknown; note?: unknown }
    if (body.action !== 'stop' && body.action !== 'resume') {
      return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
    }
    const { accountId, userId } = await requireRole(body.action === 'resume' ? 'admin' : 'agent')
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : ''
    if (body.action === 'stop') {
      // Not rate limited: the emergency stop must always work.
      await pauseCampaigns(waWebAdmin(), {
        accountId,
        userId,
        kind: 'manual',
        reason: note || 'Emergency stop pressed.',
      })
      return NextResponse.json({ ok: true })
    }
    const limit = checkRateLimit(`protection:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)
    if (note.length < 5) {
      return NextResponse.json({ error: 'Write what you checked before resuming.' }, { status: 400 })
    }
    await resumeCampaigns(waWebAdmin(), { accountId, userId, note })
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
