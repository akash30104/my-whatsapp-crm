export interface LinkedSummary {
  connected: number
  total: number
}

/**
 * How many QR-linked phones are online. Counts phones, not rows: a
 * phone linked again leaves its old row behind, and a row without a
 * phone number was never scanned.
 */
export function linkedSummary(sessions: { phone: string | null; status: string }[]): LinkedSummary {
  const online = new Map<string, boolean>()
  for (const { phone, status } of sessions) {
    if (phone) online.set(phone, online.get(phone) || status === 'connected')
  }
  return { connected: [...online.values()].filter(Boolean).length, total: online.size }
}
