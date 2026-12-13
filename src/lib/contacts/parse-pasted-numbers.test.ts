import { describe, expect, it } from 'vitest'
import { parsePastedNumbers } from './parse-pasted-numbers'

describe('parsePastedNumbers', () => {
  it('reads one number per line in any common format', () => {
    const r = parsePastedNumbers('9876543210\n+91 98123 45678\n098111-22222\n91 9800012345\n', '91')
    expect(r.contacts.map((c) => c.phone)).toEqual([
      '+919876543210',
      '+919812345678',
      '+919811122222',
      '+919800012345',
    ])
    expect(r.invalid).toBe(0)
  })

  it('reads several numbers on one line', () => {
    const r = parsePastedNumbers('9876543210, 9812345678; 9811122222', '91')
    expect(r.contacts).toHaveLength(3)
    expect(r.contacts.every((c) => !c.name)).toBe(true)
  })

  it('takes text next to a single number as the name', () => {
    const r = parsePastedNumbers('Priya 98765 43210\n98123 45678 - Ravi K\nAsha, +919811122222', '91')
    expect(r.contacts).toEqual([
      { phone: '+919876543210', name: 'Priya' },
      { phone: '+919812345678', name: 'Ravi K' },
      { phone: '+919811122222', name: 'Asha' },
    ])
  })

  it('drops repeats and counts bad numbers', () => {
    const r = parsePastedNumbers('9876543210\n+91 98765 43210\n12345\nhello\n', '91')
    expect(r.contacts).toHaveLength(1)
    expect(r.duplicates).toBe(1)
    expect(r.invalid).toBe(1)
  })
})
