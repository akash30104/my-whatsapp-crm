/**
 * Server-side client for the wa-gateway (WhatsApp numbers linked by QR
 * code). See wa-gateway/src/server.ts for the other end.
 *
 * Env:
 *   WA_GATEWAY_URL     where the gateway listens (default http://127.0.0.1:3100)
 *   WA_GATEWAY_SECRET  shared secret: Bearer token for calls to the
 *                      gateway AND the HMAC key for its events to us
 */

import crypto from 'node:crypto'

export type GatewayStatus = 'starting' | 'qr' | 'connected' | 'disconnected' | 'logged_out'

export interface GatewaySessionView {
  id: string
  status: GatewayStatus
  /** PNG data URL of the QR code to scan, while status is 'qr'. */
  qr: string | null
  phone: string | null
  name: string | null
  error: string | null
}

export class GatewayError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = 'GatewayError'
    this.status = status
  }
}

function settings() {
  return {
    url: (process.env.WA_GATEWAY_URL?.trim() || 'http://127.0.0.1:3100').replace(/\/+$/, ''),
    secret: process.env.WA_GATEWAY_SECRET?.trim() || '',
  }
}

export function gatewayConfigured(): boolean {
  return settings().secret.length >= 32
}

async function call<T>(path: string, init: { method: 'GET' | 'POST'; body?: unknown }): Promise<T> {
  const { url, secret } = settings()
  if (secret.length < 32) {
    throw new GatewayError(503, 'The WhatsApp gateway is not set up (WA_GATEWAY_SECRET is missing).')
  }
  let res: Response
  try {
    res = await fetch(`${url}${path}`, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${secret}`,
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(30_000),
      cache: 'no-store',
    })
  } catch {
    throw new GatewayError(503, 'The WhatsApp gateway is not running. Start it and try again.')
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string } & T
  if (!res.ok) {
    throw new GatewayError(res.status, data.error || `Gateway error ${res.status}`)
  }
  return data
}

export function gatewayStart(sessionId: string) {
  return call<GatewaySessionView>(`/sessions/${sessionId}/start`, { method: 'POST' })
}

export function gatewayStatus(sessionId: string) {
  return call<GatewaySessionView>(`/sessions/${sessionId}`, { method: 'GET' })
}

export function gatewayLogout(sessionId: string) {
  return call<{ ok: true }>(`/sessions/${sessionId}/logout`, { method: 'POST' })
}

export type GatewayMedia = {
  kind: 'image' | 'video' | 'document' | 'audio'
  url: string
  caption?: string
  filename?: string
}

export async function gatewaySend(
  sessionId: string,
  args: { to: string; text?: string; media?: GatewayMedia }
): Promise<string> {
  const data = await call<{ id: string }>(`/sessions/${sessionId}/messages`, {
    method: 'POST',
    body: args,
  })
  if (!data.id) throw new GatewayError(502, 'The gateway returned no message id.')
  return data.id
}

/** Check `x-wa-gateway-signature` (sha256=<hex HMAC of the raw body>). */
export function verifyGatewaySignature(
  rawBody: string,
  header: string | null,
  secret: string = settings().secret
): boolean {
  if (!header || secret.length < 32) return false
  const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex')
  const a = Buffer.from(header)
  const b = Buffer.from(expected)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}
