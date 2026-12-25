import type { SupabaseClient } from '@supabase/supabase-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ gatewaySend: vi.fn(), sendTemplate: vi.fn() }))
vi.mock('@/lib/wa-web/gateway', async (orig) => ({ ...(await orig<object>()), gatewaySend: h.gatewaySend }))
vi.mock('@/lib/whatsapp/meta-api', async (orig) => ({ ...(await orig<object>()), sendTemplateMessage: h.sendTemplate }))

import { runBulkSend } from '@/lib/wa-web/bulk'
import { deliverBroadcast, type BroadcastPlan } from '@/lib/whatsapp/broadcast-core'
import { MetaApiError } from '@/lib/whatsapp/meta-api'
import {
  campaignsPaused, handleSubscriptionMessage, pauseCampaigns, recordConsents, resumeCampaigns, screenPhones,
} from './protection'

type Row = Record<string, unknown>
const KEYS: Record<string, string[]> = { suppression_list: ['account_id', 'phone'], messaging_protection: ['account_id'] }

/** Small in-memory stand-in for the PostgREST calls these modules make. */
function fakeDb(tables: Record<string, Row[]>) {
  let nextId = 1000
  const from = (name: string) => {
    const rows = (tables[name] ??= [])
    const filters: ((r: Row) => boolean)[] = []
    let op: 'select' | 'update' | 'delete' = 'select'
    let patch: Row = {}
    let range: [number, number] | null = null
    const run = () => {
      const hit = rows.filter((r) => filters.every((f) => f(r)))
      if (op === 'update') hit.forEach((r) => Object.assign(r, patch))
      if (op === 'delete') tables[name] = rows.filter((r) => !hit.includes(r))
      const out = range ? hit.slice(range[0], range[1] + 1) : hit
      return { data: out.map((r) => ({ ...r })), error: null, count: hit.length }
    }
    const add = (input: Row | Row[]) => {
      for (const r of [input].flat()) rows.push({ id: nextId++, ...r })
      return Promise.resolve({ data: null, error: null })
    }
    const q = {
      select: () => q,
      order: () => q,
      limit: (n: number) => ((range = [0, n - 1]), q),
      range: (a: number, b: number) => ((range = [a, b]), q),
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), q),
      in: (k: string, v: unknown[]) => (filters.push((r) => v.includes(r[k])), q),
      or: () => (filters.push((r) => !r.lease_until || Date.parse(String(r.lease_until)) < Date.now()), q),
      update: (p: Row) => ((op = 'update'), (patch = p), q),
      delete: () => ((op = 'delete'), q),
      insert: add,
      upsert: (r: Row, o?: { ignoreDuplicates?: boolean }) => {
        const found = rows.find((x) => (KEYS[name] ?? ['id']).every((k) => x[k] === r[k]))
        if (!found) return add(r)
        if (!o?.ignoreDuplicates) Object.assign(found, r)
        return Promise.resolve({ data: null, error: null })
      },
      maybeSingle: () => {
        const { data } = run()
        return Promise.resolve({ data: data[0] ?? null, error: null })
      },
      then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, bad),
    }
    return q
  }
  return { from } as unknown as SupabaseClient
}

const ACC = 'acc'
const granted = (phone: string, id: number) => ({ id, account_id: ACC, phone, status: 'granted' })
const recipient = (id: number, phone: string, extra: Row = {}) => ({
  id, bulk_id: 'b', contact_id: null, phone, name: null, status: 'pending', sent_at: null, ...extra,
})
function bulkTables(recipients: Row[]): Record<string, Row[]> {
  return {
    wa_web_sessions: [{ id: 's', account_id: ACC, label: 'Shop', status: 'connected', phone: '911', created_by: 'u' }],
    wa_web_bulk_sends: [
      { id: 'b', account_id: ACC, created_by: 'u', session_id: 's', message_text: 'Hello', status: 'sending', sent_count: 0, failed_count: 0, lease_until: null },
    ],
    wa_web_bulk_recipients: recipients,
    contact_consents: [granted('919000000001', 1), granted('919000000002', 2), granted('919000000003', 3)],
    suppression_list: [],
    messaging_protection: [],
    compliance_events: [],
    admin_audit_logs: [],
    broadcasts: [],
    profiles: [],
    accounts: [],
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  h.gatewaySend.mockReset().mockResolvedValue('wa-id')
  h.sendTemplate.mockReset().mockResolvedValue({ messageId: 'wamid.1' })
})
afterEach(() => vi.useRealTimers())

describe('consent and unsubscribe', () => {
  it('flags people with no opt-in and unsubscribed people', async () => {
    const t = bulkTables([])
    t.suppression_list.push({ account_id: ACC, phone: '919000000002' })
    const blocked = await screenPhones(fakeDb(t), ACC, ['+91 90000 00001', '919000000002', '919999999999'])
    expect([...blocked]).toEqual([['919999999999', 'no_consent'], ['919000000002', 'suppressed']])
  })

  it('refuses to answer (so nothing is sent) when the database fails', async () => {
    const bad = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: 'down' } }) }) }) }) }
    await expect(campaignsPaused(bad as unknown as SupabaseClient, ACC)).rejects.toThrow('down')
  })

  it('STOP blocks, recording consent by hand does not undo it, START does', async () => {
    const db = fakeDb(bulkTables([]))
    const P = '919000000001'
    expect(await handleSubscriptionMessage(db, ACC, P, 'vendam')).toBe(true)
    await recordConsents(db, { accountId: ACC, phones: [P], source: 'other', note: 'x', userId: 'u' })
    expect((await screenPhones(db, ACC, [P])).get(P)).toBe('suppressed')
    expect(await handleSubscriptionMessage(db, ACC, P, 'START')).toBe(false)
    expect((await screenPhones(db, ACC, [P])).size).toBe(0)
  })
})

