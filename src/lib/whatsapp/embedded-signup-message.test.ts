import { describe, expect, it } from 'vitest'
import { isFacebookOrigin, parseSignupMessage } from './embedded-signup-message'

describe('isFacebookOrigin', () => {
  it('accepts only https facebook.com origins', () => {
    expect(isFacebookOrigin('https://www.facebook.com')).toBe(true)
    expect(isFacebookOrigin('https://web.facebook.com')).toBe(true)
    expect(isFacebookOrigin('https://facebook.com')).toBe(true)
    expect(isFacebookOrigin('http://www.facebook.com')).toBe(false)
    expect(isFacebookOrigin('https://evilfacebook.com')).toBe(false)
    expect(isFacebookOrigin('https://facebook.com.evil.example')).toBe(false)
    expect(isFacebookOrigin('null')).toBe(false)
  })
})

describe('parseSignupMessage', () => {
  it('reads a coexistence finish (waba only)', () => {
    const raw = JSON.stringify({
      type: 'WA_EMBEDDED_SIGNUP',
      event: 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING',
      data: { waba_id: '1671449891448826' },
    })
    expect(parseSignupMessage(raw)).toEqual({
      kind: 'finish',
      session: { waba_id: '1671449891448826', phone_number_id: null, coexistence: true },
    })
  })

  it('reads a normal finish with a phone number id', () => {
    expect(
      parseSignupMessage({
        type: 'WA_EMBEDDED_SIGNUP',
        event: 'FINISH',
        data: { waba_id: '1', phone_number_id: '2', business_id: '3' },
      })
    ).toEqual({ kind: 'finish', session: { waba_id: '1', phone_number_id: '2', coexistence: false } })
  })

  it('reads cancel and error, ignores everything else', () => {
    expect(
      parseSignupMessage({ type: 'WA_EMBEDDED_SIGNUP', event: 'CANCEL', data: { current_step: 'PHONE_NUMBER_SETUP' } })
    ).toEqual({ kind: 'cancel', step: 'PHONE_NUMBER_SETUP' })
    expect(
      parseSignupMessage({ type: 'WA_EMBEDDED_SIGNUP', event: 'ERROR', data: { error_message: 'boom' } })
    ).toEqual({ kind: 'error', message: 'boom' })
    expect(parseSignupMessage('not json')).toBeNull()
    expect(parseSignupMessage({ type: 'OTHER' })).toBeNull()
    expect(
      parseSignupMessage({ type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH', data: { waba_id: 'abc' } })
    ).toMatchObject({ kind: 'error' })
  })
})
