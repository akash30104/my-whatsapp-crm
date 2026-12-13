'use client';

/**
 * "Connect with WhatsApp" — Meta Embedded Signup.
 *
 * Two entry points:
 *   - Connect my WhatsApp Business app number (Coexistence): the number
 *     stays on the phone app; chats, contacts and phone-app replies are
 *     copied into the CRM.
 *   - Connect a new number: a number that is not on any WhatsApp app.
 *
 * Flow: FB.login opens Meta's popup → Meta posts a WA_EMBEDDED_SIGNUP
 * message (waba_id, maybe phone_number_id) and the login callback gives a
 * short-lived `code` → both go to POST /api/whatsapp/embedded-signup,
 * which swaps the code for a token on the server. The token never
 * touches the browser.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, Smartphone, PlusCircle, RefreshCw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Alert, AlertDescription } from '@/components/ui/alert';
import type { WhatsAppConfig as WhatsAppConfigType } from '@/types';
import {
  isFacebookOrigin,
  parseSignupMessage,
  type SignupSession,
} from '@/lib/whatsapp/embedded-signup-message';

interface FbLoginResponse {
  authResponse?: { code?: string } | null;
  status?: string;
}

interface FacebookSdk {
  init(params: { appId: string; autoLogAppEvents: boolean; xfbml: boolean; version: string }): void;
  login(
    callback: (response: FbLoginResponse) => void,
    options: Record<string, unknown>,
  ): void;
}

declare global {
  interface Window {
    FB?: FacebookSdk;
    fbAsyncInit?: () => void;
  }
}

const SDK_SRC = 'https://connect.facebook.net/en_US/sdk.js';

type SignupSettings = {
  enabled: boolean;
  app_id: string | null;
  config_id: string | null;
  graph_version: string;
};

function loadFacebookSdk(settings: SignupSettings): Promise<FacebookSdk> {
  return new Promise((resolve, reject) => {
    if (window.FB) {
      resolve(window.FB);
      return;
    }
    window.fbAsyncInit = () => {
      window.FB?.init({
        appId: settings.app_id ?? '',
        autoLogAppEvents: true,
        xfbml: true,
        version: settings.graph_version,
      });
      if (window.FB) resolve(window.FB);
      else reject(new Error('Facebook SDK failed to start'));
    };
    if (!document.querySelector(`script[src="${SDK_SRC}"]`)) {
      const script = document.createElement('script');
      script.src = SDK_SRC;
      script.async = true;
      script.defer = true;
      script.crossOrigin = 'anonymous';
      script.onerror = () => reject(new Error('Could not load the Facebook SDK'));
      document.body.appendChild(script);
    }
  });
}

interface Props {
  config: WhatsAppConfigType | null;
  canEdit: boolean;
  onConnected: () => void | Promise<void>;
}

export function WhatsAppEmbeddedSignup({ config, canEdit, onConnected }: Props) {
  const t = useTranslations('Settings.whatsapp.embeddedSignup');
  const [settings, setSettings] = useState<SignupSettings | null>(null);
  const [busy, setBusy] = useState<'coexistence' | 'new' | 'finishing' | 'sync' | null>(null);
  const codeRef = useRef<string | null>(null);
  const sessionRef = useRef<SignupSession | null>(null);
  const finishingRef = useRef(false);

  useEffect(() => {
    if (!canEdit) return;
    let cancelled = false;
    fetch('/api/whatsapp/embedded-signup')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: SignupSettings | null) => {
        if (!cancelled && data) setSettings(data);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [canEdit]);

  const finish = useCallback(async () => {
    const code = codeRef.current;
    const session = sessionRef.current;
    if (!code || !session || finishingRef.current) return;
    finishingRef.current = true;
    setBusy('finishing');
    try {
      const res = await fetch('/api/whatsapp/embedded-signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, ...session }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || t('connectFailed'));
        return;
      }
      if (data.registration_error) {
        toast.warning(data.registration_error);
      } else {
        toast.success(session.coexistence ? t('connectedCoexistence') : t('connectedNew'));
      }
      if (data.sync?.errors?.length) {
        toast.warning(t('syncPartial', { reason: data.sync.errors[0] }));
      }
      await onConnected();
    } catch {
      toast.error(t('connectFailed'));
    } finally {
      codeRef.current = null;
      sessionRef.current = null;
      finishingRef.current = false;
      setBusy(null);
    }
  }, [onConnected, t]);

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (!isFacebookOrigin(event.origin)) return;
      const parsed = parseSignupMessage(event.data);
      if (!parsed) return;
      if (parsed.kind === 'finish') {
        sessionRef.current = parsed.session;
        void finish();
      } else if (parsed.kind === 'cancel') {
        setBusy(null);
        toast.info(t('cancelled'));
      } else {
        setBusy(null);
        toast.error(t('metaError', { message: parsed.message }));
      }
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [finish, t]);

  async function start(coexistence: boolean) {
    if (!settings?.enabled || !settings.config_id) return;
    setBusy(coexistence ? 'coexistence' : 'new');
    codeRef.current = null;
    sessionRef.current = null;
    try {
      const FB = await loadFacebookSdk(settings);
      FB.login(
        (response) => {
          const code = response.authResponse?.code;
          if (!code) {
            setBusy(null);
            return;
          }
          codeRef.current = code;
          void finish();
        },
        {
          config_id: settings.config_id,
          response_type: 'code',
          override_default_response_type: true,
          extras: {
            setup: {},
            sessionInfoVersion: '3',
            // Lets a number that is already on the WhatsApp Business app
            // through (Coexistence). Without it Meta asks for a new number.
            ...(coexistence ? { featureType: 'whatsapp_business_app_onboarding' } : {}),
          },
        },
      );
    } catch {
      setBusy(null);
      toast.error(t('sdkFailed'));
    }
  }

  async function retrySync() {
    setBusy('sync');
    try {
      const res = await fetch('/api/whatsapp/coexistence/sync', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) toast.error(data.error || t('syncFailed'));
      else if (data.sync?.errors?.length) toast.warning(data.sync.errors[0]);
      else toast.success(t('syncStarted'));
      await onConnected();
    } finally {
      setBusy(null);
    }
  }

  if (!canEdit) return null;

  const isCoex = config?.onboarding_method === 'coexistence';
  const onboardedAt = config?.coexistence_onboarded_at
    ? Date.parse(config.coexistence_onboarded_at)
    : null;
  const windowOpen = onboardedAt != null && Date.now() - onboardedAt < 24 * 60 * 60 * 1000;
  const syncMissing = isCoex && (!config?.contacts_sync_requested_at || !config?.history_sync_requested_at);
  const progress = config?.history_sync_progress ?? null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-foreground">{t('title')}</CardTitle>
        <CardDescription className="text-muted-foreground">{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {settings && !settings.enabled && (
          <Alert>
            <AlertDescription className="text-muted-foreground">{t('notConfigured')}</AlertDescription>
          </Alert>
        )}

        <div className="flex flex-col gap-2 sm:flex-row">
          <Button
            onClick={() => start(true)}
            disabled={!settings?.enabled || busy !== null}
            className="sm:flex-1"
          >
            {busy === 'coexistence' || busy === 'finishing' ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <Smartphone className="mr-2 h-4 w-4" />
            )}
            {t('connectApp')}
          </Button>
          <Button
            variant="outline"
            onClick={() => start(false)}
            disabled={!settings?.enabled || busy !== null}
            className="sm:flex-1"
          >
            {busy === 'new' ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <PlusCircle className="mr-2 h-4 w-4" />
            )}
            {t('connectNew')}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">{t('appHint')}</p>

        {isCoex && (
          <div className="rounded-md border border-border p-3 text-sm space-y-1">
            <p className="font-medium text-foreground">{t('statusTitle')}</p>
            <p className="text-muted-foreground">
              {t('contactsStatus', {
                state: config?.contacts_sync_requested_at ? 'requested' : 'pending',
              })}
            </p>
            <p className="text-muted-foreground">
              {config?.history_sync_error
                ? t('historyError', { reason: config.history_sync_error })
                : t('historyStatus', {
                    state: !config?.history_sync_requested_at
                      ? 'pending'
                      : progress != null && progress >= 100
                        ? 'done'
                        : 'running',
                    progress: progress ?? 0,
                  })}
            </p>
            <p className="text-xs text-muted-foreground">{t('groupsNote')}</p>
            {syncMissing && windowOpen && (
              <Button size="sm" variant="outline" onClick={retrySync} disabled={busy !== null}>
                {busy === 'sync' ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <RefreshCw className="mr-2 h-4 w-4" />
                )}
                {t('retrySync')}
              </Button>
            )}
            {syncMissing && !windowOpen && (
              <p className="text-xs text-amber-500">{t('windowClosed')}</p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
