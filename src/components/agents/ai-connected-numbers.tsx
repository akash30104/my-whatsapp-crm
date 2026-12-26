'use client';

/**
 * AI Agents → Connected numbers: one AI on/off switch per QR-linked
 * number. The account-wide switch in Setup still has to be on.
 */

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { AlertTriangle, Loader2, Smartphone } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { HelpTip } from '@/components/onboarding/help-tip';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';

type NumberRow = {
  id: string;
  label: string;
  phone: string | null;
  status: 'starting' | 'qr' | 'connected' | 'disconnected' | 'logged_out';
  ai_enabled: boolean;
};

export function AiConnectedNumbers({
  canEdit,
  onGoToSetup,
}: {
  canEdit: boolean;
  onGoToSetup: () => void;
}) {
  const t = useTranslations('Agents.numbers');
  const tStatus = useTranslations('Settings.whatsapp.linked.status');
  const [numbers, setNumbers] = useState<NumberRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [masterOn, setMasterOn] = useState(true);
  const [savingId, setSavingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [numbersRes, configRes] = await Promise.all([
        fetch('/api/wa-web/sessions', { cache: 'no-store' }),
        fetch('/api/ai/config', { cache: 'no-store' }),
      ]);
      if (!numbersRes.ok) throw new Error('load failed');
      const data = await numbersRes.json();
      if (configRes.ok) {
        const config = await configRes.json();
        setMasterOn(Boolean(config.configured && config.is_active && config.auto_reply_enabled));
      }
      setNumbers(data.sessions ?? []);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function toggle(number: NumberRow, on: boolean) {
    setSavingId(number.id);
    try {
      const res = await fetch(`/api/wa-web/sessions/${number.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ai_enabled: on }),
      });
      if (!res.ok) throw new Error('save failed');
      setNumbers((rows) => rows?.map((r) => (r.id === number.id ? { ...r, ai_enabled: on } : r)) ?? null);
      toast.success(t(on ? 'turnedOn' : 'turnedOff', { label: number.label }));
    } catch {
      toast.error(t('saveFailed'));
    } finally {
      setSavingId(null);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-1">
          {t('title')}
          <HelpTip id="aiNumbers" />
        </CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {failed ? (
          <p className="text-sm text-destructive">{t('loadFailed')}</p>
        ) : numbers === null ? (
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        ) : numbers.length === 0 ? (
          <div className="space-y-3 text-sm text-muted-foreground">
            <p>{t('empty')}</p>
            <Link href="/settings?tab=whatsapp" className="text-primary hover:underline">
              {t('linkNumber')}
            </Link>
          </div>
        ) : (
          <>
            {!masterOn && (
              <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-foreground">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                <div>
                  <p>{t('masterOff')}</p>
                  <Button variant="link" className="h-auto p-0" onClick={onGoToSetup}>
                    {t('goToSetup')}
                  </Button>
                </div>
              </div>
            )}
            {numbers.map((n) => {
              const connected = n.status === 'connected';
              return (
                <div
                  key={n.id}
                  className="flex items-center justify-between gap-4 rounded-md border border-border p-3"
                >
                  <div className="flex min-w-0 items-start gap-3">
                    <Smartphone className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">{n.label}</p>
                      <p className="text-xs text-muted-foreground">
                        {n.phone && `+${n.phone.replace(/\D/g, '')} · `}
                        <span className={connected ? 'text-emerald-500' : 'text-amber-500'}>
                          {tStatus(n.status)}
                        </span>
                      </p>
                      {n.ai_enabled && !connected && (
                        <p className="text-xs text-muted-foreground">{t('notConnected')}</p>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="text-xs text-muted-foreground">
                      {t(n.ai_enabled ? 'aiOn' : 'aiOff')}
                    </span>
                    <Switch
                      checked={n.ai_enabled}
                      onCheckedChange={(on) => void toggle(n, on)}
                      disabled={!canEdit || savingId === n.id}
                      aria-label={t('toggleLabel', { label: n.label })}
                    />
                  </div>
                </div>
              );
            })}
            {!canEdit && <p className="text-xs text-muted-foreground">{t('adminOnly')}</p>}
          </>
        )}
      </CardContent>
    </Card>
  );
}
