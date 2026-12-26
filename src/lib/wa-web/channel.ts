/**
 * Outbound routing for chats that live on a QR-linked number.
 *
 * A conversation with `wa_web_session_id` set is answered through that
 * linked number (via the wa-gateway), never through Meta: the customer
 * must get the reply from the same number they wrote to. If that number
 * is offline the send fails with a clear message instead of silently
 * switching numbers.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { gatewaySend, GatewayError, type GatewayMedia } from './gateway'

export interface LinkedSession {
  id: string
  label: string
  status: string
  phone: string | null
  created_by: string | null
}

/**
 * The linked number behind a conversation's `wa_web_session_id`, or null
 * for a Meta chat. The session must belong to the same account — a forged
 * or stale id can never send through someone else's number.
 */
export async function loadLinkedSession(
  db: SupabaseClient,
  accountId: string,
  sessionId: string | null | undefined
): Promise<LinkedSession | null> {
  if (!sessionId) return null
  const { data: session } = await db
    .from('wa_web_sessions')
    .select('id, label, status, phone, created_by')
    .eq('id', sessionId)
    .eq('account_id', accountId)
    .maybeSingle()
  return session ?? null
}

export class LinkedSendError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = 'LinkedSendError'
    this.status = status
  }
}

const MEDIA = new Set(['image', 'video', 'document', 'audio'])

/**
 * Send text or media through a linked number. Returns the WhatsApp
 * message id. Templates and interactive buttons are Meta-only features.
 */
export async function sendThroughLinkedNumber(
  session: LinkedSession,
  args: {
    phone: string | null | undefined
    messageType: string
    text?: string | null
    mediaUrl?: string | null
    filename?: string | null
  }
): Promise<string> {
  if (session.status !== 'connected') {
    throw new LinkedSendError(
      409,
      `The WhatsApp number "${session.label}" is not connected. Open Settings → Linked numbers and reconnect it.`
    )
  }
  const phone = (args.phone ?? '').replace(/\D/g, '')
  if (!/^\d{7,15}$/.test(phone)) {
    throw new LinkedSendError(400, 'This contact has no valid phone number.')
  }

  let payload: { to: string; text?: string; media?: GatewayMedia }
  if (args.messageType === 'text') {
    if (!args.text?.trim()) throw new LinkedSendError(400, 'Message text is required.')
    payload = { to: phone, text: args.text }
  } else if (MEDIA.has(args.messageType)) {
    if (!args.mediaUrl) throw new LinkedSendError(400, 'A media link is required.')
    payload = {
      to: phone,
      media: {
        kind: args.messageType as GatewayMedia['kind'],
        url: args.mediaUrl,
        caption: args.text || undefined,
        filename: args.filename || undefined,
      },
    }
  } else {
    throw new LinkedSendError(
      400,
      'Templates and buttons only work on the Meta WhatsApp API number. Send a normal message on linked numbers.'
    )
  }

  try {
    return await gatewaySend(session.id, payload)
  } catch (err) {
    if (err instanceof GatewayError) throw new LinkedSendError(err.status >= 500 ? 502 : err.status, err.message)
    throw err
  }
}
