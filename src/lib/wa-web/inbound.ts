/**
 * Store events from QR-linked numbers (wa-gateway) in the CRM.
 *
 * Customer messages go through the same steps as Meta's inbound webhook
 * (src/app/api/whatsapp/webhook/route.ts): contact + conversation,
 * idempotent insert on (conversation_id, message_id), unread bump, Flows,
 * automations (welcome message, keyword replies), AI auto-reply and
 * public webhooks. Messages the business sent from the phone app are
 * stored as agent messages with none of those side effects.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { findExistingContact, isUniqueViolation } from '@/lib/contacts/dedupe'
import { claimFirstInboundMessage } from '@/lib/conversations/first-inbound'
import { reopenClosedConversation } from '@/lib/conversations/reopen'
import { resumeAwaitingReply, runAutomationsForTrigger } from '@/lib/automations/engine'
import { dispatchInboundToFlows } from '@/lib/flows/engine'
import { handleSubscriptionMessage } from '@/lib/protection/protection'
import { dispatchInboundToAiReply } from '@/lib/ai/auto-reply'
import { dispatchWebhookEvent } from '@/lib/webhooks/deliver'
import type { MessageEvent, StatusEvent } from './events'
import { shouldAdvanceStatus } from './events'

export interface LinkedSessionRow {
  id: string
  account_id: string
  created_by: string | null
}

/** Audit user for inserted rows: who linked the number, else the account owner. */
export async function sessionOwnerUserId(
  db: SupabaseClient,
  session: LinkedSessionRow
): Promise<string | null> {
  if (session.created_by) return session.created_by
  const { data } = await db
    .from('profiles')
    .select('user_id')
    .eq('account_id', session.account_id)
    .eq('account_role', 'owner')
    .limit(1)
    .maybeSingle()
  return data?.user_id ?? null
}

async function findOrCreateContact(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  phone: string,
  name: string | null
): Promise<{ contact: { id: string; name?: string | null }; created: boolean } | null> {
  const existing = await findExistingContact(db, accountId, phone)
  if (existing) {
    // Fill in a name the first time WhatsApp tells us one.
    if (name && (!existing.name || existing.name === existing.phone)) {
      await db.from('contacts').update({ name }).eq('id', existing.id).eq('account_id', accountId)
    }
    return { contact: existing, created: false }
  }
  const { data, error } = await db
    .from('contacts')
    .insert({ account_id: accountId, user_id: userId, phone, name: name || phone })
    .select()
    .single()
  if (error) {
    if (isUniqueViolation(error)) {
      const raced = await findExistingContact(db, accountId, phone)
      if (raced) return { contact: raced, created: false }
    }
    console.error('[wa-web] contact insert failed:', error)
    return null
  }
  return { contact: data, created: true }
}

export async function findOrCreateConversation(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  contactId: string,
  sessionId: string
): Promise<{ conversation: { id: string; status?: string | null; first_inbound_at?: string | null }; created: boolean } | null> {
  const { data: rows, error } = await db
    .from('conversations')
    .select('*')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .order('created_at', { ascending: true })
    .limit(1)
  if (error) {
    console.error('[wa-web] conversation lookup failed:', error)
    return null
  }
  if (rows && rows.length > 0) {
    const conversation = rows[0]
    // Replies go out through the number the customer last wrote to.
    if (conversation.wa_web_session_id !== sessionId) {
      await db
        .from('conversations')
        .update({ wa_web_session_id: sessionId })
        .eq('id', conversation.id)
        .eq('account_id', accountId)
    }
    return { conversation, created: false }
  }
  const { data, error: insertError } = await db
    .from('conversations')
    .insert({ account_id: accountId, user_id: userId, contact_id: contactId, wa_web_session_id: sessionId })
    .select()
    .single()
  if (insertError) {
    if (isUniqueViolation(insertError)) {
      const { data: raced } = await db
        .from('conversations')
        .select('*')
        .eq('account_id', accountId)
        .eq('contact_id', contactId)
        .order('created_at', { ascending: true })
        .limit(1)
      if (raced && raced.length > 0) return { conversation: raced[0], created: false }
    }
    console.error('[wa-web] conversation insert failed:', insertError)
    return null
  }
  return { conversation: data, created: true }
}

