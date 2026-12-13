/**
 * Validate events the wa-gateway posts to /api/wa-web/webhook. The body
 * is already HMAC-verified; this only checks its shape so nothing
 * malformed reaches the database.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const STATUSES = ['starting', 'qr', 'connected', 'disconnected', 'logged_out'] as const
const ACKS = ['sent', 'delivered', 'read', 'failed'] as const

export type ConnectionEvent = {
  type: 'connection'
  sessionId: string
  status: (typeof STATUSES)[number]
  phone: string | null
  name: string | null
  error: string | null
}

export type MessageEvent = {
  type: 'message'
  sessionId: string
  message: {
    id: string
    fromMe: boolean
    phone: string
    pushName: string | null
    sentAt: string
    kind: string
    text: string
  }
}

export type StatusEvent = {
  type: 'status'
  sessionId: string
  messageId: string
  status: (typeof ACKS)[number]
}

export type GatewayEvent = ConnectionEvent | MessageEvent | StatusEvent

/** Events older than this are refused (replay protection). */
export const MAX_EVENT_AGE_MS = 10 * 60 * 1000

function str(v: unknown, max = 4096): string | null {
  return typeof v === 'string' && v.length <= max ? v : null
}

export function parseGatewayEvent(body: unknown, now: number = Date.now()): GatewayEvent | null {
  if (!body || typeof body !== 'object') return null
  const b = body as Record<string, unknown>
  const sessionId = str(b.session_id, 36)
  if (!sessionId || !UUID_RE.test(sessionId)) return null

  const sentAt = Date.parse(str(b.sent_at, 40) ?? '')
  if (!Number.isFinite(sentAt) || Math.abs(now - sentAt) > MAX_EVENT_AGE_MS) return null

  if (b.type === 'connection') {
    const status = str(b.status, 20)
    if (!status || !(STATUSES as readonly string[]).includes(status)) return null
    const phone = str(b.phone, 20)
    return {
      type: 'connection',
      sessionId,
      status: status as ConnectionEvent['status'],
      phone: phone && /^\d{7,15}$/.test(phone) ? phone : null,
      name: str(b.name, 200)?.trim() || null,
      error: str(b.error, 500) || null,
    }
  }

  if (b.type === 'status') {
    const messageId = str(b.message_id, 200)
    const status = str(b.status, 20)
    if (!messageId || !status || !(ACKS as readonly string[]).includes(status)) return null
    return { type: 'status', sessionId, messageId, status: status as StatusEvent['status'] }
  }

  if (b.type === 'message') {
    const m = b.message as Record<string, unknown> | undefined
    if (!m || typeof m !== 'object') return null
    const id = str(m.id, 200)
    const phone = str(m.phone, 20)
    const text = str(m.text, 65_536)
    const ts = Date.parse(str(m.timestamp, 40) ?? '')
    if (!id || !phone || !/^\d{7,15}$/.test(phone) || !text || !Number.isFinite(ts)) return null
    return {
      type: 'message',
      sessionId,
      message: {
        id,
        fromMe: m.from_me === true,
        phone,
        pushName: str(m.push_name, 200)?.trim() || null,
        sentAt: new Date(ts).toISOString(),
        kind: str(m.type, 20) || 'text',
        text,
      },
    }
  }
  return null
}

/** Only move a delivery status forward (sent → delivered → read); failed always wins. */
export function shouldAdvanceStatus(current: string | null, next: string): boolean {
  if (next === 'failed') return current !== 'failed'
  const rank: Record<string, number> = { sending: 0, sent: 1, delivered: 2, read: 3 }
  if (current === 'failed') return false
  return (rank[next] ?? -1) > (rank[current ?? ''] ?? -1)
}
