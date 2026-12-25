/**
 * wacrm WhatsApp gateway — links WhatsApp numbers by QR code (the same way
 * WhatsApp Web does) using Baileys, and bridges them to the CRM.
 *
 *   CRM → gateway  HTTP, `Authorization: Bearer WA_GATEWAY_SECRET`
 *     POST /sessions/:id/start      start or resume a number (QR if not linked)
 *     GET  /sessions/:id            status, QR (data URL), phone, name
 *     POST /sessions/:id/logout     unlink the number and delete its login files
 *     POST /sessions/:id/messages   send { to, text } or { to, media: {...} }
 *     GET  /health
 *
 *   gateway → CRM  POST CRM_WEBHOOK_URL, body signed with HMAC-SHA256
 *     header x-wa-gateway-signature: sha256=<hex>
 *     events: connection, message, status
 *
 * Unofficial: WhatsApp's terms do not allow third-party clients, and a
 * number can be banned. Keep volumes low and human-like.
 *
 * Env: WA_GATEWAY_SECRET (required), CRM_WEBHOOK_URL (required),
 *      WA_GATEWAY_PORT (3100), WA_GATEWAY_HOST (127.0.0.1),
 *      WA_GATEWAY_SESSIONS_DIR (./sessions),
 *      WA_GATEWAY_AUTH_STORE (files | supabase; supabase also needs
 *      SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY), KEEP_AWAKE_URL (optional)
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { resolve } from 'node:path'
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  type WAMessage,
  type WASocket,
} from 'baileys'
import QRCode from 'qrcode'
import pino from 'pino'
import {
  bearerMatches,
  chatKind,
  isValidPhone,
  isValidSessionId,
  mapAckStatus,
  normalizePhone,
  phoneFromPnJid,
  phoneToJid,
  readableContent,
  sign,
  toIso,
} from './protocol.ts'
import { fileAuthStore, supabaseAuthStore, type AuthStore } from './auth-store.ts'

const SECRET = process.env.WA_GATEWAY_SECRET ?? ''
const WEBHOOK_URL = process.env.CRM_WEBHOOK_URL ?? ''
const PORT = Number(process.env.WA_GATEWAY_PORT ?? 3100)
const HOST = process.env.WA_GATEWAY_HOST ?? '127.0.0.1'
const SESSIONS_DIR = resolve(process.env.WA_GATEWAY_SESSIONS_DIR ?? './sessions')

if (SECRET.length < 32 || !WEBHOOK_URL) {
  console.error('WA_GATEWAY_SECRET (32+ chars) and CRM_WEBHOOK_URL must be set.')
  process.exit(1)
}

const AUTH_STORE: AuthStore =
  process.env.WA_GATEWAY_AUTH_STORE === 'supabase'
    ? supabaseAuthStore(
        process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? '',
        process.env.SUPABASE_SERVICE_ROLE_KEY ?? '',
      )
    : fileAuthStore(SESSIONS_DIR)
if (
  AUTH_STORE.kind === 'supabase' &&
  (!(process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL) || !process.env.SUPABASE_SERVICE_ROLE_KEY)
) {
  console.error('WA_GATEWAY_AUTH_STORE=supabase needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.')
  process.exit(1)
}

const logger = pino({ level: process.env.WA_GATEWAY_LOG_LEVEL ?? 'warn' })

type Status = 'starting' | 'qr' | 'connected' | 'disconnected' | 'logged_out'

interface Session {
  id: string
  sock: WASocket | null
  status: Status
  qr: string | null
  phone: string | null
  name: string | null
  lastError: string | null
  /** ids of messages this gateway sent, so their echoes are not reported back */
  sentIds: Map<string, number>
  retries: number
  stopped: boolean
}

const sessions = new Map<string, Session>()

// ------------------------------------------------------------------
// Events to the CRM
// ------------------------------------------------------------------

async function postEvent(event: Record<string, unknown>): Promise<void> {
  const body = JSON.stringify({ ...event, sent_at: new Date().toISOString() })
  const signature = sign(SECRET, body)
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch(WEBHOOK_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-wa-gateway-signature': signature },
        body,
        signal: AbortSignal.timeout(15_000),
      })
      if (res.ok) {
        if (event.type === 'message') console.log('[gateway] message event delivered to CRM')
        return
      }
      if (res.status >= 400 && res.status < 500) {
        console.error(`[gateway] CRM rejected ${String(event.type)} event: HTTP ${res.status}`)
        return
      }
    } catch (err) {
      if (attempt === 4) console.error('[gateway] could not reach the CRM:', (err as Error).message)
    }
    await new Promise((r) => setTimeout(r, attempt * 2000))
  }
}

