'use client';

/**
 * Account protection: emergency stop, admin review, opt-in records and
 * the unsubscribe list. Counts here are the app's own, not Meta's.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Loader2, OctagonX, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/use-auth';
import { canEditSettings, canSendMessages } from '@/lib/auth/roles';
import { parsePastedNumbers } from '@/lib/contacts/parse-pasted-numbers';

type NumberStatus = 'starting' | 'qr' | 'connected' | 'disconnected' | 'logged_out';
type State = {
  paused: boolean;
  pause_kind: 'manual' | 'automatic' | null;
  pause_reason: string | null;
  paused_at: string | null;
  numbers: { id: string; label: string; status: NumberStatus; last_error: string | null }[];
  events: { id: number; severity: 'info' | 'warning' | 'critical'; summary: string; created_at: string }[];
  meta_connected: boolean;
  unsubscribed: number;
  last24h: { sent: number; delivered: number; read: number; failed: number };
  open_bulk: number;
};

const SOURCES = ['website_form', 'paper_form', 'in_person', 'phone_call', 'other'] as const;
const CARD = 'space-y-3 rounded-xl border border-border bg-card p-4 sm:p-6';
const DOT = { info: 'bg-muted-foreground', warning: 'bg-amber-500', critical: 'bg-red-500' };

export default function ProtectionPage() {
  const t = useTranslations('Protection');
  const { accountRole } = useAuth();
  const canSend = !!accountRole && canSendMessages(accountRole);
  const isAdmin = !!accountRole && canEditSettings(accountRole);

  const [state, setState] = useState<State | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const [resumeNote, setResumeNote] = useState('');
  const [phones, setPhones] = useState('');
  const [source, setSource] = useState<(typeof SOURCES)[number]>('website_form');
  const [note, setNote] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [unsubPhone, setUnsubPhone] = useState('');
  const parsed = useMemo(() => parsePastedNumbers(phones), [phones]);

  const load = useCallback(async () => {
    const res = await fetch('/api/protection', { cache: 'no-store' }).catch(() => null);
    if (res?.ok) setState(await res.json());
    setLoadFailed(!res?.ok);
  }, []);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const timer = setInterval(() => void load(), 15000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [load]);

  async function post(path: string, body: unknown): Promise<Record<string, number> | null> {
    setBusy(true);
    try {
      const res = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || t('failedAction'));
        return null;
      }
      await load();
      return data;
    } catch {
      toast.error(t('failedAction'));
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function stop() {
    if (await post('/api/protection', { action: 'stop' })) toast.success(t('stopped'));
    setConfirmStop(false);
    window.dispatchEvent(new Event('protection-changed'));
  }
  async function resume() {
    if (await post('/api/protection', { action: 'resume', note: resumeNote })) {
      toast.success(t('resumed'));
      setResumeNote('');
      window.dispatchEvent(new Event('protection-changed'));
    }
  }
  async function saveConsent() {
    const data = await post('/api/protection/consent', {
      phones: parsed.contacts.map((c) => c.phone),
      source,
      note,
      confirmed,
    });
    if (!data) return;
    toast.success(t('saved', { count: data.recorded, skipped: data.skipped_unsubscribed }));
    setPhones('');
    setNote('');
    setConfirmed(false);
  }
  async function unsubscribe() {
    const phone = parsePastedNumbers(unsubPhone).contacts[0]?.phone ?? unsubPhone;
    if (!(await post('/api/protection/suppression', { phone }))) return;
    toast.success(t('unsubDone'));
    setUnsubPhone('');
  }

  if (!state) {
    return (
      <div className="flex justify-center p-10 text-sm text-muted-foreground">
        {loadFailed ? t('failedAction') : <Loader2 className="h-6 w-6 animate-spin" />}
      </div>
    );
  }

  const connected = state.numbers.filter((n) => n.status === 'connected').length;
  const down = connected === 0 && !state.meta_connected;
  const review = connected < state.numbers.length;
  // Red: nothing connected. Orange: paused. Yellow: check a number. Green: fine.
  const level = down
    ? { text: t('stateDown'), box: 'border-red-500/50 bg-red-500/5', dot: 'bg-red-500' }
    : state.paused
      ? { text: t('statePaused'), box: 'border-orange-500/50 bg-orange-500/5', dot: 'bg-orange-500' }
      : review
        ? { text: t('stateReview'), box: 'border-yellow-500/50 bg-yellow-500/5', dot: 'bg-yellow-500' }
        : { text: t('stateOk'), box: 'border-emerald-500/50 bg-emerald-500/5', dot: 'bg-emerald-500' };
  const counts = [
    [t('sent'), state.last24h.sent],
    [t('delivered'), state.last24h.delivered],
    [t('read'), state.last24h.read],
    [t('failed'), state.last24h.failed],
  ] as const;

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-4 sm:p-6">
      <p className="text-sm text-muted-foreground">{t('subtitle')}</p>

      <div className={`space-y-3 rounded-xl border-2 p-4 sm:p-6 ${level.box}`}>
        <div className="flex flex-wrap items-center gap-3">
          <span className={`h-3 w-3 rounded-full ${level.dot}`} />
          <h1 className="flex-1 text-lg font-semibold text-foreground">{level.text}</h1>
          {!state.paused && canSend && !confirmStop && (
            <Button className="bg-red-600 text-white hover:bg-red-700" onClick={() => setConfirmStop(true)}>
              <OctagonX className="mr-2 h-4 w-4" /> {t('stop')}
            </Button>
          )}
        </div>
        {!state.paused && review && <p className="text-sm text-muted-foreground">{t('reviewHint')}</p>}
        {confirmStop && !state.paused && (
          <div className="space-y-2">
            <p className="text-sm text-foreground">{t('stopConfirm')}</p>
            <div className="flex gap-2">
              <Button disabled={busy} className="bg-red-600 text-white hover:bg-red-700" onClick={() => void stop()}>
                {t('stopYes')}
              </Button>
              <Button variant="outline" onClick={() => setConfirmStop(false)}>
                {t('no')}
              </Button>
            </div>
          </div>
        )}
        {state.paused && (
          <div className="space-y-3">
            <p className="text-sm text-foreground">
              {state.pause_kind === 'automatic' ? t('pausedAuto') : t('pausedManual')}
              {state.paused_at ? ` · ${new Date(state.paused_at).toLocaleString()}` : ''}
              <br />
              {state.pause_reason}
            </p>
            {isAdmin ? (
              <>
                <p className="text-sm text-muted-foreground">{t('resumeHint')}</p>
                <Input
                  value={resumeNote}
                  maxLength={500}
                  onChange={(e) => setResumeNote(e.target.value)}
                  placeholder={t('resumeNote')}
                  aria-label={t('resumeNote')}
                />
                <Button disabled={busy || resumeNote.trim().length < 5} onClick={() => void resume()}>
                  <ShieldCheck className="mr-2 h-4 w-4" /> {t('resume')}
                </Button>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">{t('adminOnly')}</p>
            )}
          </div>
        )}
      </div>

      <div className={CARD}>
        <h2 className="font-semibold text-foreground">{t('numbers')}</h2>
        <ul className="space-y-2 text-sm">
          <li className="flex justify-between gap-2">
            <span className="text-foreground">{t('meta')}</span>
            <span className="text-muted-foreground">{state.meta_connected ? t('metaYes') : t('metaNo')}</span>
          </li>
          {state.numbers.map((n) => (
            <li key={n.id} className="flex flex-wrap justify-between gap-2 border-t border-border pt-2">
              <span className="text-foreground">
                {n.label} <span className="text-xs text-muted-foreground">· {t('unofficial')}</span>
              </span>
              <span className={n.status === 'connected' ? 'text-emerald-500' : 'text-red-500'}>{t(`status.${n.status}`)}</span>
              {n.last_error && <span className="w-full text-xs text-muted-foreground">{n.last_error}</span>}
            </li>
          ))}
          {state.numbers.length === 0 && <li className="text-muted-foreground">{t('noNumbers')}</li>}
        </ul>
      </div>

      <div className={CARD}>
        <h2 className="text-sm font-medium text-muted-foreground">{t('counts')}</h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {counts.map(([label, value]) => (
            <div key={label} className="rounded-lg border border-border p-3">
              <p className="text-2xl font-semibold text-foreground">{value}</p>
              <p className="text-xs text-muted-foreground">{label}</p>
            </div>
          ))}
        </div>
        <p className="text-sm text-muted-foreground">
          {t('unsubscribed')}: {state.unsubscribed} · {t('openBulk')}: {state.open_bulk}
        </p>
      </div>

      {canSend && (
        <div className={CARD}>
          <h2 className="font-semibold text-foreground">{t('consentTitle')}</h2>
          <p className="text-sm text-muted-foreground">{t('consentHint')}</p>
          <label className="block space-y-1 text-sm font-medium text-foreground">
            <span>{t('phones')}</span>
            <Textarea
              rows={5}
              value={phones}
              onChange={(e) => setPhones(e.target.value)}
              placeholder={t('phonesPlaceholder')}
              className="font-mono text-sm"
            />
          </label>
          {phones.trim() && (
            <p className="text-xs text-muted-foreground">{t('ready', { count: parsed.contacts.length })}</p>
          )}
          <label className="block space-y-1 text-sm font-medium text-foreground">
            <span>{t('source')}</span>
            <select
              value={source}
              onChange={(e) => setSource(e.target.value as (typeof SOURCES)[number])}
              className="block h-9 w-full rounded-md border border-border bg-background px-2 text-sm"
            >
              {SOURCES.map((s) => (
                <option key={s} value={s}>
                  {t(`sources.${s}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1 text-sm font-medium text-foreground">
            <span>{t('note')}</span>
            <Input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder={t('notePlaceholder')} />
          </label>
          <label className="flex items-start gap-2 text-sm text-foreground">
            <input type="checkbox" className="mt-1" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
            <span>{t('confirm')}</span>
          </label>
          <Button
            disabled={busy || !confirmed || note.trim().length < 5 || parsed.contacts.length === 0}
            onClick={() => void saveConsent()}
          >
            {t('save')}
          </Button>
        </div>
      )}

      {canSend && (
        <div className={CARD}>
          <h2 className="font-semibold text-foreground">{t('unsubTitle')}</h2>
          <p className="text-sm text-muted-foreground">{t('unsubHint')}</p>
          <div className="flex gap-2">
            <Input value={unsubPhone} onChange={(e) => setUnsubPhone(e.target.value)} placeholder="98765 43210" aria-label={t('phones')} />
            <Button variant="outline" disabled={busy || !unsubPhone.trim()} onClick={() => void unsubscribe()}>
              {t('unsubButton')}
            </Button>
          </div>
        </div>
      )}

      <div className={CARD}>
        <h2 className="font-semibold text-foreground">{t('events')}</h2>
        {state.events.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('eventsEmpty')}</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {state.events.map((e) => (
              <li key={e.id} className="flex gap-2">
                <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${DOT[e.severity]}`} />
                <span className="flex-1 text-foreground">{e.summary}</span>
                <span className="text-xs text-muted-foreground">{new Date(e.created_at).toLocaleString()}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
