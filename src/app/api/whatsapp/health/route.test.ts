import { beforeEach, describe, expect, it, vi } from 'vitest'

let storedConfig: Record<string, unknown> | null = null
let sessions: { phone: string | null; status: string }[] = []
const getPhoneNumberHealth = vi.fn()

vi.mock('@/lib/auth/account', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/account')>('@/lib/auth/account')
  return {
    ...actual,
    getCurrentAccount: vi.fn(async () => ({
      userId: 'user-1',
      accountId: 'acct-1',
      role: 'viewer',
      account: { id: 'acct-1', name: 'Acme' },
      supabase: {
        from: (table: string) => {
          const b: Record<string, unknown> = {}
          b.select = () => b
          b.eq = () => (table === 'wa_web_sessions' ? Promise.resolve({ data: sessions, error: null }) : b)
          b.maybeSingle = async () => ({ data: storedConfig, error: null })
          return b
        },
      },
    })),
  }
})

vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (v: string) => `plain:${v}` }))
vi.mock('@/lib/whatsapp/meta-api', () => ({
  getPhoneNumberHealth: (args: unknown) => getPhoneNumberHealth(args),
}))

import { GET } from './route'

beforeEach(() => {
  storedConfig = null
  sessions = []
  getPhoneNumberHealth.mockReset()
})

describe('GET /api/whatsapp/health', () => {
  it('reports disconnected without calling Meta when no number is connected', async () => {
    const res = await GET()
    expect(await res.json()).toMatchObject({ state: 'disconnected', quality: 'UNKNOWN', limit: null })
    expect(getPhoneNumberHealth).not.toHaveBeenCalled()
  })

  it('reports linked numbers when Meta is not set up', async () => {
    sessions = [
      { phone: '911', status: 'connected' },
      { phone: '912', status: 'disconnected' },
    ]
    const res = await GET()
    expect(await res.json()).toMatchObject({ state: 'linked', linked: { connected: 1, total: 2 } })
    expect(res.headers.get('Cache-Control')).toBe('no-store')
  })

  it('stays disconnected when every linked number is offline', async () => {
    sessions = [{ phone: '911', status: 'logged_out' }]
    expect(await (await GET()).json()).toMatchObject({ state: 'disconnected' })
  })

  it('does not hide a broken Meta number behind linked numbers', async () => {
    storedConfig = { phone_number_id: 'pn-1', access_token: 'enc', status: 'disconnected' }
    sessions = [{ phone: '911', status: 'connected' }]
    expect(await (await GET()).json()).toMatchObject({ state: 'disconnected' })
  })

  it('returns the quality rating and messaging limit from Meta', async () => {
    storedConfig = { phone_number_id: 'pn-1', access_token: 'enc', status: 'connected' }
    getPhoneNumberHealth.mockResolvedValue({
      id: 'pn-1',
      display_phone_number: '+44 7700 900123',
      quality_rating: 'GREEN',
      whatsapp_business_manager_messaging_limit: 'TIER_2K',
    })
    const res = await GET()
    expect(getPhoneNumberHealth).toHaveBeenCalledWith({ phoneNumberId: 'pn-1', accessToken: 'plain:enc' })
    expect(res.headers.get('Cache-Control')).toBe('private, max-age=300')
    expect(await res.json()).toEqual({
      state: 'connected',
      displayPhoneNumber: '+44 7700 900123',
      quality: 'GREEN',
      limit: { kind: 'tier', perDay: 2000 },
    })
  })

  it('degrades to unavailable when Meta rejects the lookup', async () => {
    storedConfig = { phone_number_id: 'pn-1', access_token: 'enc', status: 'connected' }
    getPhoneNumberHealth.mockRejectedValue(new Error('expired token'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await GET()
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ state: 'unavailable' })
  })
})
