import { NextResponse, after } from 'next/server'
import { verifyGatewaySignature } from '@/lib/wa-web/gateway'
import { parseGatewayEvent } from '@/lib/wa-web/events'
import { handleLinkedMessage, handleLinkedStatus } from '@/lib/wa-web/inbound'
import { waWebAdmin } from '@/lib/wa-web/admin'
import { pauseCampaigns } from '@/lib/protection/protection'
import { readCappedBody } from '@/lib/whatsapp/webhook-body'

export const maxDuration = 60

/**
 * POST /api/wa-web/webhook — events from the wa-gateway (QR-linked
 * numbers). Authenticated by an HMAC of the raw body with
 * WA_GATEWAY_SECRET; events older than 10 minutes are refused.
 */
export async function POST(request: Request) {
  const rawBody = await readCappedBody(request)
  if (rawBody === null) return NextResponse.json({ error: 'Payload too large' }, { status: 413 })

  if (!verifyGatewaySignature(rawBody, request.headers.get('x-wa-gateway-signature'))) {
    console.warn('[wa-web] rejected webhook with invalid signature')
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  let json: unknown
  try {
    json = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }
  const event = parseGatewayEvent(json)
  if (!event) return NextResponse.json({ error: 'Invalid or expired event' }, { status: 400 })

  const db = waWebAdmin()
  const { data: session } = await db
    .from('wa_web_sessions')
    .select('id, account_id, created_by, phone, label, status')
    .eq('id', event.sessionId)
    .maybeSingle()
  if (!session) {
    // Removed in the CRM while the gateway still had it. 200 so it does
    // not retry; the gateway forgets it on its next restart.
    return NextResponse.json({ status: 'unknown session' })
  }

  if (event.type === 'connection') {
    // One phone number belongs to one account: refuse a number that is
    // already linked and live in another account.
    if (event.status === 'connected' && event.phone) {
      const { data: clash } = await db
        .from('wa_web_sessions')
        .select('id')
        .eq('phone', event.phone)
        .neq('account_id', session.account_id)
        .in('status', ['connected', 'qr', 'starting', 'disconnected'])
        .limit(1)
      if (clash && clash.length > 0) {
        await db
          .from('wa_web_sessions')
          .update({ status: 'disconnected', last_error: 'This number is already linked in another account.' })
          .eq('id', session.id)
        return NextResponse.json({ status: 'refused' })
      }
    }
    await db
      .from('wa_web_sessions')
      .update({
        status: event.status,
        last_error: event.error,
        ...(event.phone ? { phone: event.phone } : {}),
        ...(event.name ? { display_name: event.name } : {}),
        ...(event.status === 'connected' ? { connected_at: new Date().toISOString() } : {}),
      })
      .eq('id', session.id)
      .eq('account_id', session.account_id)
    // WhatsApp (or the phone) ended the link. That is also how a
    // restriction shows up, so campaigns stop until an admin has looked.
    if (event.status === 'logged_out' && session.status !== 'logged_out') {
      await pauseCampaigns(db, {
        accountId: session.account_id,
        kind: 'automatic',
        reason: `The number "${session.label}" was logged out. ${event.error ?? ''}`.trim(),
      })
    }
    return NextResponse.json({ status: 'ok' })
  }

  // Message work can run automations and the AI reply; finish it after
  // answering so the gateway is not kept waiting.
  after(async () => {
    try {
      if (event.type === 'message') await handleLinkedMessage(db, session, event)
      else await handleLinkedStatus(db, session, event)
    } catch (err) {
      console.error('[wa-web] event processing failed:', err)
    }
  })
  return NextResponse.json({ status: 'received' })
}
