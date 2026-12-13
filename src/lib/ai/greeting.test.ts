import { describe, expect, it } from 'vitest'
import { isGreeting } from './greeting'

describe('isGreeting', () => {
  it('accepts plain greetings', () => {
    for (const t of ['Hi', 'hi sir', 'Hii', 'Hello!', 'hai', 'Vanakkam 🙏', 'Good morning sir', 'hey there', 'HELLO MADAM']) {
      expect(isGreeting(t), t).toBe(true)
    }
  })
  it('rejects real questions and non-greetings', () => {
    for (const t of ['', 'sir', 'good', 'Driver vacancy', 'hi I need a driver job', 'Hi, what do you offer?', 'ok', '[image]', null]) {
      expect(isGreeting(t as string), String(t)).toBe(false)
    }
  })
})
