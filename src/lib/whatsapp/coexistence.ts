/**
 * WhatsApp Coexistence — a number that stays on the WhatsApp Business
 * app AND runs on the Cloud API at the same time.
 *
 * Once a number is onboarded that way, Meta sends three extra webhook
 * fields on top of the normal `messages` field:
 *
 *   smb_message_echoes  — a message the business sent FROM THE PHONE APP
 *   history             — past 1:1 chats (up to ~6 months), in chunks
 *   smb_app_state_sync  — the phone app's contacts (add / remove)
 *
 * This module only turns those payloads into plain, validated records.
 * It never touches the database, so it can be unit-tested on its own;
 * the webhook route does the writes.
 *
 * Reference:
 * https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users
 */

import { normalizePhone } from './phone-utils'
import { isBusinessScopedUserId } from './wa-identity'

export const COEXISTENCE_WEBHOOK_FIELDS = [
  'smb_message_echoes',
  'history',
  'smb_app_state_sync',
] as const

export type CoexistenceWebhookField = (typeof COEXISTENCE_WEBHOOK_FIELDS)[number]

export function isCoexistenceWebhookField(field: unknown): field is CoexistenceWebhookField {
  return (
    typeof field === 'string' &&
    (COEXISTENCE_WEBHOOK_FIELDS as readonly string[]).includes(field)
  )
}

/** Meta error code when the business turned history sharing off in the app. */
export const HISTORY_DECLINED_CODE = 2593109

/** Meta allows the contact + history sync only this long after onboarding. */
export const COEXISTENCE_SYNC_WINDOW_MS = 24 * 60 * 60 * 1000

export function isWithinSyncWindow(onboardedAt: string | null, now: number = Date.now()): boolean {
  if (!onboardedAt) return false
  const start = Date.parse(onboardedAt)
  if (!Number.isFinite(start)) return false
  return now >= start && now - start <= COEXISTENCE_SYNC_WINDOW_MS
}

// ------------------------------------------------------------------
// Shared message shape
// ------------------------------------------------------------------

export type SyncedDirection = 'inbound' | 'outbound'
export type SyncedStatus = 'sent' | 'delivered' | 'read' | 'failed'

/** One message from an echo or a history chunk, ready to store. */
export interface SyncedMessage {
  /** Meta's wamid — the idempotency key together with the conversation. */
  id: string
  /** ISO time the message was sent. */
  sentAt: string
  direction: SyncedDirection
  /** The customer on the other side of the chat. */
  contact: {
    phone: string
    waUserId: string | null
    name: string
  }
  /** Readable text: the body, a caption, or a `[type]` placeholder. */
  text: string
  /** Original Meta type, e.g. text, image, media_placeholder. */
  metaType: string
  /** Only for outbound history messages, when Meta reported one. */
  status: SyncedStatus | null
}

type Json = Record<string, unknown>

function obj(value: unknown): Json | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : null
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function bsuid(value: unknown): string | null {
  const s = str(value)
  return s && isBusinessScopedUserId(s) ? s : null
}

function unixToIso(value: unknown): string | null {
  const seconds = Number.parseInt(str(value) || String(value ?? ''), 10)
  if (!Number.isFinite(seconds) || seconds <= 0) return null
  return new Date(seconds * 1000).toISOString()
}

/**
 * Text to show for a synced message. Media from the phone app is not
 * downloadable through these webhooks (history sends a
 * `media_placeholder`), so non-text messages keep their caption when
 * there is one and otherwise read as `[image]`, `[voice note]`, etc.
 */
export function syncedMessageText(message: Json): string {
  const type = str(message.type) || 'unknown'
  const text = obj(message.text)
  if (type === 'text' && str(text?.body)) return str(text?.body)

  const typed = obj(message[type])
  const caption = str(typed?.caption)
  if (caption) return caption

  if (type === 'location') {
    const name = str(typed?.name) || str(typed?.address)
    return name ? `[location] ${name}` : '[location]'
  }
  if (type === 'audio') return '[voice note]'
  if (type === 'media_placeholder') return '[media]'
  return `[${type}]`
}

const HISTORY_STATUS: Record<string, SyncedStatus> = {
  PENDING: 'sent',
  SENT: 'sent',
  DELIVERED: 'delivered',
  READ: 'read',
  PLAYED: 'read',
  ERROR: 'failed',
}

// ------------------------------------------------------------------
// smb_message_echoes
// ------------------------------------------------------------------

/**
 * Messages the business sent from the WhatsApp Business app. `to` is the
 * customer; `to_user_id` is their business-scoped id (Meta may omit `to`
 * for a username-only customer). Edits and deletes (`edit`, `revoke`)
 * are skipped: they change an earlier message rather than add one.
 */
