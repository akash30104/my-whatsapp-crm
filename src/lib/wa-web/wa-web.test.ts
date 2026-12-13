import crypto from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseGatewayEvent, shouldAdvanceStatus } from './events'
import { verifyGatewaySignature } from './gateway'
import { LinkedSendError, sendThroughLinkedNumber, type LinkedSession } from './channel'

const SID = '6ca7894b-e164-4252-b26d-b66a0e387985'
const NOW = Date.parse('2026-12-13T10:00:00.000Z')
const sentAt = new Date(NOW - 5_000).toISOString()

describe('parseGatewayEvent', () => {
  it('reads a customer message', () => {
    const e = parseGatewayEvent(
      {
        type: 'message',
        session_id: SID,
        sent_at: sentAt,
        message: {
          id: '3EB0ABC',
          from_me: false,
          phone: '918610438677',
          push_name: ' Priya ',
          timestamp: sentAt,
          type: 'text',
          text: 'Hello',
        },
      },
      NOW
    )
    expect(e).toEqual({
      type: 'message',
      sessionId: SID,
      message: {
        id: '3EB0ABC',
        fromMe: false,
        phone: '918610438677',
        pushName: 'Priya',
        sentAt,
        kind: 'text',
        text: 'Hello',
      },
    })
  })

  it('reads connection and status events', () => {
    expect(
      parseGatewayEvent(
        { type: 'connection', session_id: SID, sent_at: sentAt, status: 'connected', phone: '918610438677', name: 'Best Podcast' },
        NOW
      )
    ).toMatchObject({ type: 'connection', status: 'connected', phone: '918610438677', name: 'Best Podcast' })
    expect(
      parseGatewayEvent({ type: 'status', session_id: SID, sent_at: sentAt, message_id: 'X', status: 'read' }, NOW)
    ).toEqual({ type: 'status', sessionId: SID, messageId: 'X', status: 'read' })
  })

  it('refuses stale, malformed or foreign-looking events', () => {
    const old = new Date(NOW - 11 * 60_000).toISOString()
    expect(parseGatewayEvent({ type: 'status', session_id: SID, sent_at: old, message_id: 'X', status: 'read' }, NOW)).toBeNull()
    expect(parseGatewayEvent({ type: 'status', session_id: '../x', sent_at: sentAt, message_id: 'X', status: 'read' }, NOW)).toBeNull()
    expect(parseGatewayEvent({ type: 'connection', session_id: SID, sent_at: sentAt, status: 'hacked' }, NOW)).toBeNull()
    expect(
      parseGatewayEvent(
        { type: 'message', session_id: SID, sent_at: sentAt, message: { id: 'a', phone: '12', text: 'x', timestamp: sentAt } },
        NOW
      )
    ).toBeNull()
    expect(parseGatewayEvent(null, NOW)).toBeNull()
  })
})

describe('shouldAdvanceStatus', () => {
  it('only moves forward', () => {
    expect(shouldAdvanceStatus('sent', 'delivered')).toBe(true)
    expect(shouldAdvanceStatus('delivered', 'read')).toBe(true)
    expect(shouldAdvanceStatus('read', 'delivered')).toBe(false)
    expect(shouldAdvanceStatus('sent', 'failed')).toBe(true)
    expect(shouldAdvanceStatus('failed', 'read')).toBe(false)
  })
})

describe('verifyGatewaySignature', () => {
  const secret = 'x'.repeat(40)
  const body = '{"a":1}'
  const good = 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex')
  it('accepts only the exact HMAC', () => {
    expect(verifyGatewaySignature(body, good, secret)).toBe(true)
    expect(verifyGatewaySignature(body + ' ', good, secret)).toBe(false)
    expect(verifyGatewaySignature(body, null, secret)).toBe(false)
    expect(verifyGatewaySignature(body, good, 'short')).toBe(false)
  })
})

describe('sendThroughLinkedNumber', () => {
  const session: LinkedSession = { id: SID, label: 'Sales', status: 'connected', phone: '919000000000' }
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('sends text through the gateway with the shared secret', async () => {
    vi.stubEnv('WA_GATEWAY_SECRET', 's'.repeat(40))
    vi.stubEnv('WA_GATEWAY_URL', 'http://127.0.0.1:3100')
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: '3EB0SENT' })))
    vi.stubGlobal('fetch', fetchMock)
    const id = await sendThroughLinkedNumber(session, { phone: '+91 86104 38677', messageType: 'text', text: 'Hi' })
    expect(id).toBe('3EB0SENT')
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(`http://127.0.0.1:3100/sessions/${SID}/messages`)
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${'s'.repeat(40)}`)
    expect(JSON.parse(String(init.body))).toEqual({ to: '918610438677', text: 'Hi' })
  })

  it('refuses offline numbers, templates and bad phones', async () => {
    await expect(
      sendThroughLinkedNumber({ ...session, status: 'disconnected' }, { phone: '918610438677', messageType: 'text', text: 'Hi' })
    ).rejects.toBeInstanceOf(LinkedSendError)
    await expect(
      sendThroughLinkedNumber(session, { phone: '918610438677', messageType: 'template' })
    ).rejects.toThrow(/Templates/)
    await expect(
      sendThroughLinkedNumber(session, { phone: '12', messageType: 'text', text: 'Hi' })
    ).rejects.toThrow(/phone/)
  })
})

describe('bulk send helpers', () => {
  it('fills in the name, or drops the placeholder cleanly', async () => {
    const { personalize } = await import('./bulk')
    expect(personalize('Hi {name}, offer today!', 'Priya')).toBe('Hi Priya, offer today!')
    expect(personalize('Hi {{name}}!', ' Ravi ')).toBe('Hi Ravi!')
    expect(personalize('Hi {name}, offer today!', null)).toBe('Hi, offer today!')
    expect(personalize('{Name} – new stock', '')).toBe('– new stock')
  })

  it('waits about 30 s (25–35 s) between messages', async () => {
    const { nextGapMs, MIN_GAP_MS, MAX_GAP_MS } = await import('./bulk')
    expect(nextGapMs(() => 0)).toBe(MIN_GAP_MS)
    expect(nextGapMs(() => 0.999999)).toBeLessThan(MAX_GAP_MS)
    expect(MIN_GAP_MS).toBe(25_000)
    expect(MAX_GAP_MS).toBe(35_000)
  })
})
