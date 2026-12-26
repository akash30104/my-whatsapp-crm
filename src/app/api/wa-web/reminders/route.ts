import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { loadLinkedSession } from '@/lib/wa-web/channel'
import { canManageNumber, waWebAdmin } from '@/lib/wa-web/admin'
import { MAX_ACTIVE_REMINDERS, parseReminderInput } from '@/lib/wa-web/reminders'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const LIST_COLUMNS =
  'id, session_id, contact_id, phone, contact_name, message_text, send_at, repeat, status, sent_count, last_sent_at, last_error, created_at'

/** GET /api/wa-web/reminders[?contact_id=] — the account's reminders (agents: their own, by RLS). */
export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('viewer')
    const contactId = new URL(request.url).searchParams.get('contact_id')
    let query = supabase
      .from('wa_web_reminders')
      .select(LIST_COLUMNS)
      .eq('account_id', accountId)
      .order('send_at', { ascending: true })
      .limit(300)
    if (contactId && UUID_RE.test(contactId)) query = query.eq('contact_id', contactId)
    const { data, error } = await query
    if (error) return NextResponse.json({ error: 'Could not load reminders.' }, { status: 500 })
    return NextResponse.json({ reminders: data ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * POST /api/wa-web/reminders { session_id, contact_id, message, send_at, repeat }
 * Schedules a reminder (agents+).
 */
export async function POST(request: Request) {
  try {
    const { accountId, role, userId } = await requireRole('agent')
    const limit = checkRateLimit(`wa-web-reminders:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
    const parsed = parseReminderInput(body)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    const input = parsed.value

    const db = waWebAdmin()
    const session = await loadLinkedSession(db, accountId, input.sessionId)
    if (!session || !canManageNumber({ role, userId }, session)) {
      return NextResponse.json({ error: 'That WhatsApp number was not found.' }, { status: 404 })
    }

    const { data: contact } = await db
      .from('contacts')
      .select('id, phone, name')
      .eq('id', input.contactId)
      .eq('account_id', accountId)
      .maybeSingle()
    if (!contact) return NextResponse.json({ error: 'That contact was not found.' }, { status: 404 })
    if (!contact.phone) return NextResponse.json({ error: 'This contact has no phone number.' }, { status: 400 })

    const { count } = await db
      .from('wa_web_reminders')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId)
      .eq('status', 'scheduled')
    if ((count ?? 0) >= MAX_ACTIVE_REMINDERS) {
      return NextResponse.json({ error: `You already have ${MAX_ACTIVE_REMINDERS} scheduled reminders. Cancel some first.` }, { status: 409 })
    }

    const { data, error } = await db
      .from('wa_web_reminders')
      .insert({
        account_id: accountId,
        created_by: userId,
        session_id: session.id,
        contact_id: contact.id,
        phone: contact.phone,
        contact_name: contact.name,
        message_text: input.message,
        send_at: input.sendAt.toISOString(),
        repeat: input.repeat,
      })
      .select('id')
      .single()
    if (error || !data) {
      console.error('[wa-web] reminder create failed:', error)
      return NextResponse.json({ error: 'Could not save the reminder.' }, { status: 500 })
    }
    return NextResponse.json({ id: data.id, number_online: session.status === 'connected' }, { status: 201 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
