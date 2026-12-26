'use client';

/**
 * Broadcasts → Bulk message: plain text to many people through one of
 * the account's QR-linked WhatsApp numbers. No Meta template needed.
 * The server sends one message every 30 s, skips unsubscribed people and
 * warns about missing opt-ins (see src/lib/wa-web/bulk.ts and src/lib/protection).
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { AlertTriangle, ArrowLeft, Loader2, Pause, Play, Send, Square } from 'lucide-react';
import { HelpTip } from '@/components/onboarding/help-tip';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Step2SelectAudience } from '@/components/broadcasts/step2-select-audience';
import { useBroadcastSending } from '@/hooks/use-broadcast-sending';
import type { AudienceConfig } from '@/lib/broadcast-audience';
import { parsePastedNumbers } from '@/lib/contacts/parse-pasted-numbers';

type LinkedNumber = { id: string; label: string; phone: string | null; status: string };
type BulkSend = {
  id: string;
  name: string;
  status: 'sending' | 'paused' | 'sent' | 'failed' | 'cancelled';
  total_recipients: number;
  sent_count: number;
  failed_count: number;
  last_error: string | null;
  created_at: string;
};

const MAX = 1000;
const STATUS_CLASS: Record<BulkSend['status'], string> = {
  sending: 'bg-amber-500/15 text-amber-500',
  paused: 'bg-amber-500/15 text-amber-500',
  sent: 'bg-emerald-500/15 text-emerald-500',
  failed: 'bg-red-500/15 text-red-500',
  cancelled: 'bg-muted text-muted-foreground',
};

export default function BulkMessagePage() {
  const router = useRouter();
  const t = useTranslations('Broadcasts.bulk');
  const { resolveAudience } = useBroadcastSending();

  const [numbers, setNumbers] = useState<LinkedNumber[]>([]);
  const [sends, setSends] = useState<BulkSend[]>([]);
  const [step, setStep] = useState<'compose' | 'audience'>('compose');
  const [sessionId, setSessionId] = useState('');
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [audience, setAudience] = useState<AudienceConfig>({ type: 'csv' });
  const [audienceMode, setAudienceMode] = useState<'paste' | 'list'>('paste');
  const [pasted, setPasted] = useState('');
  const pastedResult = useMemo(() => parsePastedNumbers(pasted), [pasted]);
  const [sending, setSending] = useState(false);
  /** People resolved and waiting for the user's "Yes, send" (in-page, not a pop-up). */
  const [pendingIds, setPendingIds] = useState<string[] | null>(null);
  const [screen, setScreen] = useState({ total: 0, noConsent: 0, unsubscribed: 0 });

  const loadSends = useCallback(async () => {
    const res = await fetch('/api/wa-web/bulk', { cache: 'no-store' });
    if (res.ok) setSends((await res.json()).sends ?? []);
  }, []);

  useEffect(() => {
    (async () => {
      const res = await fetch('/api/wa-web/sessions', { cache: 'no-store' });
      if (!res.ok) return;
      const list: LinkedNumber[] = ((await res.json()).sessions ?? []).filter(
        (n: { can_manage?: boolean }) => n.can_manage !== false,
      );
      setNumbers(list);
      const firstOnline = list.find((n) => n.status === 'connected');
      if (firstOnline) setSessionId((cur) => cur || firstOnline.id);
    })();
    void loadSends();
  }, [loadSends]);

  // Live progress while something is sending.
  useEffect(() => {
    if (!sends.some((s) => s.status === 'sending')) return;
    const timer = setInterval(() => void loadSends(), 3000);
    return () => clearInterval(timer);
  }, [sends, loadSends]);

  const canCompose = Boolean(sessionId && name.trim() && message.trim());

  const postBulk = (contactIds: string[], check: boolean) =>
    fetch('/api/wa-web/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        session_id: sessionId,
        name: name.trim(),
        message: message.trim(),
        contact_ids: contactIds,
        check,
      }),
    });

  async function send() {
    setSending(true);
    try {
      // Pasted numbers go through the same path as a CSV upload: unknown
      // numbers become contacts, known ones are reused.
      const target: AudienceConfig =
        audienceMode === 'paste' ? { type: 'csv', csvContacts: pastedResult.contacts } : audience;
      const contacts = await resolveAudience(target);
      if (contacts.length === 0) {
        toast.error(t('noRecipients'));
        return;
      }
      if (contacts.length > MAX) {
        toast.error(t('tooMany', { max: MAX, count: contacts.length }));
        return;
      }
      // Ask in the page: pop-up confirm() is blocked in some browsers.
      const ids = contacts.map((c) => c.id);
      const res = await postBulk(ids, true);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || t('failed'));
        return;
      }
      if (data.total === 0) {
        toast.error(t('allUnsubscribed'));
        return;
      }
      setScreen({ total: data.total, noConsent: data.no_consent, unsubscribed: data.unsubscribed });
      setPendingIds(ids);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('failed'));
    } finally {
      setSending(false);
    }
  }

  async function confirmSend() {
    if (!pendingIds) return;
    setSending(true);
    try {
      const res = await postBulk(pendingIds, false);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || t('failed'));
        return;
      }
      toast.success(t('started', { count: data.total }));
      setPendingIds(null);
      setStep('compose');
      setName('');
      setMessage('');
      setAudience({ type: 'csv' });
      setPasted('');
      await loadSends();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('failed'));
    } finally {
      setSending(false);
    }
  }

  async function act(id: string, action: 'cancel' | 'resume') {
    const res = await fetch(`/api/wa-web/bulk/${id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) toast.error(data.error || t('failed'));
    await loadSends();
  }

  const preview = message.replace(/\{\{?\s*name\s*\}?\}/gi, 'Priya');

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-4 sm:p-6">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="icon" onClick={() => router.push('/broadcasts')} aria-label={t('back')}>
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <div>
          <div className="flex items-center gap-1">
            <h1 className="text-2xl font-bold text-foreground">{t('title')}</h1>
            <HelpTip id="bulkMessage" />
          </div>
          <p className="text-sm text-muted-foreground">{t('subtitle')}</p>
        </div>
      </div>

      <Alert className="border-amber-600/40">
        <AlertTriangle className="h-4 w-4 text-amber-500" />
        <AlertDescription className="text-xs text-muted-foreground">{t('risk')}</AlertDescription>
      </Alert>

      {/* Big "sending" screen while a bulk message is going out. */}
      {sends
        .filter((s) => s.status === 'sending')
        .map((s) => {
          const done = s.sent_count + s.failed_count;
          const pct = s.total_recipients ? Math.round((done / s.total_recipients) * 100) : 0;
          const minutesLeft = Math.max(1, Math.ceil(((s.total_recipients - done) * 30) / 60));
          return (
            <div key={`live-${s.id}`} className="space-y-4 rounded-xl border-2 border-primary/40 bg-primary/5 p-6 text-center">
              <Loader2 className="mx-auto h-10 w-10 animate-spin text-primary" />
              <div>
                <p className="text-lg font-semibold text-foreground">{t('liveTitle', { name: s.name })}</p>
                <p className="text-sm text-muted-foreground">
                  {t('liveCount', { done, total: s.total_recipients })} · {t('liveLeft', { minutes: minutesLeft })}
                </p>
              </div>
              <div className="h-3 overflow-hidden rounded-full bg-muted">
                <div className="h-full bg-primary transition-all duration-700" style={{ width: `${Math.max(pct, 2)}%` }} />
              </div>
              <p className="text-xs text-muted-foreground">
                {t('progress', { sent: s.sent_count, failed: s.failed_count, total: s.total_recipients })} · {t('liveHint')}
              </p>
              <Button variant="outline" size="sm" onClick={() => act(s.id, 'cancel')}>
                <Pause className="mr-1 h-3 w-3" /> {t('stop')}
              </Button>
            </div>
          );
        })}

      {numbers.length === 0 ? (
        <div className="rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground">
          {t('noNumbers')}{' '}
          <button className="text-primary underline" onClick={() => router.push('/settings?tab=whatsapp')}>
            {t('openSettings')}
          </button>
        </div>
      ) : sending ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-border bg-card p-10 text-center">
          <Loader2 className="h-10 w-10 animate-spin text-primary" />
          <p className="font-medium text-foreground">{t('preparing')}</p>
        </div>
      ) : pendingIds ? (
        <div className="space-y-4 rounded-xl border-2 border-primary/40 bg-card p-6 text-center">
          <Send className="mx-auto h-8 w-8 text-primary" />
          <p className="font-medium text-foreground">
            {t('confirm', { count: screen.total, minutes: Math.max(1, Math.ceil((screen.total * 30) / 60)) })}
          </p>
          {screen.noConsent > 0 && (
            <p className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-left text-sm text-foreground">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
              {t('noConsentWarning', { count: screen.noConsent, total: screen.total })}
            </p>
          )}
          {screen.unsubscribed > 0 && (
            <p className="text-sm text-muted-foreground">{t('unsubscribedSkipped', { count: screen.unsubscribed })}</p>
          )}
          <div className="flex justify-center gap-2">
            <Button variant="outline" onClick={() => setPendingIds(null)}>
              {t('back')}
            </Button>
            <Button onClick={() => void confirmSend()}>
              <Send className="mr-2 h-4 w-4" /> {t('confirmYes', { count: screen.total })}
            </Button>
          </div>
        </div>
      ) : step === 'compose' ? (
        <div className="space-y-4 rounded-xl border border-border bg-card p-4 sm:p-6">
          <label className="block space-y-1">
            <span className="text-sm font-medium text-foreground">{t('fromNumber')}</span>
            <select
              value={sessionId}
              onChange={(e) => setSessionId(e.target.value)}
              className="h-9 w-full rounded-md border border-border bg-muted px-3 text-sm text-foreground"
            >
              <option value="">{t('pickNumber')}</option>
              {numbers.map((n) => (
                <option key={n.id} value={n.id} disabled={n.status !== 'connected'}>
                  {n.label}
                  {n.phone ? ` (+${n.phone})` : ''}
                  {n.status !== 'connected' ? ` — ${t('offline')}` : ''}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1">
            <span className="text-sm font-medium text-foreground">{t('name')}</span>
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} placeholder={t('namePlaceholder')} />
          </label>
          <label className="block space-y-1">
            <span className="text-sm font-medium text-foreground">{t('message')}</span>
            <Textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              maxLength={4096}
              rows={6}
              placeholder={t('messagePlaceholder')}
            />
            <span className="text-xs text-muted-foreground">{t('nameHint')}</span>
          </label>
          {message.trim() && (
            <div className="rounded-lg bg-muted p-3 text-sm whitespace-pre-wrap text-foreground">
              <p className="mb-1 text-xs text-muted-foreground">{t('preview')}</p>
              {preview}
            </div>
          )}
          <div className="flex justify-end">
            <Button disabled={!canCompose} onClick={() => setStep('audience')}>
              {t('next')}
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex gap-2">
            {(['paste', 'list'] as const).map((m) => (
              <button
                key={m}
                onClick={() => setAudienceMode(m)}
                className={`rounded-full px-3 py-1 text-sm ${audienceMode === m ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'}`}
              >
                {m === 'paste' ? t('pasteMode') : t('listMode')}
              </button>
            ))}
          </div>
          {audienceMode === 'paste' ? (
            <div className="space-y-3 rounded-xl border border-border bg-card p-4 sm:p-6">
              <label className="block space-y-1">
                <span className="text-sm font-medium text-foreground">{t('pasteLabel')}</span>
                <Textarea
                  value={pasted}
                  onChange={(e) => setPasted(e.target.value)}
                  rows={10}
                  placeholder={t('pastePlaceholder')}
                  className="font-mono text-sm"
                />
              </label>
              <p className="text-sm text-muted-foreground">
                {t('pasteCount', { count: pastedResult.contacts.length })}
                {pastedResult.duplicates > 0 ? ` · ${t('pasteDuplicates', { count: pastedResult.duplicates })}` : ''}
                {pastedResult.invalid > 0 ? ` · ${t('pasteInvalid', { count: pastedResult.invalid })}` : ''}
              </p>
              <div className="flex justify-between">
                <Button variant="outline" onClick={() => setStep('compose')}>
                  {t('back')}
                </Button>
                <Button disabled={pastedResult.contacts.length === 0 || sending} onClick={() => void send()}>
                  <Send className="mr-2 h-4 w-4" /> {t('sendNow', { count: pastedResult.contacts.length })}
                </Button>
              </div>
            </div>
          ) : (
            <Step2SelectAudience
              audience={audience}
              onUpdate={setAudience}
              onBack={() => setStep('compose')}
              onNext={() => void send()}
            />
          )}
        </div>
      )}

      <div className="space-y-2">
        <h2 className="text-sm font-semibold text-foreground">{t('history')}</h2>
        {sends.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('historyEmpty')}</p>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border bg-card">
            {sends.map((s) => {
              const done = s.sent_count + s.failed_count;
              const pct = s.total_recipients ? Math.round((done / s.total_recipients) * 100) : 0;
              return (
                <li key={s.id} className="space-y-2 p-3">
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate font-medium text-foreground">{s.name}</span>
                    <span className={`rounded-full px-2 py-0.5 text-xs ${STATUS_CLASS[s.status]}`}>
                      {t(`status.${s.status}`)}
                    </span>
                    {s.status === 'paused' && (
                      <Button size="sm" variant="outline" onClick={() => act(s.id, 'resume')}>
                        <Play className="mr-1 h-3 w-3" /> {t('resume')}
                      </Button>
                    )}
                    {(s.status === 'sending' || s.status === 'paused') && (
                      <Button size="sm" variant="ghost" onClick={() => act(s.id, 'cancel')}>
                        {s.status === 'sending' ? <Pause className="mr-1 h-3 w-3" /> : <Square className="mr-1 h-3 w-3" />}
                        {t('stop')}
                      </Button>
                    )}
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                    <div className="h-full bg-primary transition-all" style={{ width: `${pct}%` }} />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {t('progress', { sent: s.sent_count, failed: s.failed_count, total: s.total_recipients })}
                    {s.last_error ? ` · ${s.last_error}` : ''}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <p className="flex items-center gap-1 text-xs text-muted-foreground">
        <Send className="h-3 w-3" /> {t('pacing')}
      </p>
    </div>
  );
}
