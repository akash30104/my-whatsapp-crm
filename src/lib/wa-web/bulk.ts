import type { SupabaseClient } from '@supabase/supabase-js'
import { loadLinkedSession, sendThroughLinkedNumber, LinkedSendError } from './channel'
import { findOrCreateConversation, sessionOwnerUserId } from './inbound'
import { BLOCK_MESSAGE, campaignsPaused, PAUSED_MESSAGE, phoneKey, screenPhones } from '@/lib/protection/protection'

/**
 * Bulk text messages through a QR-linked number.
 *
 * WhatsApp does not allow bulk messaging outside its official Business
 * Platform, so no pacing makes this "safe". What the app guarantees: only
 * people with a recorded opt-in who have not unsubscribed are messaged,
 * one every GAP_MS, and everything stops when protection is on or the
 * number drops. One runner per send holds a short lease; if the server
 * restarts mid-send the lease lapses and the per-minute job
 * (/api/wa-web/bulk/cron) carries on from the next pending recipient.
 */

export const MAX_BULK_RECIPIENTS = 1000
export const GAP_MS = 30_000
const LEASE_MS = 2 * 60_000

/** "Hi {name}" → "Hi Priya"; no name → the placeholder (and a space before it) drops out. */
export function personalize(template: string, name: string | null | undefined): string {
  const clean = (name ?? '').trim()
  const out = clean
    ? template.replace(/\{\{?\s*name\s*\}?\}/gi, clean)
    : template.replace(/[ \t]?\{\{?\s*name\s*\}?\}/gi, '')
  return out.trim()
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

/** Returns the lease we now hold, or null when another runner has it. */
async function takeLease(db: SupabaseClient, bulkId: string): Promise<string | null> {
  const now = new Date()
  const { data } = await db
    .from('wa_web_bulk_sends')
    .update({ lease_until: new Date(now.getTime() + LEASE_MS).toISOString() })
    .eq('id', bulkId)
    .eq('status', 'sending')
    .or(`lease_until.is.null,lease_until.lt.${now.toISOString()}`)
    .select('lease_until')
  return data?.[0]?.lease_until ?? null
}

/**
 * Extend our lease, only while it is still ours and the send is still
 * 'sending'. Null means stop: paused, cancelled, or taken over.
 */
async function renewLease(db: SupabaseClient, bulkId: string, held: string): Promise<string | null> {
  const { data } = await db
    .from('wa_web_bulk_sends')
    .update({ lease_until: new Date(Date.now() + LEASE_MS).toISOString() })
    .eq('id', bulkId)
    .eq('status', 'sending')
    .eq('lease_until', held)
    .select('lease_until')
  return data?.[0]?.lease_until ?? null
}

/**
 * Send every pending recipient of one bulk send. Returns when it is
 * finished, paused (number offline) or cancelled, or when another runner
 * holds the lease.
 */
export async function runBulkSend(db: SupabaseClient, bulkId: string): Promise<void> {
  let lease = await takeLease(db, bulkId)
  if (!lease) return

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
      .eq('lease_until', lease)
  }

  const sessionRow = bulk.session_id
    ? { id: bulk.session_id as string, account_id: bulk.account_id as string, created_by: bulk.created_by as string | null }
    : null
  const auditUser = sessionRow ? await sessionOwnerUserId(db, sessionRow) : null

  for (;;) {
    const { data: batch } = await db
      .from('wa_web_bulk_recipients')
      .select('id, contact_id, phone, name, sent_at')
      .eq('bulk_id', bulkId)
      .eq('status', 'pending')
      .order('id')
      .limit(25)
    if (!batch || batch.length === 0) break

    for (const r of batch) {
      // Stopped from the screen, or the number went offline / was removed?
      const renewed = await renewLease(db, bulkId, lease)
      if (!renewed) {
        await finish({})
        return
      }
      lease = renewed
      if (await campaignsPaused(db, bulk.account_id)) {
        await finish({ status: 'paused', last_error: PAUSED_MESSAGE })
        return
      }
      // Claimed by a runner that died mid-send: WhatsApp may already have
      // it, so it is never sent again.
      if (r.sent_at) {
        failed++
        await db
          .from('wa_web_bulk_recipients')
          .update({ status: 'failed', error: 'Interrupted while sending. Check the chat before messaging again.' })
          .eq('id', r.id)
        continue
      }
      // Checked again now: they may have unsubscribed since the list was made.
      const block = (await screenPhones(db, bulk.account_id, [r.phone])).get(phoneKey(r.phone))
      if (block) {
        failed++
        await db.from('wa_web_bulk_recipients').update({ status: 'failed', error: BLOCK_MESSAGE[block] }).eq('id', r.id)
        continue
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
      const { error: claimError } = await db
        .from('wa_web_bulk_recipients')
        .update({ sent_at: new Date().toISOString() })
        .eq('id', r.id)
      if (claimError) throw new Error(`Could not claim recipient: ${claimError.message}`)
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
        const message = err instanceof LinkedSendError || err instanceof Error ? err.message : 'Send failed'
        if (err instanceof LinkedSendError && err.status === 409) {
          // The number was offline, so nothing went out: keep this person pending.
          await db.from('wa_web_bulk_recipients').update({ sent_at: null }).eq('id', r.id)
          await finish({ status: 'paused', last_error: message })
          return
        }
        failed++
        await db.from('wa_web_bulk_recipients').update({ status: 'failed', error: message.slice(0, 300) }).eq('id', r.id)
      }

      await db
        .from('wa_web_bulk_sends')
        .update({
          sent_count: sent,
          failed_count: failed,
        })
        .eq('id', bulkId)
      await sleep(GAP_MS)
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
