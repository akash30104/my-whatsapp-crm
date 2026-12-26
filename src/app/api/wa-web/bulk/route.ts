import { NextResponse, after } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { loadLinkedSession } from '@/lib/wa-web/channel'
import { canManageNumber, waWebAdmin } from '@/lib/wa-web/admin'
import { MAX_BULK_RECIPIENTS, runBulkSend } from '@/lib/wa-web/bulk'
import { fetchAllInChunks } from '@/lib/supabase/paged-query'
import { campaignsPaused, logComplianceEvent, PAUSED_MESSAGE, phoneKey, screenPhones } from '@/lib/protection/protection'

export const maxDuration = 300

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** GET /api/wa-web/bulk — the account's recent bulk sends (agents: their own, by RLS). */
export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('viewer')
    const { data, error } = await supabase
      .from('wa_web_bulk_sends')
      .select('id, name, message_text, status, total_recipients, sent_count, failed_count, last_error, session_id, created_at, finished_at')
      .eq('account_id', accountId)
      .order('created_at', { ascending: false })
      .limit(30)
    if (error) return NextResponse.json({ error: 'Could not load bulk messages.' }, { status: 500 })
    return NextResponse.json({ sends: data ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * POST /api/wa-web/bulk { session_id, name, message, contact_ids[], check? }
 * check: true only counts (sends nothing), for the confirm step.
 * Queues a paced bulk text send through a linked number (agents+).
 */
export async function POST(request: Request) {
  try {
    const { accountId, role, userId } = await requireRole('agent')
    const limit = checkRateLimit(`wa-web-bulk:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
    const sessionId = typeof body.session_id === 'string' ? body.session_id : ''
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    const message = typeof body.message === 'string' ? body.message.trim() : ''
    const contactIds = Array.isArray(body.contact_ids)
      ? [...new Set(body.contact_ids.filter((v): v is string => typeof v === 'string' && UUID_RE.test(v)))]
      : []

    if (!UUID_RE.test(sessionId)) return NextResponse.json({ error: 'Choose a WhatsApp number to send from.' }, { status: 400 })
    if (!name || name.length > 120) return NextResponse.json({ error: 'Give this bulk message a name (up to 120 characters).' }, { status: 400 })
    if (!message || message.length > 4096) return NextResponse.json({ error: 'Write a message (up to 4096 characters).' }, { status: 400 })
    if (contactIds.length === 0) return NextResponse.json({ error: 'No recipients selected.' }, { status: 400 })
    if (contactIds.length > MAX_BULK_RECIPIENTS) {
      return NextResponse.json(
        { error: `Up to ${MAX_BULK_RECIPIENTS} people per bulk message. Split the list.` },
        { status: 400 }
      )
    }

    const db = waWebAdmin()
    if (await campaignsPaused(db, accountId)) return NextResponse.json({ error: PAUSED_MESSAGE }, { status: 409 })
    const session = await loadLinkedSession(db, accountId, sessionId)
    if (!session || !canManageNumber({ role, userId }, session)) {
      return NextResponse.json({ error: 'That WhatsApp number was not found.' }, { status: 404 })
    }
    if (session.status !== 'connected') {
      return NextResponse.json({ error: `"${session.label}" is not connected. Reconnect it in Settings → WhatsApp first.` }, { status: 409 })
    }
    const { count: active } = await db
      .from('wa_web_bulk_sends')
      .select('id', { count: 'exact', head: true })
      .eq('session_id', sessionId)
      .eq('status', 'sending')
    if ((active ?? 0) > 0) {
      return NextResponse.json({ error: 'This number is already sending a bulk message. Wait for it to finish.' }, { status: 409 })
    }

    // Only this account's contacts, with a phone number.
    const contacts = await fetchAllInChunks<{ id: string; phone: string | null; name: string | null }, string>(
      contactIds,
      (slice, from, to) =>
        db.from('contacts').select('id, phone, name').eq('account_id', accountId).in('id', slice).order('id').range(from, to)
    )
    const reachable = contacts.filter((c) => c.phone)
    if (reachable.length === 0) return NextResponse.json({ error: 'None of the selected contacts has a phone number.' }, { status: 400 })
    // Unsubscribed people are always left out. A missing opt-in is a
    // warning the sender sees on the confirm step, not a block.
    const screened = await screenPhones(db, accountId, reachable.map((c) => c.phone))
    const recipients = reachable.filter((c) => screened.get(phoneKey(c.phone)) !== 'suppressed')
    const unsubscribed = [...screened.values()].filter((r) => r === 'suppressed').length
    const noConsent = screened.size - unsubscribed
    if (body.check === true) {
      return NextResponse.json({ total: recipients.length, no_consent: noConsent, unsubscribed })
    }
    if (screened.size > 0) {
      await logComplianceEvent(db, accountId, {
        kind: 'recipients_flagged',
        severity: 'warning',
        summary: `"${name}": sent with ${noConsent} people without a recorded opt-in; ${unsubscribed} unsubscribed were left out.`,
        details: { no_consent: noConsent, unsubscribed },
      })
    }
    if (recipients.length === 0) {
      return NextResponse.json(
        { error: 'Everyone on this list has unsubscribed.' },
        { status: 400 }
      )
    }

    const { data: bulk, error } = await db
      .from('wa_web_bulk_sends')
      .insert({
        account_id: accountId,
        created_by: userId,
        session_id: sessionId,
        name,
        message_text: message,
        status: 'sending',
        total_recipients: recipients.length,
      })
      .select('id')
      .single()
    if (error || !bulk) {
      console.error('[wa-web] bulk create failed:', error)
      return NextResponse.json({ error: 'Could not create the bulk message.' }, { status: 500 })
    }

    for (let i = 0; i < recipients.length; i += 500) {
      const { error: rErr } = await db.from('wa_web_bulk_recipients').insert(
        recipients.slice(i, i + 500).map((c) => ({ bulk_id: bulk.id, contact_id: c.id, phone: c.phone, name: c.name }))
      )
      if (rErr) {
        await db.from('wa_web_bulk_sends').update({ status: 'failed', last_error: 'Could not save the recipient list.' }).eq('id', bulk.id)
        return NextResponse.json({ error: 'Could not save the recipient list.' }, { status: 500 })
      }
    }

    after(() => runBulkSend(db, bulk.id).catch((err) => console.error('[wa-web] bulk send failed:', err)))
    return NextResponse.json({ id: bulk.id, total: recipients.length, no_consent: noConsent, unsubscribed }, { status: 201 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
