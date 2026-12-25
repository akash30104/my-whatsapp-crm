import { describe, expect, it } from 'vitest'
import { subscriptionIntent } from './opt-out'

describe('subscriptionIntent', () => {
  it.each([
    'STOP', 'stop.', 'Please stop', 'Unsubscribe', 'REMOVE ME', 'cancel', 'Not interested', "Don't message me", 'I’m not interested',
    'vendam', 'Vendam sir', 'enakku vendam', 'message pannathinga', 'msg anupadhinga pls',
    'வேண்டாம்', 'எனக்கு வேண்டாம்', 'நிறுத்துங்கள்', 'மெசேஜ் அனுப்பாதீங்க',
  ])('opts out: %s', (text) => expect(subscriptionIntent(text)).toBe('opt_out'))

  it.each([
    'Can I cancel my order?', 'bus stop enga irukku', 'venum', 'Driver vacancy', 'stop by the shop tomorrow',
    'வேலை வேண்டும்', '', null,
  ])('leaves alone: %s', (text) => expect(subscriptionIntent(text)).toBeNull())

  it('reads START as opting back in', () => expect(subscriptionIntent('Start')).toBe('opt_in'))
})
