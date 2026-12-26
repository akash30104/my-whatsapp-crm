import { expect, it } from 'vitest'
import { linkedSummary } from './linked-summary'

it('counts the phones that are online', () => {
  expect(
    linkedSummary([
      { phone: '911', status: 'connected' },
      { phone: '912', status: 'logged_out' },
    ]),
  ).toEqual({ connected: 1, total: 2 })
})

it('counts a phone once when an old row for it is logged out', () => {
  const rows = [
    { phone: '911', status: 'connected' },
    { phone: '911', status: 'logged_out' },
  ]
  expect(linkedSummary(rows)).toEqual({ connected: 1, total: 1 })
  expect(linkedSummary(rows.reverse())).toEqual({ connected: 1, total: 1 })
})

it('ignores numbers whose QR code was never scanned', () => {
  expect(linkedSummary([{ phone: null, status: 'qr' }])).toEqual({ connected: 0, total: 0 })
})
