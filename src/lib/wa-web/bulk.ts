import type { SupabaseClient } from '@supabase/supabase-js'
import { loadLinkedSession, sendThroughLinkedNumber, LinkedSendError } from './channel'
import { findOrCreateConversation, sessionOwnerUserId } from './inbound'

/**
 * Bulk text messages through a QR-linked number.
 *
 * WhatsApp bans numbers that blast messages, so sends are paced like a
 * person typing: one at a time, a random 25–35 s apart (about 30 s), and at most
 * MAX_BULK_RECIPIENTS per send. One runner per send holds a short lease;
 * if the server restarts mid-send the lease lapses and the per-minute job
 * (/api/wa-web/bulk/cron) carries on from the next pending recipient.
 */

export const MAX_BULK_RECIPIENTS = 1000
export const MIN_GAP_MS = 25_000
export const MAX_GAP_MS = 35_000
const LEASE_MS = 2 * 60_000

/** "Hi {name}" → "Hi Priya"; no name → the placeholder (and a space before it) drops out. */
export function personalize(template: string, name: string | null | undefined): string {
  const clean = (name ?? '').trim()
  const out = clean
    ? template.replace(/\{\{?\s*name\s*\}?\}/gi, clean)
    : template.replace(/[ \t]?\{\{?\s*name\s*\}?\}/gi, '')
  return out.trim()
}

export function nextGapMs(random = Math.random): number {
  return MIN_GAP_MS + Math.floor(random() * (MAX_GAP_MS - MIN_GAP_MS))
}

/**
 * Put a message sent by the server (bulk, reminder) into the customer's
 * chat on that linked number, so the team sees it in the Inbox.
 */
export async function recordOutboundInChat(
  db: SupabaseClient,
  args: {
    accountId: string
    ownerUserId: string
    contactId: string
    sessionId: string
    senderId: string | null
    text: string
    waMessageId: string
  },
): Promise<void> {
  const conv = await findOrCreateConversation(db, args.accountId, args.ownerUserId, args.contactId, args.sessionId)
  if (!conv) return
  await db.from('messages').upsert(
    {
      conversation_id: conv.conversation.id,
      sender_type: 'agent',
      sender_id: args.senderId,
      content_type: 'text',
      content_text: args.text,
      message_id: args.waMessageId,
      status: 'sent',
      wa_web_session_id: args.sessionId,
    },
    { onConflict: 'conversation_id,message_id', ignoreDuplicates: true },
  )
  await db
    .from('conversations')
    .update({ last_message_text: args.text, last_message_at: new Date().toISOString() })
    .eq('id', conv.conversation.id)
    .eq('account_id', args.accountId)
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function takeLease(db: SupabaseClient, bulkId: string): Promise<boolean> {
  const now = new Date()
  const { data } = await db
    .from('wa_web_bulk_sends')
    .update({ lease_until: new Date(now.getTime() + LEASE_MS).toISOString() })
    .eq('id', bulkId)
    .eq('status', 'sending')
    .or(`lease_until.is.null,lease_until.lt.${now.toISOString()}`)
    .select('id')
  return (data ?? []).length > 0
}

/**
 * Send every pending recipient of one bulk send. Returns when it is
 * finished, paused (number offline) or cancelled, or when another runner
 * holds the lease.
 */
export async function runBulkSend(db: SupabaseClient, bulkId: string): Promise<void> {
  if (!(await takeLease(db, bulkId))) return

  const { data: bulk } = await db
    .from('wa_web_bulk_sends')
    .select('id, account_id, created_by, session_id, message_text, sent_count, failed_count')
    .eq('id', bulkId)
    .maybeSingle()
  if (!bulk) return

  let sent = bulk.sent_count ?? 0
  let failed = bulk.failed_count ?? 0
  const finish = async (fields: Record<string, unknown>) => {
    await db
      .from('wa_web_bulk_sends')
      .update({ ...fields, sent_count: sent, failed_count: failed, lease_until: null })
      .eq('id', bulkId)
  }

  const sessionRow = bulk.session_id
    ? { id: bulk.session_id as string, account_id: bulk.account_id as string, created_by: bulk.created_by as string | null }
    : null
  const auditUser = sessionRow ? await sessionOwnerUserId(db, sessionRow) : null

  for (;;) {
    const { data: batch } = await db
      .from('wa_web_bulk_recipients')
      .select('id, contact_id, phone, name')
      .eq('bulk_id', bulkId)
      .eq('status', 'pending')
      .order('id')
      .limit(25)
    if (!batch || batch.length === 0) break

    for (const r of batch) {
      // Stopped from the screen, or the number went offline / was removed?
      const { data: current } = await db
        .from('wa_web_bulk_sends')
        .select('status')
        .eq('id', bulkId)
        .maybeSingle()
      if (!current || current.status !== 'sending') {
        await finish({})
        return
      }
      const session = await loadLinkedSession(db, bulk.account_id, bulk.session_id)
      if (!session || session.status !== 'connected') {
        await finish({
          status: 'paused',
          last_error: session
            ? 'The WhatsApp number went offline. Reconnect it, then press Resume.'
            : 'The WhatsApp number was removed.',
        })
        return
      }

      const text = personalize(bulk.message_text, r.name)
      try {
        const waId = await sendThroughLinkedNumber(session, { phone: r.phone, messageType: 'text', text })
        sent++
        await db
          .from('wa_web_bulk_recipients')
          .update({ status: 'sent', wa_message_id: waId, sent_at: new Date().toISOString(), error: null })
          .eq('id', r.id)
        // Show it in the customer's chat, on this number.
        if (r.contact_id && auditUser) {
          await recordOutboundInChat(db, {
            accountId: bulk.account_id,
            ownerUserId: auditUser,
            contactId: r.contact_id,
            sessionId: session.id,
            senderId: bulk.created_by ?? null,
            text,
            waMessageId: waId,
          })
        }
      } catch (err) {
        failed++
        const message = err instanceof LinkedSendError || err instanceof Error ? err.message : 'Send failed'
        await db.from('wa_web_bulk_recipients').update({ status: 'failed', error: message.slice(0, 300) }).eq('id', r.id)
        if (err instanceof LinkedSendError && err.status === 409) {
          await finish({ status: 'paused', last_error: message })
          return
        }
      }

      await db
        .from('wa_web_bulk_sends')
        .update({
          sent_count: sent,
          failed_count: failed,
          lease_until: new Date(Date.now() + LEASE_MS).toISOString(),
        })
        .eq('id', bulkId)
      await sleep(nextGapMs())
    }
  }

  await finish({
    status: sent === 0 && failed > 0 ? 'failed' : 'sent',
    finished_at: new Date().toISOString(),
  })
}

/** Carry on with sends whose runner stopped (server restart). */
export async function resumeStalledBulkSends(db: SupabaseClient): Promise<number> {
  const { data } = await db
    .from('wa_web_bulk_sends')
    .select('id')
    .eq('status', 'sending')
    .or(`lease_until.is.null,lease_until.lt.${new Date().toISOString()}`)
    .limit(20)
  const ids = (data ?? []).map((r) => r.id as string)
  for (const id of ids) void runBulkSend(db, id).catch((err) => console.error('[wa-web] bulk resume failed:', err))
  return ids.length
}
