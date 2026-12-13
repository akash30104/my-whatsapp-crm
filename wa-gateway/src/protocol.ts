/**
 * Pure helpers shared by the gateway server and its tests: WhatsApp JIDs,
 * readable text for a message, delivery status mapping and the HMAC that
 * signs every event the gateway posts to the CRM.
 *
 * No Baileys runtime import here, so `node --test` can run it alone.
 */

import { createHmac, timingSafeEqual } from 'node:crypto'

/** Session ids are the CRM's wa_web_sessions UUIDs (also folder names). */
const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function isValidSessionId(id: string): boolean {
  return SESSION_ID_RE.test(id)
}

/** Digits only; WhatsApp numbers are 7-15 digits with country code. */
export function normalizePhone(value: string | null | undefined): string {
  return (value ?? '').replace(/\D/g, '')
}

export function isValidPhone(digits: string): boolean {
  return /^\d{7,15}$/.test(digits)
}

export function phoneToJid(phone: string): string {
  return `${normalizePhone(phone)}@s.whatsapp.net`
}

/** Phone digits from a phone-number JID (`9198…@s.whatsapp.net`, maybe with `:device`). */
export function phoneFromPnJid(jid: string | null | undefined): string | null {
  if (!jid || !jid.endsWith('@s.whatsapp.net')) return null
  const digits = normalizePhone(jid.split('@')[0].split(':')[0])
  return isValidPhone(digits) ? digits : null
}

export type ChatKind = 'user_pn' | 'user_lid' | 'ignored'

/**
 * Only 1:1 chats go to the CRM. Groups, broadcast lists, status updates
 * and channels are ignored.
 */
export function chatKind(jid: string | null | undefined): ChatKind {
  if (!jid) return 'ignored'
  if (jid.endsWith('@s.whatsapp.net')) return 'user_pn'
  if (jid.endsWith('@lid')) return 'user_lid'
  return 'ignored'
}

type AnyMsg = Record<string, unknown> | null | undefined

function rec(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null
}

function s(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** Peel the wrappers WhatsApp puts around real content. */
export function unwrapContent(message: AnyMsg): Record<string, unknown> | null {
  let m = rec(message)
  for (let i = 0; i < 5 && m; i++) {
    const inner =
      rec(rec(m.ephemeralMessage)?.message) ??
      rec(rec(m.viewOnceMessage)?.message) ??
      rec(rec(m.viewOnceMessageV2)?.message) ??
      rec(rec(m.viewOnceMessageV2Extension)?.message) ??
      rec(rec(m.documentWithCaptionMessage)?.message) ??
      rec(rec(m.editedMessage)?.message)
    if (!inner) break
    m = inner
  }
  return m
}

export interface ReadableContent {
  /** What the CRM shows. */
  text: string
  /** Short type name: text, image, video, audio, document, sticker, location, contact, other. */
  type: string
}

/**
 * Readable text for a message, or null for things that are not chat
 * messages (reactions, deletes, protocol/system messages, poll updates).
 */
export function readableContent(message: AnyMsg): ReadableContent | null {
  const m = unwrapContent(message)
  if (!m) return null
  if (
    m.reactionMessage ||
    m.protocolMessage ||
    (m.senderKeyDistributionMessage && Object.keys(m).length === 1)
  ) {
    return null
  }
  if (m.pollUpdateMessage || m.keepInChatMessage || m.pinInChatMessage) return null

  const conversation = s(m.conversation)
  if (conversation) return { text: conversation, type: 'text' }
  const ext = s(rec(m.extendedTextMessage)?.text)
  if (ext) return { text: ext, type: 'text' }

  const media: Array<[string, string, string]> = [
    ['imageMessage', 'image', '[image]'],
    ['videoMessage', 'video', '[video]'],
    ['documentMessage', 'document', '[document]'],
    ['audioMessage', 'audio', '[voice note]'],
    ['stickerMessage', 'sticker', '[sticker]'],
  ]
  for (const [key, type, placeholder] of media) {
    const part = rec(m[key])
    if (!part) continue
    const caption = s(part.caption)
    if (caption) return { text: caption, type }
    if (type === 'document' && s(part.fileName)) return { text: `[document] ${s(part.fileName)}`, type }
    return { text: placeholder, type }
  }

  const loc = rec(m.locationMessage) ?? rec(m.liveLocationMessage)
  if (loc) {
    const name = s(loc.name) || s(loc.address)
    return { text: name ? `[location] ${name}` : '[location]', type: 'location' }
  }
  const contact = rec(m.contactMessage)
  if (contact) return { text: `[contact] ${s(contact.displayName)}`.trim(), type: 'contact' }
  if (m.contactsArrayMessage) return { text: '[contacts]', type: 'contact' }
  const buttons = rec(m.buttonsResponseMessage) ?? rec(m.templateButtonReplyMessage)
  if (buttons) {
    const label = s(buttons.selectedDisplayText) || s(buttons.selectedButtonId) || s(buttons.selectedId)
    if (label) return { text: label, type: 'text' }
  }
  const list = rec(m.listResponseMessage)
  if (list && s(list.title)) return { text: s(list.title), type: 'text' }
  if (m.pollCreationMessage || m.pollCreationMessageV3) return { text: '[poll]', type: 'other' }
  return null
}

export type CrmStatus = 'sent' | 'delivered' | 'read' | 'failed'

/** proto.WebMessageInfo.Status → the CRM's messages.status. */
export function mapAckStatus(status: unknown): CrmStatus | null {
  switch (status) {
    case 0:
      return 'failed'
    case 2:
      return 'sent'
    case 3:
      return 'delivered'
    case 4:
    case 5:
      return 'read'
    default:
      return null
  }
}

export function sign(secret: string, body: string): string {
  return 'sha256=' + createHmac('sha256', secret).update(body).digest('hex')
}

/** Constant-time `Authorization: Bearer <secret>` check. */
export function bearerMatches(header: string | undefined, secret: string): boolean {
  if (!header || !secret) return false
  const expected = Buffer.from(`Bearer ${secret}`)
  const given = Buffer.from(header)
  return given.length === expected.length && timingSafeEqual(given, expected)
}

/** Unix seconds (number, string or protobuf Long) → ISO string. */
export function toIso(timestamp: unknown, fallback: Date = new Date()): string {
  let n: number
  if (typeof timestamp === 'number') n = timestamp
  else if (typeof timestamp === 'string') n = Number.parseInt(timestamp, 10)
  else if (timestamp && typeof (timestamp as { toNumber?: unknown }).toNumber === 'function') {
    n = (timestamp as { toNumber: () => number }).toNumber()
  } else n = NaN
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : fallback.toISOString()
}
