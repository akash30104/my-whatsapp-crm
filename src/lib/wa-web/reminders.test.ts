import { describe, expect, it } from 'vitest'
import { nextSendAt, parseReminderInput } from './reminders'

const SESSION = '11111111-1111-4111-8111-111111111111'
const CONTACT = '22222222-2222-4222-8222-222222222222'
const NOW = new Date('2026-12-13T10:00:00Z')

describe('nextSendAt', () => {
  it('returns null for a one-off reminder', () => {
    expect(nextSendAt(new Date('2026-12-13T09:00:00Z'), 'none', NOW)).toBeNull()
  })
  it('moves a daily reminder to the next day at the same time', () => {
    expect(nextSendAt(new Date('2026-12-13T09:00:00Z'), 'daily', NOW)?.toISOString()).toBe('2026-12-14T09:00:00.000Z')
  })
  it('skips missed days instead of sending them all', () => {
    expect(nextSendAt(new Date('2026-12-01T09:00:00Z'), 'daily', NOW)?.toISOString()).toBe('2026-12-14T09:00:00.000Z')
  })
  it('moves a weekly reminder by 7 days', () => {
    expect(nextSendAt(new Date('2026-12-13T09:00:00Z'), 'weekly', NOW)?.toISOString()).toBe('2026-12-20T09:00:00.000Z')
  })
  it('keeps the day of month and clamps short months', () => {
    const jan31 = new Date('2027-01-31T04:30:00Z')
    const after = new Date('2027-01-31T05:00:00Z')
    expect(nextSendAt(jan31, 'monthly', after)?.toISOString()).toBe('2027-02-28T04:30:00.000Z')
    // Counted from the original date, so March is back on the 31st.
    expect(nextSendAt(jan31, 'monthly', new Date('2027-03-01T00:00:00Z'))?.toISOString()).toBe('2027-03-31T04:30:00.000Z')
  })
})

describe('parseReminderInput', () => {
  const good = {
    session_id: SESSION,
    contact_id: CONTACT,
    message: '  Hi {name}  ',
    send_at: '2026-12-14T04:30:00.000Z',
    repeat: 'weekly',
  }
  it('accepts a valid reminder and trims the message', () => {
    const r = parseReminderInput(good, NOW)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.value.message).toBe('Hi {name}')
      expect(r.value.repeat).toBe('weekly')
    }
  })
  it('defaults repeat to none', () => {
    const r = parseReminderInput({ ...good, repeat: undefined }, NOW)
    expect(r.ok && r.value.repeat).toBe('none')
  })
  it.each([
    ['bad number', { session_id: 'x' }],
    ['bad contact', { contact_id: 'x' }],
    ['empty message', { message: '   ' }],
    ['unknown repeat', { repeat: 'hourly' }],
    ['bad date', { send_at: 'tomorrow' }],
    ['past time', { send_at: '2026-12-13T09:00:00.000Z' }],
    ['over a year ahead', { send_at: '2028-01-01T00:00:00.000Z' }],
  ])('rejects %s', (_label, patch) => {
    expect(parseReminderInput({ ...good, ...patch }, NOW).ok).toBe(false)
  })
})