export async function handleLinkedMessage(
  db: SupabaseClient,
  session: LinkedSessionRow,
  event: MessageEvent
): Promise<void> {
  const accountId = session.account_id
  const userId = await sessionOwnerUserId(db, session)
  if (!userId) {
    console.error('[wa-web] no owner user for account', accountId)
    return
  }
  const m = event.message

  const contactOutcome = await findOrCreateContact(
    db,
    accountId,
    userId,
    m.phone,
    m.fromMe ? null : m.pushName
  )
  if (!contactOutcome) return
  const contactId = contactOutcome.contact.id

  const convResult = await findOrCreateConversation(db, accountId, userId, contactId, session.id)
  if (!convResult) return
  const conversation = convResult.conversation

  if (convResult.created) {
    await dispatchWebhookEvent(db, accountId, 'conversation.created', {
      conversation_id: conversation.id,
      contact_id: contactId,
    })
  }

  // Media from linked numbers arrives as its caption or a "[image]"-style
  // label (the gateway does not download files), so it is stored as text.
  const contentType = 'text'
  const { data: inserted, error } = await db
    .from('messages')
    .upsert(
      {
        conversation_id: conversation.id,
        sender_type: m.fromMe ? 'agent' : 'customer',
        content_type: contentType,
        content_text: m.text,
        message_id: m.id,
        status: m.fromMe ? 'sent' : 'delivered',
        created_at: m.sentAt,
        wa_web_session_id: session.id,
      },
      { onConflict: 'conversation_id,message_id', ignoreDuplicates: true }
    )
    .select('id')
  if (error) {
    console.error('[wa-web] message insert failed:', error)
    return
  }
  if (!inserted || inserted.length === 0) return // replay

  if (m.fromMe) {
    // Sent from the phone app: show it, nothing else.
    await db
      .from('conversations')
      .update({ last_message_text: m.text, last_message_at: m.sentAt, updated_at: new Date().toISOString() })
      .eq('id', conversation.id)
      .eq('account_id', accountId)
    return
  }

  const isFirstInbound = await claimFirstInboundMessage(db, conversation, m.sentAt)
  const { error: bumpError } = await db.rpc('bump_conversation_on_inbound', {
    p_conversation_id: conversation.id,
    p_last_message_text: m.text,
  })
  if (bumpError) console.error('[wa-web] conversation bump failed:', bumpError)
  await reopenClosedConversation(db, conversation)

  // "STOP" / "vendam" / "வேண்டாம்": unsubscribe, and keep the bots quiet.
  const unsubscribed = await handleSubscriptionMessage(db, accountId, m.phone, m.text)

  const flowResult = unsubscribed ? { consumed: true } : await dispatchInboundToFlows({
    accountId,
    userId,
    contactId,
    conversationId: conversation.id,
    message: { kind: 'text', text: m.text, meta_message_id: m.id },
    isFirstInboundMessage: isFirstInbound,
  })

  const automationConsumed = flowResult.consumed
    ? false
    : await resumeAwaitingReply({
        accountId,
        contactId,
        context: { message_text: m.text, conversation_id: conversation.id },
      })
  const consumed = flowResult.consumed || automationConsumed

  const triggers: Array<
    'new_contact_created' | 'first_inbound_message' | 'new_message_received' | 'keyword_match'
  > = []
  if (contactOutcome.created) triggers.push('new_contact_created')
  if (isFirstInbound && !unsubscribed) triggers.push('first_inbound_message')
  if (!consumed) triggers.push('new_message_received', 'keyword_match')
  for (const triggerType of triggers) {
    await runAutomationsForTrigger({
      accountId,
      triggerType,
      contactId,
      context: { message_text: m.text, conversation_id: conversation.id },
    }).catch((err) => console.error('[wa-web] automation dispatch failed:', err))
  }

  if (!consumed && m.text.trim() && !m.text.startsWith('[')) {
    await dispatchInboundToAiReply({
      accountId,
      conversationId: conversation.id,
      contactId,
      configOwnerUserId: userId,
      inboundMessageId: m.id,
      linkedNumberId: session.id,
    })
  }

  await dispatchWebhookEvent(db, accountId, 'message.received', {
    conversation_id: conversation.id,
    contact_id: contactId,
    whatsapp_message_id: m.id,
    content_type: 'text',
    text: m.text,
  })
}

/** Delivery ticks for messages sent through a linked number. */
export async function handleLinkedStatus(
  db: SupabaseClient,
  session: LinkedSessionRow,
  event: StatusEvent
): Promise<void> {
  const { data: rows } = await db
    .from('messages')
    .select('id, status, conversation_id, conversations!inner(account_id)')
    .eq('message_id', event.messageId)
    .eq('wa_web_session_id', session.id)
    .eq('conversations.account_id', session.account_id)
    .limit(1)
  const row = rows?.[0]
  if (!row || !shouldAdvanceStatus(row.status, event.status)) return
  await db.from('messages').update({ status: event.status }).eq('id', row.id)
}
