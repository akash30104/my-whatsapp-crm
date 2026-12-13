import { afterEach, describe, expect, it, vi } from 'vitest'
import { startCoexistenceSync, type CoexistenceSyncConfig } from './coexistence-sync'

function fakeDb() {
  const updates: Record<string, unknown>[] = []
  const db = {
    from: () => ({
      update: (patch: Record<string, unknown>) => {
        updates.push(patch)
        const chain = { eq: () => chain, then: (r: (v: { error: null }) => void) => r({ error: null }) }
        return chain
      },
    }),
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { db: db as any, updates }
}

const NOW = Date.parse('2026-12-13T10:00:00.000Z')
const base: CoexistenceSyncConfig = {
  id: 'cfg',
  account_id: 'acc',
  phone_number_id: '123',
  coexistence_onboarded_at: '2026-12-13T09:00:00.000Z',
  contacts_sync_requested_at: null,
  history_sync_requested_at: null,
}

afterEach(() => vi.unstubAllGlobals())

describe('startCoexistenceSync', () => {
  it('requests contacts then history, once each', async () => {
    const calls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: { body: string }) => {
        calls.push(`${url.split('/').slice(-2).join('/')} ${JSON.parse(init.body).sync_type}`)
        return new Response(JSON.stringify({ messaging_product: 'whatsapp', request_id: 'r1' }))
      })
    )
    const { db, updates } = fakeDb()
    const result = await startCoexistenceSync(db, base, 'token', NOW)
    expect(result).toEqual({ contacts: 'requested', history: 'requested', errors: [] })
    expect(calls).toEqual(['123/smb_app_data smb_app_state_sync', '123/smb_app_data history'])
    expect(updates.map((u) => Object.keys(u)[0])).toEqual([
      'contacts_sync_requested_at',
      'history_sync_requested_at',
    ])
  })

  it('never repeats a sync that was already requested', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const { db } = fakeDb()
    const result = await startCoexistenceSync(
      db,
      { ...base, contacts_sync_requested_at: 'x', history_sync_requested_at: 'y' },
      'token',
      NOW
    )
    expect(result.contacts).toBe('already_requested')
    expect(result.history).toBe('already_requested')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not call Meta after the 24-hour window', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const { db } = fakeDb()
    const result = await startCoexistenceSync(db, base, 'token', NOW + 25 * 3600_000)
    expect(result).toMatchObject({ contacts: 'window_closed', history: 'window_closed' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('reports a Meta failure without recording the step', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ error: { message: 'Not allowed', code: 100 } }), { status: 400 })
      )
    )
    const { db, updates } = fakeDb()
    const result = await startCoexistenceSync(db, base, 'token', NOW)
    expect(result.contacts).toBe('failed')
    expect(result.history).toBe('failed')
    expect(result.errors).toHaveLength(2)
    expect(updates).toEqual([])
  })
})
