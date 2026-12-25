import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { waWebAdmin } from '@/lib/wa-web/admin'
import { logAudit, MANUAL_CONSENT_SOURCES, phoneKey, recordConsents, screenPhones } from '@/lib/protection/protection'

const MAX_PHONES = 1000

/**
 * POST /api/protection/consent { phones[], source, note, confirmed: true }
 * Records people who agreed to get messages (agents+). Someone who
 * unsubscribed is skipped: only their own START brings them back.
 */
export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('agent')
    const limit = checkRateLimit(`protection:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
    const source = MANUAL_CONSENT_SOURCES.find((s) => s === body.source)
    const note = typeof body.note === 'string' ? body.note.trim() : ''
    const phones = Array.isArray(body.phones)
      ? [...new Set(body.phones.filter((p): p is string => typeof p === 'string').map(phoneKey))].filter((p) =>
          /^\d{7,15}$/.test(p),
        )
      : []
    if (!source) return NextResponse.json({ error: 'Choose how these people agreed.' }, { status: 400 })
    if (note.length < 5 || note.length > 500) {
      return NextResponse.json({ error: 'Write when and where they agreed (5 to 500 characters).' }, { status: 400 })
    }
    if (body.confirmed !== true) return NextResponse.json({ error: 'Confirm that each person agreed.' }, { status: 400 })
    if (phones.length === 0) return NextResponse.json({ error: 'No valid phone numbers.' }, { status: 400 })
    if (phones.length > MAX_PHONES) {
      return NextResponse.json({ error: `Up to ${MAX_PHONES} numbers at a time.` }, { status: 400 })
    }

    const db = waWebAdmin()
    const blocked = await screenPhones(db, accountId, phones)
    const allowed = phones.filter((p) => blocked.get(p) !== 'suppressed')
    const recorded = await recordConsents(db, { accountId, phones: allowed, source, note, userId })
    await logAudit(db, accountId, userId, 'consent.record', { count: recorded, source, note })
    return NextResponse.json({ recorded, skipped_unsubscribed: phones.length - allowed.length })
  } catch (err) {
    return toErrorResponse(err)
  }
}
