import { timingSafeEqual } from 'node:crypto'
import { NextResponse, after } from 'next/server'
import { waWebAdmin } from '@/lib/wa-web/admin'
import { sendDueReminders } from '@/lib/wa-web/reminders'

export const maxDuration = 300

/**
 * GET /api/wa-web/reminders/cron — sends reminders that are due. Called
 * every minute with the same `x-cron-secret` as the automations cron.
 * Answers at once; the sending carries on after the response.
 */
export async function GET(request: Request) {
  const expected = process.env.AUTOMATION_CRON_SECRET
  if (!expected) return NextResponse.json({ error: 'cron not configured' }, { status: 503 })
  const supplied = Buffer.from(request.headers.get('x-cron-secret') ?? '')
  const want = Buffer.from(expected)
  if (supplied.length !== want.length || !timingSafeEqual(supplied, want)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  after(() => sendDueReminders(waWebAdmin()).catch((err) => console.error('[wa-web] reminders failed:', err)))
  return NextResponse.json({ ok: true })
}
