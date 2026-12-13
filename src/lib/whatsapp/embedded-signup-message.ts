/**
 * Reading Meta Embedded Signup's window messages. Kept free of React so
 * it can be unit-tested; the "Connect with WhatsApp" card uses it.
 */

export type SignupSession = {
  waba_id: string;
  phone_number_id: string | null;
  coexistence: boolean;
};

/** Only Meta's own pages may post signup results to us. */
export function isFacebookOrigin(origin: string): boolean {
  try {
    const { protocol, hostname } = new URL(origin);
    return (
      protocol === 'https:' && (hostname === 'facebook.com' || hostname.endsWith('.facebook.com'))
    );
  } catch {
    return false;
  }
}

/**
 * Read a WA_EMBEDDED_SIGNUP message. Returns null for anything else,
 * `{ kind: 'finish' }` with the ids, or a cancel / error.
 */
export function parseSignupMessage(
  raw: unknown,
):
  | { kind: 'finish'; session: SignupSession }
  | { kind: 'cancel'; step: string | null }
  | { kind: 'error'; message: string }
  | null {
  let data: unknown = raw;
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!data || typeof data !== 'object') return null;
  const msg = data as { type?: unknown; event?: unknown; data?: Record<string, unknown> };
  if (msg.type !== 'WA_EMBEDDED_SIGNUP') return null;
  const payload = msg.data ?? {};
  const asId = (v: unknown) => (typeof v === 'string' && /^\d+$/.test(v) ? v : null);

  if (msg.event === 'FINISH' || msg.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING') {
    const wabaId = asId(payload.waba_id);
    if (!wabaId) return { kind: 'error', message: 'Meta did not return a WhatsApp Business Account ID.' };
    return {
      kind: 'finish',
      session: {
        waba_id: wabaId,
        phone_number_id: asId(payload.phone_number_id),
        coexistence: msg.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING',
      },
    };
  }
  if (msg.event === 'CANCEL') {
    return {
      kind: 'cancel',
      step: typeof payload.current_step === 'string' ? payload.current_step : null,
    };
  }
  if (msg.event === 'ERROR') {
    return {
      kind: 'error',
      message: typeof payload.error_message === 'string' ? payload.error_message : 'Unknown error',
    };
  }
  return null;
}

