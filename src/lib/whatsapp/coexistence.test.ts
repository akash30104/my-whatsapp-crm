import { describe, expect, it } from 'vitest'
import {
  HISTORY_DECLINED_CODE,
  isCoexistenceWebhookField,
  isWithinSyncWindow,
  parseHistory,
  parseMessageEchoes,
  parseStateSync,
  syncedMessageText,
} from './coexistence'

const BSUID = 'US.13491208655302741918'

describe('isCoexistenceWebhookField', () => {
  it('accepts only the three coexistence fields', () => {
    expect(isCoexistenceWebhookField('smb_message_echoes')).toBe(true)
    expect(isCoexistenceWebhookField('history')).toBe(true)
    expect(isCoexistenceWebhookField('smb_app_state_sync')).toBe(true)
    expect(isCoexistenceWebhookField('messages')).toBe(false)
    expect(isCoexistenceWebhookField(undefined)).toBe(false)
  })
})

describe('isWithinSyncWindow', () => {
  const start = '2026-12-13T00:00:00.000Z'
  const t0 = Date.parse(start)
  it('is open for 24 hours after onboarding', () => {
    expect(isWithinSyncWindow(start, t0 + 60_000)).toBe(true)
    expect(isWithinSyncWindow(start, t0 + 24 * 3600_000)).toBe(true)
  })
  it('is closed afterwards, before, or without a date', () => {
    expect(isWithinSyncWindow(start, t0 + 24 * 3600_000 + 1)).toBe(false)
    expect(isWithinSyncWindow(start, t0 - 1)).toBe(false)
    expect(isWithinSyncWindow(null, t0)).toBe(false)
    expect(isWithinSyncWindow('not a date', t0)).toBe(false)
  })
})

describe('syncedMessageText', () => {
  it('uses the text body, a caption, or a placeholder', () => {
    expect(syncedMessageText({ type: 'text', text: { body: 'Hi there' } })).toBe('Hi there')
    expect(syncedMessageText({ type: 'image', image: { caption: 'Invoice' } })).toBe('Invoice')
    expect(syncedMessageText({ type: 'image', image: {} })).toBe('[image]')
    expect(syncedMessageText({ type: 'audio', audio: {} })).toBe('[voice note]')
    expect(syncedMessageText({ type: 'media_placeholder' })).toBe('[media]')
    expect(syncedMessageText({ type: 'location', location: { name: 'Office' } })).toBe(
      '[location] Office'
    )
  })
})

describe('parseMessageEchoes', () => {
  const value = {
    messaging_product: 'whatsapp',
    metadata: { display_phone_number: '15550783881', phone_number_id: '106540352242922' },
    contacts: [{ wa_id: '16505551234', user_id: BSUID, profile: { name: 'Pablo' } }],
    message_echoes: [
      {
        from: '15550783881',
        to: '16505551234',
        to_user_id: BSUID,
        id: 'wamid.ECHO1',
        timestamp: '1739321024',
        type: 'text',
        text: { body: 'Sent from the phone' },
      },
      { from: '15550783881', to: '16505551234', id: 'wamid.EDIT', timestamp: '1739321025', type: 'edit' },
      { from: '15550783881', id: 'wamid.NOBODY', timestamp: '1739321026', type: 'text', text: { body: 'x' } },
    ],
  }

  it('turns phone-app messages into outbound records for the customer', () => {
    const out = parseMessageEchoes(value)
    expect(out).toHaveLength(1)
    expect(out[0]).toEqual({
      id: 'wamid.ECHO1',
      sentAt: new Date(1739321024 * 1000).toISOString(),
      direction: 'outbound',
      contact: { phone: '16505551234', waUserId: BSUID, name: 'Pablo' },
      text: 'Sent from the phone',
      metaType: 'text',
      status: null,
    })
  })

  it('ignores junk', () => {
    expect(parseMessageEchoes(null)).toEqual([])
    expect(parseMessageEchoes({ message_echoes: 'nope' })).toEqual([])
  })
})

describe('parseHistory', () => {
  it('splits a thread into inbound and outbound messages with progress', () => {
    const parsed = parseHistory({
      messaging_product: 'whatsapp',
      metadata: { phone_number_id: '106540352242922' },
      history: [
        {
          metadata: { phase: 1, chunk_order: 2, progress: 55 },
          threads: [
            {
              id: '16505551234',
              context: { wa_id: '16505551234', user_id: BSUID },
              messages: [
                {
                  from: '16505551234',
                  id: 'wamid.IN',
                  timestamp: '1739000000',
                  type: 'text',
                  text: { body: 'Hello?' },
                  history_context: { status: 'READ' },
                },
                {
                  from: '15550783881',
                  id: 'wamid.OUT',
                  timestamp: '1739000060',
                  type: 'text',
                  text: { body: 'Yes, how can I help?' },
                  history_context: { status: 'DELIVERED' },
                },
              ],
            },
          ],
        },
      ],
    })
    expect(parsed.error).toBeNull()
    expect(parsed.chunks).toHaveLength(1)
    const [chunk] = parsed.chunks
    expect(chunk).toMatchObject({ phase: 1, chunkOrder: 2, progress: 55 })
    expect(chunk.messages.map((m) => [m.id, m.direction, m.status])).toEqual([
      ['wamid.IN', 'inbound', null],
      ['wamid.OUT', 'outbound', 'delivered'],
    ])
    expect(chunk.messages[1].contact).toEqual({ phone: '16505551234', waUserId: BSUID, name: '' })
  })

  it('reports a declined history share', () => {
    const parsed = parseHistory({
      history: [
        {
          errors: [
            {
              code: HISTORY_DECLINED_CODE,
              title: 'History sync is turned off by the business from the WhatsApp Business App.',
            },
          ],
        },
      ],
    })
    expect(parsed.chunks).toEqual([])
    expect(parsed.error?.code).toBe(HISTORY_DECLINED_CODE)
    expect(parsed.error?.message).toMatch(/turned off/)
  })
})

describe('parseStateSync', () => {
  it('reads contact adds and removes', () => {
    const out = parseStateSync({
      state_sync: [
        {
          type: 'contact',
          contact: { full_name: 'Pablo Morales', first_name: 'Pablo', phone_number: '16505551234', user_id: BSUID },
          action: 'add',
          metadata: { timestamp: '1739321024' },
        },
        { type: 'contact', contact: { phone_number: '+1 650 555 9999' }, action: 'remove' },
        { type: 'label', action: 'add' },
        { type: 'contact', contact: {}, action: 'add' },
      ],
    })
    expect(out).toEqual([
      { action: 'add', phone: '16505551234', waUserId: BSUID, name: 'Pablo Morales' },
      { action: 'remove', phone: '16505559999', waUserId: null, name: '' },
    ])
  })
})
