import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchAllInChunks } from '@/lib/supabase/paged-query'
import { subscriptionIntent } from './opt-out'

/**
 * Account protection: the one gate every campaign path goes through
 * (linked-number bulk, reminders, Meta broadcasts, public API).
 *
 * All functions take a service-role client: the tables are read-only for
 * signed-in users. Checks made before sending THROW when the database
 * cannot answer, so a failure means "do not send", never "send anyway".
 */

export type ConsentSource =
  | 'whatsapp_message' | 'website_form' | 'paper_form' | 'in_person' | 'phone_call' | 'other'
/** Sources a team member can pick; 'whatsapp_message' is only written by the app itself. */
export const MANUAL_CONSENT_SOURCES = ['website_form', 'paper_form', 'in_person', 'phone_call', 'other'] as const

export type ScreenResult = 'suppressed' | 'no_consent'
export const UNSUBSCRIBED_MESSAGE = 'Not sent: this person unsubscribed.'
export const PAUSED_MESSAGE =
  'Campaigns are paused for account protection. An admin must review and resume them on the Account protection page.'

export const phoneKey = (phone: string | null | undefined): string => (phone ?? '').replace(/\D/g, '')

export async function campaignsPaused(db: SupabaseClient, accountId: string): Promise<boolean> {
  const { data, error } = await db
    .from('messaging_protection')
    .select('paused')
    .eq('account_id', accountId)
    .maybeSingle()
  if (error) throw new Error(`Protection check failed: ${error.message}`)
  return data?.paused === true
}

/**
 * Phones that need attention before a campaign message. 'suppressed' is
 * never messaged. 'no_consent' is a warning only: the owner chose to see
 * it before sending rather than have the app block the send.
 */
export async function screenPhones(
  db: SupabaseClient,
  accountId: string,
  phones: readonly (string | null | undefined)[],
): Promise<Map<string, ScreenResult>> {
  const keys = [...new Set(phones.map(phoneKey).filter(Boolean))]
  const suppressed = await fetchAllInChunks<{ phone: string }, string>(keys, (slice, from, to) =>
    db.from('suppression_list').select('phone').eq('account_id', accountId).in('phone', slice).order('phone').range(from, to),
  )
  const consents = await fetchAllInChunks<{ phone: string; status: string }, string>(keys, (slice, from, to) =>
    db
      .from('contact_consents')
      .select('phone, status')
      .eq('account_id', accountId)
      .in('phone', slice)
      .order('id', { ascending: true })
      .range(from, to),
  )
  const latest = new Map(consents.map((c) => [c.phone, c.status])) // oldest first, so the newest wins
  const blocked = new Map<string, ScreenResult>()
  for (const key of keys) if (latest.get(key) !== 'granted') blocked.set(key, 'no_consent')
  for (const row of suppressed) blocked.set(row.phone, 'suppressed')
  return blocked
}

/** Has this person unsubscribed? Checked right before each send. */
export async function isUnsubscribed(db: SupabaseClient, accountId: string, phone: string | null | undefined): Promise<boolean> {
  const { data, error } = await db
    .from('suppression_list')
    .select('phone')
    .eq('account_id', accountId)
    .eq('phone', phoneKey(phone))
    .maybeSingle()
  if (error) throw new Error(`Protection check failed: ${error.message}`)
  return !!data
}

export async function logComplianceEvent(
  db: SupabaseClient,
  accountId: string,
  event: { kind: string; severity: 'info' | 'warning' | 'critical'; summary: string; details?: Record<string, unknown> },
): Promise<void> {
  const { error } = await db.from('compliance_events').insert({ account_id: accountId, ...event, details: event.details ?? {} })
  if (error) console.error('[protection] event log failed:', error.message)
}

export async function logAudit(
  db: SupabaseClient,
  accountId: string,
  userId: string | null,
  action: string,
  details: Record<string, unknown> = {},
): Promise<void> {
  const { error } = await db.from('admin_audit_logs').insert({ account_id: accountId, user_id: userId, action, details })
  if (error) console.error('[protection] audit log failed:', error.message)
}

/** What was going on when the pause happened. Counts only, no customer data. */
async function diagnostics(db: SupabaseClient, accountId: string) {
  const [numbers, bulk, broadcasts] = await Promise.all([
    db.from('wa_web_sessions').select('label, status, last_error').eq('account_id', accountId),
    db
      .from('wa_web_bulk_sends')
      .select('name, status, total_recipients, sent_count, failed_count')
      .eq('account_id', accountId)
      .eq('status', 'sending'),
    db
      .from('broadcasts')
      .select('name, status, total_recipients, sent_count, failed_count')
      .eq('account_id', accountId)
      .in('status', ['sending', 'scheduled']),
  ])
  return { numbers: numbers.data ?? [], bulk_messages: bulk.data ?? [], broadcasts: broadcasts.data ?? [] }
}

/**
 * Emergency stop. Unsent recipients stay pending; nothing is retried
 * until an admin resumes. Chat replies to customers keep working.
 */
