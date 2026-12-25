import type { SupabaseClient } from '@supabase/supabase-js'
import { BLOCK_MESSAGE, campaignsPaused, phoneKey, screenPhones } from '@/lib/protection/protection'
import { loadLinkedSession, sendThroughLinkedNumber, LinkedSendError } from './channel'
import { sessionOwnerUserId } from './inbound'
import { personalize, recordOutboundInChat } from './bulk'

/**
 * Automatic reminders: one text to one contact at a set time, through a
 * QR-linked number, optionally repeating daily / weekly / monthly.
 *
 * The per-minute job (/api/wa-web/reminders/cron) calls sendDueReminders.
 * Each row is claimed (status 'sending') before it is sent, so two runs
 * never send the same reminder twice. If the number is offline the
 * reminder waits and goes out once it is back, up to a day late.
 */

export const REPEATS = ['none', 'daily', 'weekly', 'monthly'] as const
export type Repeat = (typeof REPEATS)[number]

export const MAX_ACTIVE_REMINDERS = 5000
/** A reminder whose number stays offline longer than this is given up. */
export const MAX_LATE_MS = 24 * 60 * 60_000
/** A claimed row older than this was cut off by a restart. */
const STUCK_MS = 10 * 60_000
const BATCH = 30

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function addMonthsClamped(d: Date, months: number): Date {
  const day = d.getUTCDate()
  const out = new Date(d)
  out.setUTCDate(1)
  out.setUTCMonth(out.getUTCMonth() + months)
  const last = new Date(Date.UTC(out.getUTCFullYear(), out.getUTCMonth() + 1, 0)).getUTCDate()
  out.setUTCDate(Math.min(day, last))
  return out
}

/**
 * The next time a repeating reminder is due after `now`, keeping the same
 * time of day (and day of month, clamped to short months). Null for 'none'.
 */
export function nextSendAt(previous: Date, repeat: Repeat, now: Date = new Date()): Date | null {
  if (repeat === 'none') return null
  let n = 0
  let next = previous
  while (next.getTime() <= now.getTime()) {
    n++
    if (repeat === 'daily') next = new Date(previous.getTime() + n * 86_400_000)
    else if (repeat === 'weekly') next = new Date(previous.getTime() + n * 7 * 86_400_000)
    else next = addMonthsClamped(previous, n)
  }
  return next
}

