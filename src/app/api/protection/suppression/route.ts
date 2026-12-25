import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { waWebAdmin } from '@/lib/wa-web/admin'
import { logAudit, phoneKey, suppressPhone } from '@/lib/protection/protection'

/** POST /api/protection/suppression { phone } — unsubscribe someone who asked in person or by call (agents+). */
export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('agent')
    const limit = checkRateLimit(`protection:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)
    const { phone } = (await request.json().catch(() => ({}))) as { phone?: unknown }
    const key = typeof phone === 'string' ? phoneKey(phone) : ''
    if (!/^\d{7,15}$/.test(key)) return NextResponse.json({ error: 'Enter a valid phone number.' }, { status: 400 })
    const db = waWebAdmin()
    await suppressPhone(db, { accountId, phone: key, reason: 'manual', userId })
    await logAudit(db, accountId, userId, 'suppression.add')
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