export async function pauseCampaigns(
  db: SupabaseClient,
  args: { accountId: string; kind: 'manual' | 'automatic'; reason: string; userId?: string | null },
): Promise<void> {
  const { accountId, kind, reason } = args
  const report = await diagnostics(db, accountId)
  const now = new Date().toISOString()
  const { error } = await db.from('messaging_protection').upsert({
    account_id: accountId,
    paused: true,
    pause_kind: kind,
    pause_reason: reason,
    paused_at: now,
    paused_by: args.userId ?? null,
    updated_at: now,
  })
  if (error) throw new Error(`Could not pause campaigns: ${error.message}`)

  await db
    .from('wa_web_bulk_sends')
    .update({ status: 'paused', last_error: `Paused for account protection: ${reason}` })
    .eq('account_id', accountId)
    .eq('status', 'sending')
  // Taking the lease away stops a send loop running in a browser tab;
  // the server loop checks the pause flag itself.
  await db
    .from('broadcasts')
    .update({ delivery_lease_until: null })
    .eq('account_id', accountId)
    .eq('status', 'sending')

  await logComplianceEvent(db, accountId, {
    kind: 'campaigns_paused',
    severity: 'critical',
    summary: reason,
    details: { trigger: kind, ...report },
  })
  await logAudit(db, accountId, args.userId ?? null, 'campaigns.pause', { kind, reason })
}

/** Lift the pause. Campaigns stay paused until someone resumes each one. */
export async function resumeCampaigns(
  db: SupabaseClient,
  args: { accountId: string; userId: string; note: string },
): Promise<void> {
  const now = new Date().toISOString()
  const { error } = await db
    .from('messaging_protection')
    .update({ paused: false, resumed_at: now, resumed_by: args.userId, updated_at: now })
    .eq('account_id', args.accountId)
  if (error) throw new Error(`Could not resume campaigns: ${error.message}`)
  await logComplianceEvent(db, args.accountId, {
    kind: 'campaigns_resumed',
    severity: 'info',
    summary: `Resumed after review: ${args.note}`,
  })
  await logAudit(db, args.accountId, args.userId, 'campaigns.resume', { note: args.note })
}

export async function recordConsents(
  db: SupabaseClient,
  args: { accountId: string; phones: string[]; source: ConsentSource; note: string | null; userId: string | null },
): Promise<number> {
  const phones = [...new Set(args.phones.map(phoneKey).filter((p) => /^\d{7,15}$/.test(p)))]
  for (let i = 0; i < phones.length; i += 500) {
    const { error } = await db.from('contact_consents').insert(
      phones.slice(i, i + 500).map((phone) => ({
        account_id: args.accountId,
        phone,
        status: 'granted',
        source: args.source,
        note: args.note,
        recorded_by: args.userId,
      })),
    )
    if (error) throw new Error(`Could not save opt-ins: ${error.message}`)
  }
  return phones.length
}

export async function suppressPhone(
  db: SupabaseClient,
  args: {
    accountId: string
    phone: string
    reason: 'customer_request' | 'manual' | 'meta_opt_out'
    detail?: string | null
    userId?: string | null
  },
): Promise<void> {
  const phone = phoneKey(args.phone)
  if (!/^\d{7,15}$/.test(phone)) return
  const { error } = await db.from('suppression_list').upsert(
    {
      account_id: args.accountId,
      phone,
      reason: args.reason,
      detail: args.detail?.slice(0, 500) ?? null,
      created_by: args.userId ?? null,
    },
    { onConflict: 'account_id,phone', ignoreDuplicates: true },
  )
  if (error) throw new Error(`Could not unsubscribe: ${error.message}`)
  const { error: consentError } = await db.from('contact_consents').insert({
    account_id: args.accountId,
    phone,
    status: 'revoked',
    source: args.reason === 'manual' ? 'other' : 'whatsapp_message',
    note: args.detail?.slice(0, 500) ?? null,
    recorded_by: args.userId ?? null,
  })
  if (consentError) console.error('[protection] consent history failed:', consentError.message)
}

/**
 * Run on every inbound customer message. Returns true when it was an
 * unsubscribe request, so the caller skips bots and automations.
 * Only the customer's own START/SUBSCRIBE takes them off the list.
 */
export async function handleSubscriptionMessage(
  db: SupabaseClient,
  accountId: string,
  phone: string | null | undefined,
  text: string | null | undefined,
): Promise<boolean> {
  const intent = subscriptionIntent(text)
  if (!intent || !phoneKey(phone)) return false
  try {
    if (intent === 'opt_out') {
      await suppressPhone(db, { accountId, phone: phone!, reason: 'customer_request', detail: text })
      await logComplianceEvent(db, accountId, {
        kind: 'customer_unsubscribed',
        severity: 'info',
        summary: 'A customer asked to stop promotional messages.',
      })
      return true
    }
    await recordConsents(db, { accountId, phones: [phone!], source: 'whatsapp_message', note: text ?? null, userId: null })
    const { error } = await db.from('suppression_list').delete().eq('account_id', accountId).eq('phone', phoneKey(phone))
    if (error) throw new Error(error.message)
  } catch (err) {
    console.error('[protection] subscription message failed:', err)
  }
  return intent === 'opt_out'
}

/**
 * Meta error codes that mean the ACCOUNT is in trouble, not one message:
 * 368 / 131031 restricted or locked, 130497 country restriction,
 * 131048 too many blocks/spam reports. Never retried; campaigns pause.
 * developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes
 */
const ACCOUNT_ERROR_CODES = new Set([368, 131031, 130497, 131048])
export function isAccountRestrictionCode(code: unknown): boolean {
  return typeof code === 'number' && ACCOUNT_ERROR_CODES.has(code)
}
/** 131050: the customer switched off marketing messages in WhatsApp. */
export const META_USER_OPTED_OUT = 131050