function connectionEvent(s: Session) {
  void postEvent({
    type: 'connection',
    session_id: s.id,
    status: s.status,
    phone: s.phone,
    name: s.name,
    error: s.lastError,
  })
}

// ------------------------------------------------------------------
// Sessions
// ------------------------------------------------------------------

function getOrCreate(id: string): Session {
  let s = sessions.get(id)
  if (!s) {
    s = {
      id,
      sock: null,
      status: 'starting',
      qr: null,
      phone: null,
      name: null,
      lastError: null,
      sentIds: new Map(),
      retries: 0,
      stopped: false,
    }
    sessions.set(id, s)
  }
  return s
}

async function resolvePhone(s: Session, jid: string, alt?: string | null): Promise<string | null> {
  const kind = chatKind(jid)
  if (kind === 'user_pn') return phoneFromPnJid(jid)
  if (kind !== 'user_lid') return null
  const fromAlt = phoneFromPnJid(alt)
  if (fromAlt) return fromAlt
  try {
    const pn = await s.sock?.signalRepository.lidMapping.getPNForLID(jid)
    return phoneFromPnJid(pn)
  } catch {
    return null
  }
}

async function handleMessage(s: Session, msg: WAMessage, upsertType: string): Promise<void> {
  const key = msg.key
  const remoteJid = key?.remoteJid ?? ''
  if (!key?.id || chatKind(remoteJid) === 'ignored') return
  if (key.fromMe && s.sentIds.has(key.id)) return

  const content = readableContent(msg.message as Record<string, unknown> | null)
  if (!content) {
    console.log('[gateway] skipped: no readable content')
    return
  }

  const sentAt = toIso(msg.messageTimestamp)
  // Offline/backlog deliveries ("append") older than 2 days are history,
  // not something to answer now.
  if (upsertType !== 'notify' && Date.now() - Date.parse(sentAt) > 2 * 24 * 3600_000) return

  const phone = await resolvePhone(s, remoteJid, (key as { remoteJidAlt?: string }).remoteJidAlt)
  if (!phone) {
    logger.warn({ session: s.id, remoteJid }, 'no phone number for chat; skipped')
    return
  }

  await postEvent({
    type: 'message',
    session_id: s.id,
    message: {
      id: key.id,
      from_me: !!key.fromMe,
      phone,
      push_name: key.fromMe ? null : (msg.pushName ?? null),
      timestamp: sentAt,
      type: content.type,
      text: content.text,
      quoted_id:
        (msg.message?.extendedTextMessage?.contextInfo?.stanzaId as string | undefined) ?? null,
    },
  })
}