export type ReminderInput = {
  sessionId: string
  contactId: string
  message: string
  sendAt: Date
  repeat: Repeat
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** Check a create request. Returns the clean input or a message for the user. */
export function parseReminderInput(
  body: Record<string, unknown>,
  now: Date = new Date(),
): { ok: true; value: ReminderInput } | { ok: false; error: string } {
  const sessionId = typeof body.session_id === 'string' ? body.session_id : ''
  const contactId = typeof body.contact_id === 'string' ? body.contact_id : ''
  const message = typeof body.message === 'string' ? body.message.trim() : ''
  const repeat = (typeof body.repeat === 'string' ? body.repeat : 'none') as Repeat
  const sendAt = typeof body.send_at === 'string' ? new Date(body.send_at) : new Date(NaN)

  if (!UUID_RE.test(sessionId)) return { ok: false, error: 'Choose a WhatsApp number to send from.' }
  if (!UUID_RE.test(contactId)) return { ok: false, error: 'Choose who gets the reminder.' }
  if (!message || message.length > 4096) return { ok: false, error: 'Write a message (up to 4096 characters).' }
  if (!REPEATS.includes(repeat)) return { ok: false, error: 'Unknown repeat option.' }
  if (Number.isNaN(sendAt.getTime())) return { ok: false, error: 'Pick a date and time.' }
  if (sendAt.getTime() < now.getTime() - 60_000) return { ok: false, error: 'That time has already passed. Pick a time in the future.' }
  if (sendAt.getTime() > now.getTime() + 366 * 86_400_000) return { ok: false, error: 'Pick a time within the next year.' }
  return { ok: true, value: { sessionId, contactId, message, sendAt, repeat } }
}

type ReminderRow = {
  id: string
  account_id: string
  created_by: string | null
  session_id: string | null
  contact_id: string | null
  phone: string
  contact_name: string | null
  message_text: string
  send_at: string
  repeat: Repeat
  sent_count: number
}

const ROW_COLUMNS =
  'id, account_id, created_by, session_id, contact_id, phone, contact_name, message_text, send_at, repeat, sent_count'

/** After a send attempt: schedule the next one, or close the reminder. */
async function settle(
  db: SupabaseClient,
  r: ReminderRow,
  now: Date,
  outcome: { sent: true } | { sent: false; error: string },
): Promise<void> {
  const next = nextSendAt(new Date(r.send_at), r.repeat, now)
  const fields: Record<string, unknown> = { claimed_at: null }
  if (outcome.sent) {
    fields.sent_count = (r.sent_count ?? 0) + 1
    fields.last_sent_at = now.toISOString()
    fields.last_error = null
  } else {
    fields.last_error = outcome.error.slice(0, 300)
  }
  if (next) {
    fields.status = 'scheduled'
    fields.send_at = next.toISOString()
  } else {
    fields.status = outcome.sent ? 'sent' : 'failed'
  }
  await db.from('wa_web_reminders').update(fields).eq('id', r.id).eq('status', 'sending')
}

/** Number offline: wait for it (back to 'scheduled'), unless a day has passed. */
async function waitForNumber(db: SupabaseClient, r: ReminderRow, now: Date, why: string): Promise<void> {
  if (now.getTime() - new Date(r.send_at).getTime() > MAX_LATE_MS) {
    await settle(db, r, now, { sent: false, error: `${why} Not sent: the number was offline for over a day.` })
    return
  }
  await db
    .from('wa_web_reminders')
    .update({ status: 'scheduled', claimed_at: null, last_error: `${why} It will be sent when the number is back.` })
    .eq('id', r.id)
    .eq('status', 'sending')
}

/** Send every reminder that is due. Returns how many went out. */
export async function sendDueReminders(db: SupabaseClient, now: () => Date = () => new Date()): Promise<number> {
  // Rows a restart cut off mid-send: we cannot know if WhatsApp got them,
  // so they are not retried (no double reminders); the error says so.
  const stuckBefore = new Date(now().getTime() - STUCK_MS).toISOString()
  const { data: stuck } = await db
    .from('wa_web_reminders')
    .select(ROW_COLUMNS)
    .eq('status', 'sending')
    .lt('claimed_at', stuckBefore)
    .limit(BATCH)
  for (const r of (stuck ?? []) as ReminderRow[]) {
    await settle(db, r, now(), { sent: false, error: 'Sending was interrupted by a server restart. Check the chat before sending it again.' })
  }

  const { data: due } = await db
    .from('wa_web_reminders')
    .select(ROW_COLUMNS)
    .eq('status', 'scheduled')
    .lte('send_at', now().toISOString())
    .order('send_at')
    .limit(BATCH)

  let sentTotal = 0
  const owners = new Map<string, string | null>()
  const paused = new Map<string, boolean>()
  for (const r of (due ?? []) as ReminderRow[]) {
    if (!paused.has(r.account_id)) paused.set(r.account_id, await campaignsPaused(db, r.account_id))
    if (paused.get(r.account_id)) continue // stays scheduled until an admin resumes
    const { data: claimed } = await db
      .from('wa_web_reminders')
      .update({ status: 'sending', claimed_at: now().toISOString() })
      .eq('id', r.id)
      .eq('status', 'scheduled')
      .select('id')
    if (!claimed || claimed.length === 0) continue // another run has it

    // Held back by a pause for over a day: too late to be useful.
    if (now().getTime() - new Date(r.send_at).getTime() > MAX_LATE_MS) {
      await settle(db, r, now(), { sent: false, error: 'Not sent: it was more than a day late.' })
      continue
    }
    if ((await screenPhones(db, r.account_id, [r.phone])).get(phoneKey(r.phone)) === 'suppressed') {
      await settle(db, r, now(), { sent: false, error: BLOCK_MESSAGE.suppressed })
      continue
    }

    const session = await loadLinkedSession(db, r.account_id, r.session_id)
    if (!session) {
      await settle(db, r, now(), { sent: false, error: 'The WhatsApp number for this reminder was removed.' })
      continue
    }
    if (session.status !== 'connected') {
      await waitForNumber(db, r, now(), `"${session.label}" is offline.`)
      continue
    }

    const text = personalize(r.message_text, r.contact_name)
    try {
      const waId = await sendThroughLinkedNumber(session, { phone: r.phone, messageType: 'text', text })
      sentTotal++
      await settle(db, r, now(), { sent: true })
      if (r.contact_id) {
        const key = `${r.account_id}:${session.id}`
        if (!owners.has(key)) {
          owners.set(key, await sessionOwnerUserId(db, { id: session.id, account_id: r.account_id, created_by: r.created_by }))
        }
        const owner = owners.get(key)
        if (owner) {
          await recordOutboundInChat(db, {
            accountId: r.account_id,
            ownerUserId: owner,
            contactId: r.contact_id,
            sessionId: session.id,
            senderId: r.created_by,
            text,
            waMessageId: waId,
          })
        }
      }
      await sleep(5_000)
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Send failed'
      if (err instanceof LinkedSendError && err.status === 409) {
        await waitForNumber(db, r, now(), `"${session.label}" is offline.`)
      } else {
        await settle(db, r, now(), { sent: false, error: message })
      }
    }
  }
  return sentTotal
}