export function parseMessageEchoes(value: unknown): SyncedMessage[] {
  const v = obj(value)
  if (!v) return []
  const profileByUser = new Map<string, string>()
  for (const c of arr(v.contacts)) {
    const contact = obj(c)
    const name = str(obj(contact?.profile)?.name)
    const key = str(contact?.wa_id) || str(contact?.user_id)
    if (key && name) profileByUser.set(key, name)
  }

  const out: SyncedMessage[] = []
  for (const raw of arr(v.message_echoes)) {
    const m = obj(raw)
    if (!m) continue
    const id = str(m.id)
    const type = str(m.type)
    const sentAt = unixToIso(m.timestamp)
    if (!id || !sentAt || type === 'edit' || type === 'revoke' || type === 'reaction') continue

    const phone = normalizePhone(str(m.to))
    const waUserId = bsuid(m.to_user_id)
    if (!phone && !waUserId) continue

    out.push({
      id,
      sentAt,
      direction: 'outbound',
      contact: {
        phone,
        waUserId,
        name: profileByUser.get(str(m.to)) ?? profileByUser.get(str(m.to_user_id)) ?? '',
      },
      text: syncedMessageText(m),
      metaType: type || 'unknown',
      status: null,
    })
  }
  return out
}

// ------------------------------------------------------------------
// history
// ------------------------------------------------------------------

export interface HistoryChunk {
  /** 0 = last day, 1 = day 1-90, 2 = day 90-180. */
  phase: number | null
  chunkOrder: number | null
  /** 0-100; 100 means Meta has sent everything. */
  progress: number | null
  messages: SyncedMessage[]
}

export interface ParsedHistory {
  chunks: HistoryChunk[]
  /** Set when the business declined to share history (code 2593109) or Meta sent another error. */
  error: { code: number | null; message: string } | null
}

function num(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number.parseInt(str(value), 10)
  return Number.isFinite(n) ? n : null
}

/**
 * Past chats. Each thread is one customer (`context` names them); a
 * message whose sender is that customer is inbound, anything else was
 * sent by the business. Group chats are never included by Meta.
 */
export function parseHistory(value: unknown): ParsedHistory {
  const v = obj(value)
  const result: ParsedHistory = { chunks: [], error: null }
  if (!v) return result

  for (const rawChunk of arr(v.history)) {
    const chunk = obj(rawChunk)
    if (!chunk) continue

    const errors = arr(chunk.errors)
    if (errors.length > 0) {
      const e = obj(errors[0])
      const details = str(obj(e?.error_data)?.details)
      result.error = {
        code: num(e?.code),
        message: str(e?.title) || details || str(e?.message) || 'History sync failed',
      }
      continue
    }

    const meta = obj(chunk.metadata)
    const parsed: HistoryChunk = {
      phase: num(meta?.phase),
      chunkOrder: num(meta?.chunk_order),
      progress: num(meta?.progress),
      messages: [],
    }

    for (const rawThread of arr(chunk.threads)) {
      const thread = obj(rawThread)
      const ctx = obj(thread?.context)
      const customerPhone = normalizePhone(str(ctx?.wa_id) || str(thread?.id))
      const customerUserId = bsuid(ctx?.user_id)
      if (!customerPhone && !customerUserId) continue

      for (const rawMsg of arr(thread?.messages)) {
        const m = obj(rawMsg)
        if (!m) continue
        const id = str(m.id)
        const sentAt = unixToIso(m.timestamp)
        const type = str(m.type)
        if (!id || !sentAt || type === 'reaction' || type === 'edit' || type === 'revoke') continue

        const fromPhone = normalizePhone(str(m.from))
        const fromUserId = bsuid(m.from_user_id)
        const fromCustomer =
          (!!customerPhone && fromPhone === customerPhone) ||
          (!!customerUserId && fromUserId === customerUserId)

        const rawStatus = str(obj(m.history_context)?.status).toUpperCase()
        parsed.messages.push({
          id,
          sentAt,
          direction: fromCustomer ? 'inbound' : 'outbound',
          contact: { phone: customerPhone, waUserId: customerUserId, name: '' },
          text: syncedMessageText(m),
          metaType: type || 'unknown',
          status: fromCustomer ? null : (HISTORY_STATUS[rawStatus] ?? null),
        })
      }
    }
    result.chunks.push(parsed)
  }
  return result
}

// ------------------------------------------------------------------
// smb_app_state_sync (contacts)
// ------------------------------------------------------------------

export interface SyncedContact {
  action: 'add' | 'remove'
  phone: string
  waUserId: string | null
  /** Empty on `remove` — Meta omits the names then. */
  name: string
}

export function parseStateSync(value: unknown): SyncedContact[] {
  const v = obj(value)
  if (!v) return []
  const out: SyncedContact[] = []
  for (const raw of arr(v.state_sync)) {
    const item = obj(raw)
    if (!item || str(item.type) !== 'contact') continue
    const action = str(item.action)
    if (action !== 'add' && action !== 'remove') continue
    const contact = obj(item.contact)
    const phone = normalizePhone(str(contact?.phone_number))
    const waUserId = bsuid(contact?.user_id)
    if (!phone && !waUserId) continue
    out.push({
      action,
      phone,
      waUserId,
      name: str(contact?.full_name) || str(contact?.first_name),
    })
  }
  return out
}
