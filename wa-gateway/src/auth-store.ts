/**
 * Where each linked number's WhatsApp login (Signal keys + creds) is kept.
 *
 * - files (default): ./sessions/<id>/… via Baileys' useMultiFileAuthState.
 * - supabase: the `wa_web_auth` table (migration 073), for hosts whose disk
 *   is wiped on restart (e.g. Render free). Rows are cached in memory and
 *   written through on every change, so a restart resumes without a new
 *   QR scan. Needs SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY; the table is
 *   unreadable to signed-in users (RLS on, no policies, grants revoked).
 */

import { mkdir, readdir, rm, chmod } from 'node:fs/promises'
import { join } from 'node:path'
import {
  BufferJSON,
  initAuthCreds,
  proto,
  useMultiFileAuthState,
  type AuthenticationState,
  type SignalDataTypeMap,
} from 'baileys'
import { isValidSessionId } from './protocol.ts'

export interface AuthStore {
  kind: 'files' | 'supabase'
  open(id: string): Promise<{ state: AuthenticationState; saveCreds: () => Promise<void> }>
  remove(id: string): Promise<void>
  /** Sessions that have a saved login, to resume after a restart. */
  savedIds(): Promise<string[]>
}

// ------------------------------------------------------------------
// Files
// ------------------------------------------------------------------

export function fileAuthStore(dir: string): AuthStore {
  return {
    kind: 'files',
    async open(id) {
      const folder = join(dir, id)
      await mkdir(folder, { recursive: true, mode: 0o700 })
      await chmod(folder, 0o700)
      return useMultiFileAuthState(folder)
    },
    async remove(id) {
      await rm(join(dir, id), { recursive: true, force: true })
    },
    async savedIds() {
      await mkdir(dir, { recursive: true, mode: 0o700 })
      return (await readdir(dir, { withFileTypes: true }))
        .filter((e) => e.isDirectory() && isValidSessionId(e.name))
        .map((e) => e.name)
    },
  }
}

// ------------------------------------------------------------------
// Supabase (PostgREST, service role)
// ------------------------------------------------------------------

const PAGE = 1000
const CHUNK = 100

/** PostgREST `in.(…)` list; keys never contain double quotes. */
function inList(keys: string[]): string {
  return `(${keys.map((k) => `"${k.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(',')})`
}

export function supabaseAuthStore(url: string, serviceKey: string): AuthStore {
  const base = `${url.replace(/\/$/, '')}/rest/v1/wa_web_auth`
  const headers = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    'content-type': 'application/json',
  }

  async function call(path: string, init: RequestInit & { headers?: Record<string, string> } = {}) {
    const res = await fetch(`${base}${path}`, {
      ...init,
      headers: { ...headers, ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(20_000),
    })
    if (!res.ok) {
      throw new Error(`auth store ${init.method ?? 'GET'} failed: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`)
    }
    return res
  }

  async function loadAll(id: string): Promise<Map<string, string>> {
    const rows = new Map<string, string>()
    for (let from = 0; ; from += PAGE) {
      const res = await call(`?session_id=eq.${id}&select=key,value&order=key`, {
        headers: { Range: `${from}-${from + PAGE - 1}` },
      })
      const page = (await res.json()) as { key: string; value: string }[]
      for (const r of page) rows.set(r.key, r.value)
      if (page.length < PAGE) break
    }
    return rows
  }

  async function upsert(id: string, entries: [string, string][]) {
    for (let i = 0; i < entries.length; i += CHUNK) {
      const body = entries.slice(i, i + CHUNK).map(([key, value]) => ({ session_id: id, key, value }))
      await call('?on_conflict=session_id,key', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify(body),
      })
    }
  }

  async function del(id: string, keys: string[]) {
    for (let i = 0; i < keys.length; i += CHUNK) {
      await call(`?session_id=eq.${id}&key=in.${encodeURIComponent(inList(keys.slice(i, i + CHUNK)))}`, {
        method: 'DELETE',
        headers: { Prefer: 'return=minimal' },
      })
    }
  }

  return {
    kind: 'supabase',
    async open(id) {
      if (!isValidSessionId(id)) throw new Error('invalid session id')
      const rows = await loadAll(id)
      const parse = (raw: string | undefined) => (raw === undefined ? null : JSON.parse(raw, BufferJSON.reviver))
      const creds = parse(rows.get('creds')) ?? initAuthCreds()

      // One write at a time per number, in order, so a later change never
      // lands before an earlier one.
      let queue: Promise<void> = Promise.resolve()
      const enqueue = (work: () => Promise<void>) => {
        const next = queue.then(work)
        queue = next.catch((err) => console.error('[gateway] could not save login data:', (err as Error).message))
        return next
      }

      const state: AuthenticationState = {
        creds,
        keys: {
          get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
            const data: { [id: string]: SignalDataTypeMap[T] } = {}
            for (const kid of ids) {
              let value = parse(rows.get(`${type}-${kid}`))
              if (type === 'app-state-sync-key' && value) {
                value = proto.Message.AppStateSyncKeyData.fromObject(value)
              }
              if (value !== null && value !== undefined) data[kid] = value
            }
            return data
          },
          set: async (data) => {
            const writes: [string, string][] = []
            const deletes: string[] = []
            for (const type in data) {
              const group = data[type as keyof SignalDataTypeMap] ?? {}
              for (const kid in group) {
                const key = `${type}-${kid}`
                const value = (group as Record<string, unknown>)[kid]
                if (value) {
                  const raw = JSON.stringify(value, BufferJSON.replacer)
                  rows.set(key, raw)
                  writes.push([key, raw])
                } else {
                  rows.delete(key)
                  deletes.push(key)
                }
              }
            }
            await enqueue(async () => {
              if (writes.length) await upsert(id, writes)
              if (deletes.length) await del(id, deletes)
            })
          },
        },
      }

      const saveCreds = () =>
        enqueue(async () => {
          const raw = JSON.stringify(state.creds, BufferJSON.replacer)
          rows.set('creds', raw)
          await upsert(id, [['creds', raw]])
        })

      return { state, saveCreds }
    },
    async remove(id) {
      if (!isValidSessionId(id)) return
      await call(`?session_id=eq.${id}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } })
    },
    async savedIds() {
      const res = await call('?key=eq.creds&select=session_id')
      return ((await res.json()) as { session_id: string }[])
        .map((r) => r.session_id)
        .filter(isValidSessionId)
    },
  }
}