async function startSession(id: string): Promise<Session> {
  const s = getOrCreate(id)
  if (s.sock && (s.status === 'connected' || s.status === 'qr' || s.status === 'starting')) return s
  s.stopped = false
  s.status = 'starting'
  s.lastError = null

  const { state, saveCreds } = await AUTH_STORE.open(id)
  let version: [number, number, number] | undefined
  try {
    version = (await fetchLatestBaileysVersion()).version
  } catch {
    version = undefined
  }

  const sock = makeWASocket({
    auth: state,
    logger,
    browser: Browsers.macOS('wacrm'),
    markOnlineOnConnect: false,
    syncFullHistory: false,
    ...(version ? { version } : {}),
  })
  s.sock = sock

  sock.ev.on('creds.update', saveCreds)

  sock.ev.on('connection.update', async (update) => {
    if (s.sock !== sock) return
    if (update.qr) {
      s.status = 'qr'
      s.qr = await QRCode.toDataURL(update.qr, { margin: 1, width: 320 })
      connectionEvent(s)
    }
    if (update.connection === 'open') {
      s.status = 'connected'
      s.qr = null
      s.retries = 0
      s.phone = phoneFromPnJid(sock.user?.id?.replace(/:\d+@/, '@')) ?? normalizePhone(sock.user?.id?.split(':')[0])
      s.name = sock.user?.name ?? sock.user?.verifiedName ?? null
      connectionEvent(s)
    }
    if (update.connection === 'close') {
      const code = (update.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)
        ?.output?.statusCode
      s.sock = null
      s.qr = null
      if (s.stopped) return
      // forbidden (403) = WhatsApp refuses this account. Reconnecting in a
      // loop would hammer a restricted number, so it stops here too.
      if (
        code === DisconnectReason.loggedOut ||
        code === DisconnectReason.connectionReplaced ||
        code === DisconnectReason.forbidden
      ) {
        s.status = 'logged_out'
        s.lastError =
          code === DisconnectReason.loggedOut
            ? 'The number was unlinked from the phone (Linked devices).'
            : code === DisconnectReason.forbidden
              ? 'WhatsApp refused this number (it may be restricted). Open WhatsApp on the phone and follow what it says.'
              : 'Another WhatsApp Web session took over this link.'
        if (code === DisconnectReason.loggedOut) await AUTH_STORE.remove(id)
        connectionEvent(s)
        return
      }
      s.status = 'disconnected'
      s.lastError = update.lastDisconnect?.error?.message ?? null
      connectionEvent(s)
      s.retries += 1
      const delay = Math.min(60_000, 1000 * 2 ** Math.min(s.retries, 6))
      setTimeout(() => {
        if (!s.stopped) void startSession(id).catch((e) => logger.error(e))
      }, code === DisconnectReason.restartRequired ? 500 : delay)
    }
  })

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    for (const m of messages) {
      try {
        await handleMessage(s, m, type)
      } catch (err) {
        logger.error({ err }, 'message handling failed')
      }
    }
  })

  sock.ev.on('messages.update', async (updates) => {
    for (const u of updates) {
      const status = mapAckStatus(u.update?.status)
      if (!u.key?.fromMe || !u.key.id || !status) continue
      await postEvent({ type: 'status', session_id: s.id, message_id: u.key.id, status })
    }
  })

  return s
}

async function logoutSession(id: string): Promise<void> {
  const s = sessions.get(id)
  if (s) {
    s.stopped = true
    try {
      await s.sock?.logout()
    } catch {
      // already closed
    }
    s.sock?.end(undefined)
    sessions.delete(id)
  }
  await AUTH_STORE.remove(id)
}

function rememberSent(s: Session, id: string) {
  const now = Date.now()
  s.sentIds.set(id, now)
  for (const [k, t] of s.sentIds) if (now - t > 10 * 60_000) s.sentIds.delete(k)
}

type MediaKind = 'image' | 'video' | 'document' | 'audio'

async function sendMessage(
  s: Session,
  body: {
    to?: unknown
    text?: unknown
    media?: { kind?: unknown; url?: unknown; caption?: unknown; filename?: unknown; mimetype?: unknown }
  },
): Promise<string> {
  if (!s.sock || s.status !== 'connected') throw new HttpError(409, 'This number is not connected.')
  const to = normalizePhone(typeof body.to === 'string' ? body.to : '')
  if (!isValidPhone(to)) throw new HttpError(400, 'A valid phone number is required.')
  const jid = phoneToJid(to)

  let content: Record<string, unknown>
  if (body.media) {
    const kind = body.media.kind as MediaKind
    const url = typeof body.media.url === 'string' ? body.media.url : ''
    if (!['image', 'video', 'document', 'audio'].includes(kind) || !/^https:\/\//.test(url)) {
      throw new HttpError(400, 'media.kind and an https media.url are required.')
    }
    const caption = typeof body.media.caption === 'string' ? body.media.caption : undefined
    content = { [kind]: { url } }
    if (caption && kind !== 'audio') content.caption = caption
    if (kind === 'document') {
      content.fileName = typeof body.media.filename === 'string' ? body.media.filename : 'file'
      content.mimetype =
        typeof body.media.mimetype === 'string' ? body.media.mimetype : 'application/octet-stream'
    }
    if (kind === 'audio') content.mimetype = 'audio/mp4'
  } else {
    const text = typeof body.text === 'string' ? body.text : ''
    if (!text.trim() || text.length > 65_000) throw new HttpError(400, 'text is required.')
    content = { text }
  }

  const sent = await s.sock.sendMessage(jid, content as never)
  const id = sent?.key?.id
  if (!id) throw new HttpError(502, 'WhatsApp did not accept the message.')
  rememberSent(s, id)
  return id
}