describe('bulk send', () => {
  it('skips unsubscribed people; a missing opt-in does not block', async () => {
    const t = bulkTables([recipient(1, '919999999999'), recipient(2, '919000000002'), recipient(3, '919000000003')])
    t.suppression_list.push({ account_id: ACC, phone: '919000000002' })
    const run = runBulkSend(fakeDb(t), 'b')
    await vi.runAllTimersAsync()
    await run
    expect(h.gatewaySend.mock.calls.map((c) => c[1].to)).toEqual(['919999999999', '919000000003'])
    expect(t.wa_web_bulk_sends[0]).toMatchObject({ status: 'sent', sent_count: 2, failed_count: 1 })
  })

  it('emergency stop halts it, keeps the rest pending, and resume does not repeat anyone', async () => {
    const t = bulkTables([recipient(1, '919000000001'), recipient(2, '919000000002'), recipient(3, '919000000003')])
    const db = fakeDb(t)
    const run = runBulkSend(db, 'b')
    await vi.advanceTimersByTimeAsync(1000)
    await pauseCampaigns(db, { accountId: ACC, kind: 'manual', reason: 'test' })
    await vi.runAllTimersAsync()
    await run
    expect(h.gatewaySend).toHaveBeenCalledTimes(1)
    expect(t.wa_web_bulk_recipients.filter((r) => r.status === 'pending')).toHaveLength(2)
    expect(t.compliance_events[0]).toMatchObject({ kind: 'campaigns_paused', severity: 'critical' })

    await resumeCampaigns(db, { accountId: ACC, userId: 'u', note: 'checked phone' })
    expect(t.wa_web_bulk_sends[0].status).toBe('paused') // each campaign is resumed by hand
    t.wa_web_bulk_sends[0].status = 'sending'
    const again = runBulkSend(db, 'b')
    await vi.runAllTimersAsync()
    await again
    expect(h.gatewaySend.mock.calls.map((c) => c[1].to)).toEqual(['919000000001', '919000000002', '919000000003'])
  })

  it('two runners never send the same list', async () => {
    const t = bulkTables([recipient(1, '919000000001'), recipient(2, '919000000002')])
    const db = fakeDb(t)
    const runs = Promise.all([runBulkSend(db, 'b'), runBulkSend(db, 'b')])
    await vi.runAllTimersAsync()
    await runs
    expect(h.gatewaySend).toHaveBeenCalledTimes(2)
  })

  it('does not resend to someone a crashed runner had already claimed', async () => {
    const t = bulkTables([recipient(1, '919000000001', { sent_at: '2026-12-13T10:00:00Z' }), recipient(2, '919000000002')])
    const run = runBulkSend(fakeDb(t), 'b')
    await vi.runAllTimersAsync()
    await run
    expect(h.gatewaySend.mock.calls.map((c) => c[1].to)).toEqual(['919000000002'])
  })

  it('pauses when the number is offline and keeps the person pending', async () => {
    const t = bulkTables([recipient(1, '919000000001')])
    t.wa_web_sessions[0].status = 'disconnected'
    await runBulkSend(fakeDb(t), 'b')
    expect(h.gatewaySend).not.toHaveBeenCalled()
    expect(t.wa_web_bulk_sends[0].status).toBe('paused')
    expect(t.wa_web_bulk_recipients[0].status).toBe('pending')
  })
})

describe('Meta broadcast', () => {
  const setup = () => {
    const t = bulkTables([])
    t.broadcasts.push({ id: 'm', account_id: ACC, status: 'sending', delivery_lease_until: 'x' })
    t.broadcast_recipients = [1, 2, 3].map((n) => ({ id: `r${n}`, broadcast_id: 'm', status: 'pending' }))
    const plan = {
      broadcastId: 'm', accountId: ACC, templateName: 'x', templateLanguage: 'en', phoneNumberId: 'p', accessToken: 'a',
      templateRow: null, rejected: 0,
      planned: [1, 2, 3].map((n) => ({ recipientRowId: `r${n}`, phone: `91900000000${n}`, params: [] })),
    } as BroadcastPlan
    return { t, plan }
  }

  it('an account restriction stops everything at once and is not retried', async () => {
    const { t, plan } = setup()
    h.sendTemplate.mockRejectedValue(new MetaApiError('Account locked', { code: 131031, httpStatus: 403 }))
    await deliverBroadcast(fakeDb(t), plan)
    expect(h.sendTemplate).toHaveBeenCalledTimes(1)
    expect(t.messaging_protection[0]).toMatchObject({ paused: true, pause_kind: 'automatic' })
    expect(t.broadcast_recipients.map((r) => r.status)).toEqual(['failed', 'pending', 'pending'])
  })

  it('a customer who turned off marketing is unsubscribed; the rest continue', async () => {
    const { t, plan } = setup()
    h.sendTemplate.mockRejectedValueOnce(new MetaApiError('User stopped marketing', { code: 131050, httpStatus: 400 }))
    await deliverBroadcast(fakeDb(t), plan)
    expect(h.sendTemplate).toHaveBeenCalledTimes(3)
    expect(t.suppression_list[0]).toMatchObject({ phone: '919000000001', reason: 'meta_opt_out' })
    expect(t.messaging_protection).toHaveLength(0)
  })
})
