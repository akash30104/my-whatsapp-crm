'use client';

/**
 * Settings → WhatsApp → Linked numbers.
 *
 * Link WhatsApp / WhatsApp Business app numbers by scanning a QR code
 * (WhatsApp → Settings → Linked devices → Link a device). Each number's
 * chats appear in the shared inbox; replies go out from the same number.
 * Talks to /api/wa-web/*, which talks to the wa-gateway.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, QrCode, Trash2, RefreshCw, Smartphone, AlertTriangle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { linkedSummary, type LinkedSummary } from '@/lib/wa-web/linked-summary';
import { HelpTip } from '@/components/onboarding/help-tip';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Alert, AlertDescription } from '@/components/ui/alert';

type SessionRow = {
  id: string;
  label: string;
  phone: string | null;
  display_name: string | null;
  status: 'starting' | 'qr' | 'connected' | 'disconnected' | 'logged_out';
  last_error: string | null;
  connected_at: string | null;
  owner_name: string | null;
  can_manage: boolean;
};

type Live = { status: SessionRow['status']; qr: string | null; error?: string | null };

const STATUS_CLASS: Record<SessionRow['status'], string> = {
  connected: 'bg-emerald-500/15 text-emerald-500',
  qr: 'bg-amber-500/15 text-amber-500',
  starting: 'bg-amber-500/15 text-amber-500',
  disconnected: 'bg-red-500/15 text-red-500',
  logged_out: 'bg-muted text-muted-foreground',
};

export function WhatsAppLinkedNumbers({
  canAdd,
  onLoaded,
}: {
  canAdd: boolean;
  /** Keep it stable: a new function loads the list again. */
  onLoaded?: (summary: LinkedSummary) => void;
}) {
  const t = useTranslations('Settings.whatsapp.linked');
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [configured, setConfigured] = useState(true);
  const [loading, setLoading] = useState(true);
  const [label, setLabel] = useState('');
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pairing, setPairing] = useState<{ id: string; live: Live } | null>(null);
  const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/wa-web/sessions', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      setSessions(data.sessions ?? []);
      onLoaded?.(linkedSummary(data.sessions ?? []));
      setConfigured(data.gateway_configured !== false);
    } finally {
      setLoading(false);
    }
  }, [onLoaded]);

  useEffect(() => {
    void load();
  }, [load]);

  const stopPolling = useCallback(() => {
    if (pollRef.current) clearTimeout(pollRef.current);
    pollRef.current = null;
  }, []);

  useEffect(() => stopPolling, [stopPolling]);

  const poll = useCallback(
    (id: string, startedAt: number) => {
      stopPolling();
      pollRef.current = setTimeout(async () => {
        try {
          const res = await fetch(`/api/wa-web/sessions/${id}`, { cache: 'no-store' });
          const data = await res.json().catch(() => ({}));
          const live: Live | null = data.live ?? null;
          if (live?.status === 'connected') {
            setPairing(null);
            toast.success(t('linkedToast'));
            await load();
            return;
          }
          if (live) setPairing({ id, live });
          // QR codes rotate every ~20 s; give up after 3 minutes.
          if (Date.now() - startedAt < 180_000) poll(id, startedAt);
          else {
            setPairing(null);
            toast.info(t('qrExpired'));
            await load();
          }
        } catch {
          poll(id, startedAt);
        }
      }, 2000);
    },
    [load, stopPolling, t],
  );

  async function addNumber() {
    setAdding(true);
    try {
      const res = await fetch('/api/wa-web/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: label.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok && !data.session) {
        toast.error(data.error || t('addFailed'));
        return;
      }
      if (data.error) toast.error(data.error);
      setLabel('');
      await load();
      if (data.session && !data.error) {
        setPairing({ id: data.session.id, live: { status: 'starting', qr: null } });
        poll(data.session.id, Date.now());
      }
    } finally {
      setAdding(false);
    }
  }

  async function reconnect(id: string) {
    setBusyId(id);
    try {
      const res = await fetch(`/api/wa-web/sessions/${id}/start`, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || t('reconnectFailed'));
        return;
      }
      if (data.live?.status === 'connected') {
        toast.success(t('linkedToast'));
        await load();
      } else {
        setPairing({ id, live: data.live ?? { status: 'starting', qr: null } });
        poll(id, Date.now());
      }
    } finally {
      setBusyId(null);
    }
  }

  async function remove(row: SessionRow) {
    if (!window.confirm(t('removeConfirm', { label: row.label }))) return;
    setBusyId(row.id);
    try {
      const res = await fetch(`/api/wa-web/sessions/${row.id}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) toast.error(data.error || t('removeFailed'));
      else toast.success(t('removed'));
      if (pairing?.id === row.id) {
        stopPolling();
        setPairing(null);
      }
      await load();
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-foreground flex items-center gap-2">
          <Smartphone className="h-5 w-5" />
          {t('title')}
          <HelpTip id="linkNumbers" />
        </CardTitle>
        <CardDescription className="text-muted-foreground">{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Alert className="border-amber-600/40">
          <AlertTriangle className="h-4 w-4 text-amber-500" />
          <AlertDescription className="text-muted-foreground text-xs">{t('riskNote')}</AlertDescription>
        </Alert>

        {!configured && (
          <Alert>
            <AlertDescription className="text-muted-foreground">{t('notConfigured')}</AlertDescription>
          </Alert>
        )}

        {loading ? (
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
        ) : sessions.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('empty')}</p>
        ) : (
          <ul className="divide-y divide-border rounded-md border border-border">
            {sessions.map((row) => (
              <li key={row.id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium text-foreground">{row.label}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {row.phone ? `+${row.phone}` : t('notLinkedYet')}
                    {row.display_name ? ` · ${row.display_name}` : ''}
                    {row.owner_name ? ` · ${t('linkedBy', { name: row.owner_name })}` : ''}
                  </p>
                  {row.last_error && row.status !== 'connected' && (
                    <p className="text-xs text-red-500">{row.last_error}</p>
                  )}
                </div>
                <span className={`w-fit rounded-full px-2 py-0.5 text-xs ${STATUS_CLASS[row.status]}`}>
                  {t(`status.${row.status}`)}
                </span>
                {row.can_manage && (
                  <div className="flex gap-2">
                    {row.status !== 'connected' && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => reconnect(row.id)}
                        disabled={busyId === row.id}
                      >
                        {busyId === row.id ? (
                          <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                        ) : row.status === 'logged_out' ? (
                          <QrCode className="mr-1 h-4 w-4" />
                        ) : (
                          <RefreshCw className="mr-1 h-4 w-4" />
                        )}
                        {row.status === 'logged_out' ? t('showQr') : t('reconnect')}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => remove(row)}
                      disabled={busyId === row.id}
                      aria-label={t('remove')}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}

        {pairing && (
          <div className="flex flex-col items-center gap-3 rounded-md border border-border p-4 text-center">
            {pairing.live.qr ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={pairing.live.qr}
                alt={t('qrAlt')}
                width={260}
                height={260}
                className="rounded bg-white p-2"
              />
            ) : (
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
            )}
            <ol className="text-left text-sm text-muted-foreground list-decimal pl-5 space-y-0.5">
              <li>{t('step1')}</li>
              <li>{t('step2')}</li>
              <li>{t('step3')}</li>
            </ol>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                stopPolling();
                setPairing(null);
              }}
            >
              {t('cancel')}
            </Button>
          </div>
        )}

        {canAdd && (
          <div data-tour="link-number" className="flex flex-col gap-2 sm:flex-row">
            <Input
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={t('labelPlaceholder')}
              maxLength={60}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void addNumber();
              }}
            />
            <Button onClick={addNumber} disabled={adding || !configured}>
              {adding ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <QrCode className="mr-2 h-4 w-4" />}
              {t('add')}
            </Button>
          </div>
        )}
        <p className="text-xs text-muted-foreground">{t('poweredBy')}</p>
      </CardContent>
    </Card>
  );
}