// ------------------------------------------------------------------
// HTTP
// ------------------------------------------------------------------

class HttpError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > 1_000_000) throw new HttpError(413, 'Body too large')
    chunks.push(chunk as Buffer)
  }
  if (chunks.length === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new HttpError(400, 'Invalid JSON')
  }
}

function send(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(JSON.stringify(data))
}

function view(s: Session | undefined, id: string) {
  if (!s) return { id, status: 'disconnected', qr: null, phone: null, name: null, error: null }
  return { id, status: s.status, qr: s.qr, phone: s.phone, name: s.name, error: s.lastError }
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://gateway')
    if (req.method === 'GET' && url.pathname === '/health') {
      return send(res, 200, { ok: true, sessions: sessions.size })
    }
    if (!bearerMatches(req.headers.authorization, SECRET)) {
      return send(res, 401, { error: 'Unauthorized' })
    }

    const match = url.pathname.match(/^\/sessions\/([^/]+)(?:\/(start|logout|messages))?$/)
    if (!match) return send(res, 404, { error: 'Not found' })
    const [, id, action] = match
    if (!isValidSessionId(id)) return send(res, 400, { error: 'Invalid session id' })

    if (req.method === 'GET' && !action) return send(res, 200, view(sessions.get(id), id))
    if (req.method === 'POST' && action === 'start') {
      const s = await startSession(id)
      return send(res, 200, view(s, id))
    }
    if (req.method === 'POST' && action === 'logout') {
      await logoutSession(id)
      return send(res, 200, { ok: true })
    }
    if (req.method === 'POST' && action === 'messages') {
      const s = sessions.get(id)
      if (!s) throw new HttpError(409, 'This number is not connected.')
      const messageId = await sendMessage(s, await readJson(req))
      return send(res, 200, { id: messageId })
    }
    return send(res, 405, { error: 'Method not allowed' })
  } catch (err) {
    if (err instanceof HttpError) return send(res, err.status, { error: err.message })
    logger.error({ err }, 'request failed')
    return send(res, 500, { error: (err as Error).message || 'Gateway error' })
  }
})

// Resume every number that was linked before a restart.
for (const id of await AUTH_STORE.savedIds()) {
  void startSession(id).catch((err) => logger.error({ err }, 'resume failed'))
}

// Free hosts (Render free) put a service to sleep after ~15 minutes
// without incoming web traffic, which would take every linked number
// offline. When KEEP_AWAKE_URL is set (the app's own public /api/health),
// visit it every 10 minutes.
// The CRM's scheduled jobs (delayed automations, Flow waits) need a call
// every minute. When RUN_CRM_CRON=1 and AUTOMATION_CRON_SECRET is set,
// the gateway does that on the same machine, next to the CRM.
const CRON_SECRET = process.env.AUTOMATION_CRON_SECRET ?? ''
if (process.env.RUN_CRM_CRON === '1' && CRON_SECRET) {
  const origin = new URL(WEBHOOK_URL).origin
  setInterval(() => {
    for (const path of ['/api/automations/cron', '/api/flows/cron', '/api/wa-web/bulk/cron', '/api/wa-web/reminders/cron']) {
      fetch(origin + path, {
        headers: { 'x-cron-secret': CRON_SECRET },
        signal: AbortSignal.timeout(55_000),
      })
        .then((res) => {
          if (!res.ok) console.error(`[gateway] ${path} -> HTTP ${res.status}`)
        })
        .catch(() => {})
    }
  }, 60_000).unref()
}

const KEEP_AWAKE_URL = process.env.KEEP_AWAKE_URL ?? ''
if (/^https:\/\//.test(KEEP_AWAKE_URL)) {
  setInterval(() => {
    fetch(KEEP_AWAKE_URL, { signal: AbortSignal.timeout(30_000) }).catch(() => {})
  }, 10 * 60_000).unref()
}

server.listen(PORT, HOST, () => {
  console.log(
    `[gateway] listening on http://${HOST}:${PORT} (logins in ${AUTH_STORE.kind === 'supabase' ? 'Supabase' : SESSIONS_DIR})`,
  )
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    for (const s of sessions.values()) {
      s.stopped = true
      s.sock?.end(undefined)
    }
    server.close(() => process.exit(0))
  })
}
