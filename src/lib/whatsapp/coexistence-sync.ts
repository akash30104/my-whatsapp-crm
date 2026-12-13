/**
 * Ask Meta to copy a coexistence number's contacts and chat history
 * from the WhatsApp Business app into the CRM.
 *
 * Meta rules (onboarding-business-app-users):
 *   - contacts (sync_type smb_app_state_sync) first, then history
 *   - each can be requested ONCE
 *   - only within 24 hours of onboarding; after that the business has to
 *     offboard in the app and connect again
 *
 * The data itself arrives later on the `smb_app_state_sync` and
 * `history` webhooks (see coexistence.ts and the webhook route).
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { requestSmbAppSync, type SmbAppSyncType } from './meta-api'
import { explainMetaError } from './meta-error-explain'
import { isWithinSyncWindow } from './coexistence'

export interface CoexistenceSyncConfig {
  id: string
  account_id: string
  phone_number_id: string
  coexistence_onboarded_at: string | null
  contacts_sync_requested_at: string | null
  history_sync_requested_at: string | null
}

export type SyncStepOutcome = 'requested' | 'already_requested' | 'failed' | 'window_closed'

export interface CoexistenceSyncResult {
  contacts: SyncStepOutcome
  history: SyncStepOutcome
  /** Plain-language reasons for any `failed` step. */
  errors: string[]
}

const STEPS: Array<{
  syncType: SmbAppSyncType
  key: 'contacts' | 'history'
  column: 'contacts_sync_requested_at' | 'history_sync_requested_at'
}> = [
  { syncType: 'smb_app_state_sync', key: 'contacts', column: 'contacts_sync_requested_at' },
  { syncType: 'history', key: 'history', column: 'history_sync_requested_at' },
]

export async function startCoexistenceSync(
  db: SupabaseClient,
  config: CoexistenceSyncConfig,
  accessToken: string,
  now: number = Date.now(),
): Promise<CoexistenceSyncResult> {
  const result: CoexistenceSyncResult = {
    contacts: 'already_requested',
    history: 'already_requested',
    errors: [],
  }
  const open = isWithinSyncWindow(config.coexistence_onboarded_at, now)

  for (const step of STEPS) {
    if (config[step.column]) continue
    if (!open) {
      result[step.key] = 'window_closed'
      continue
    }
    try {
      const requestId = await requestSmbAppSync({
        phoneNumberId: config.phone_number_id,
        accessToken,
        syncType: step.syncType,
      })
      const requestedAt = new Date(now).toISOString()
      const patch: Record<string, string | null> = { [step.column]: requestedAt }
      if (step.key === 'history') patch.history_sync_error = null
      const { error } = await db
        .from('whatsapp_config')
        .update(patch)
        .eq('id', config.id)
        .eq('account_id', config.account_id)
      if (error) {
        // Meta accepted it; only our bookkeeping failed. Still a success
        // for the user — the data will arrive on the webhook.
        console.error('[coexistence] could not record sync request:', error.message)
      }
      console.info(`[coexistence] ${step.syncType} sync requested`, { requestId })
      result[step.key] = 'requested'
    } catch (err) {
      const explained = explainMetaError(err, 'smb_app_sync', {
        phoneNumberId: config.phone_number_id,
      })
      console.error(`[coexistence] ${step.syncType} sync failed:`, explained.metaMessage)
      result[step.key] = 'failed'
      result.errors.push(explained.summary)
    }
  }
  return result
}
