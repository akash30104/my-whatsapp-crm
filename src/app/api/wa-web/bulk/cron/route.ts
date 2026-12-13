import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { waWebAdmin } from '@/lib/wa-web/admin'
import { resumeStalledBulkSends } from '@/lib/wa-web/bulk'

/**
 * GET /api/wa-web/bulk/cron — picks up bulk sends whose runner stopped
 * (server restart). Same `x-cron-secret` as the automations cron.
 */
export async function GET(request: Request) {
  const expected = process.env.AUTOMATION_CRON_SECRET
  if (!expected) return NextResponse.json({ error: 'cron not configured' }, { status: 503 })
  const supplied = Buffer.from(request.headers.get('x-cron-secret') ?? '')
  const want = Buffer.from(expected)
  if (supplied.length !== want.length || !timingSafeEqual(supplied, want)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const resumed = await resumeStalledBulkSends(waWebAdmin())
  return NextResponse.json({ resumed })
}
