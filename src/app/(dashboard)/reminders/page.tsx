'use client';

/**
 * Reminders: a text message to one contact at a set date and time, sent
 * automatically through one of the account's QR-linked WhatsApp numbers,
 * optionally repeating. The server sends due reminders every minute
 * (see src/lib/wa-web/reminders.ts).
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { AlarmClock, Loader2, Repeat as RepeatIcon, Search, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { createClient } from '@/lib/supabase/client';

type LinkedNumber = { id: string; label: string; phone: string | null; status: string };
type Repeat = 'none' | 'daily' | 'weekly' | 'monthly';
type ReminderStatus = 'scheduled' | 'sending' | 'sent' | 'failed' | 'cancelled';
type Reminder = {
  id: string;
  session_id: string | null;
  contact_id: string | null;
  phone: string;
  contact_name: string | null;
  message_text: string;
  send_at: string;
  repeat: Repeat;
  status: ReminderStatus;
  sent_count: number;
  last_sent_at: string | null;
  last_error: string | null;
};
type ContactHit = { id: string; name: string | null; phone: string | null };

const REPEATS: Repeat[] = ['none', 'daily', 'weekly', 'monthly'];
const STATUS_CLASS: Record<ReminderStatus, string> = {
  scheduled: 'bg-primary/15 text-primary',
  sending: 'bg-amber-500/15 text-amber-500',
  sent: 'bg-emerald-500/15 text-emerald-500',
  failed: 'bg-red-500/15 text-red-500',
  cancelled: 'bg-muted text-muted-foreground',
};

/** "2026-12-14T10:00" in the browser's own time zone. */
function toLocalInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function defaultTime(): string {
  const d = new Date(Date.now() + 60 * 60_000);
  d.setMinutes(0, 0, 0);
  return toLocalInput(d);
}

export default function RemindersPage() {
  const router = useRouter();
  const t = useTranslations('Reminders');
  const supabase = createClient();

  const [numbers, setNumbers] = useState<LinkedNumber[]>([]);
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionId, setSessionId] = useState('');
  const [contact, setContact] = useState<ContactHit | null>(null);
  const [search, setSearch] = useState('');
  const [hits, setHits] = useState<ContactHit[]>([]);
  const [message, setMessage] = useState('');
  const [when, setWhen] = useState(defaultTime);
  const [repeat, setRepeat] = useState<Repeat>('none');
  const [saving, setSaving] = useState(false);
  const [filter, setFilter] = useState<'upcoming' | 'done'>('upcoming');

  const loadReminders = useCallback(async () => {
    const res = await fetch('/api/wa-web/reminders', { cache: 'no-store' });
    if (res.ok) setReminders((await res.json()).reminders ?? []);
    setLoading(false);
  }, []);

  useEffect(() => {
    (async () => {
      const res = await fetch('/api/wa-web/sessions', { cache: 'no-store' });
      if (!res.ok) return;
      const list: LinkedNumber[] = ((await res.json()).sessions ?? []).filter(
        (n: { can_manage?: boolean }) => n.can_manage !== false,
      );
      setNumbers(list);
      const first = list.find((n) => n.status === 'connected') ?? list[0];
      if (first) setSessionId((cur) => cur || first.id);
    })();
    void loadReminders();
    const timer = setInterval(() => void loadReminders(), 30_000);
    return () => clearInterval(timer);
  }, [loadReminders]);

  // Opened from a contact (?contact=<id>): pick that contact.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('contact');
    if (!id) return;
    (async () => {
      const { data } = await supabase.from('contacts').select('id, name, phone').eq('id', id).maybeSingle();
      if (data) setContact(data as ContactHit);
    })();
  }, [supabase]);

  // Contact search (name or phone).
  useEffect(() => {
    const q = search.replace(/[^\p{L}\p{N} +]/gu, '').trim();
    if (q.length < 2) {
      setHits([]);
      return;
    }
    const timer = setTimeout(async () => {
      const { data } = await supabase
        .from('contacts')
        .select('id, name, phone')
        .or(`name.ilike.%${q}%,phone.ilike.%${q.replace(/\s|\+/g, '')}%`)
        .not('phone', 'is', null)
        .order('name')
        .limit(8);
      setHits((data ?? []) as ContactHit[]);
    }, 250);
    return () => clearTimeout(timer);
  }, [search, supabase]);

  const numberLabel = useMemo(() => {
    const m = new Map(numbers.map((n) => [n.id, n.label]));
    return (id: string | null) => (id ? (m.get(id) ?? '—') : '—');
  }, [numbers]);

  const selectedNumber = numbers.find((n) => n.id === sessionId);
  const canSave = Boolean(sessionId && contact && message.trim() && when);

  async function save() {
    if (!contact) return;
    const sendAt = new Date(when);
    if (Number.isNaN(sendAt.getTime())) {
      toast.error(t('pickTime'));
      return;
    }
    setSaving(true);
    try {
      const res = await fetch('/api/wa-web/reminders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session_id: sessionId,
          contact_id: contact.id,
          message: message.trim(),
          send_at: sendAt.toISOString(),
          repeat,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || t('failed'));
        return;
      }
      toast.success(t('saved', { when: sendAt.toLocaleString() }));
      if (data.number_online === false) toast.warning(t('numberOffline'));
      setMessage('');
      setContact(null);
      setSearch('');
      setRepeat('none');
      setWhen(defaultTime());
      await loadReminders();
    } finally {
      setSaving(false);
    }
  }

  async function cancel(id: string) {
    const res = await fetch(`/api/wa-web/reminders/${id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'cancel' }),
    });
    if (!res.ok) toast.error((await res.json().catch(() => ({}))).error || t('failed'));
    await loadReminders();
  }

  async function remove(id: string) {
    setConfirmingId(null);
    const res = await fetch(`/api/wa-web/reminders/${id}`, { method: 'DELETE' });
    if (!res.ok) toast.error((await res.json().catch(() => ({}))).error || t('failed'));
    await loadReminders();
  }

  const shown = reminders
    .filter((r) => (filter === 'upcoming' ? r.status === 'scheduled' || r.status === 'sending' : r.status !== 'scheduled' && r.status !== 'sending'))
    .sort((a, b) =>
      filter === 'upcoming'
        ? a.send_at.localeCompare(b.send_at)
        : (b.last_sent_at ?? b.send_at).localeCompare(a.last_sent_at ?? a.send_at),
    );
  const preview = message.replace(/\{\{?\s*name\s*\}?\}/gi, contact?.name || 'Priya');
  const minTime = toLocalInput(new Date());

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-4 sm:p-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-bold text-foreground">
          <AlarmClock className="h-6 w-6 text-primary" /> {t('title')}
        </h1>
        <p className="text-sm text-muted-foreground">{t('subtitle')}</p>
      </div>

      {numbers.length === 0 ? (
        <div className="rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground">
          {t('noNumbers')}{' '}
          <button className="text-primary underline" onClick={() => router.push('/settings?tab=whatsapp')}>
            {t('openSettings')}
          </button>
        </div>
      ) : (
        <div className="space-y-4 rounded-xl border border-border bg-card p-4 sm:p-6">
          <h2 className="text-sm font-semibold text-foreground">{t('newReminder')}</h2>

          <div className="block space-y-1">
            <span className="text-sm font-medium text-foreground">{t('to')}</span>
            {contact ? (
              <div className="flex items-center gap-2 rounded-md border border-border bg-muted px-3 py-2 text-sm">
                <span className="flex-1 text-foreground">
                  {contact.name || t('noName')} <span className="text-muted-foreground">+{contact.phone?.replace(/^\+/, '')}</span>
                </span>
                <button onClick={() => setContact(null)} aria-label={t('changeContact')}>
                  <X className="h-4 w-4 text-muted-foreground" />
                </button>
              </div>
            ) : (
              <div className="relative">
                <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-muted-foreground" />
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t('searchContact')}
                  className="pl-9"
                />
                {hits.length > 0 && (
                  <ul className="absolute z-10 mt-1 w-full overflow-hidden rounded-md border border-border bg-popover shadow-lg">
                    {hits.map((h) => (
                      <li key={h.id}>
                        <button
                          className="w-full px-3 py-2 text-left text-sm hover:bg-muted"
                          onClick={() => {
                            setContact(h);
                            setHits([]);
                            setSearch('');
                          }}
                        >
                          {h.name || t('noName')} <span className="text-muted-foreground">+{h.phone?.replace(/^\+/, '')}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {search.trim().length >= 2 && hits.length === 0 && (
                  <p className="mt-1 text-xs text-muted-foreground">{t('noMatch')}</p>
                )}
              </div>
            )}
          </div>

          <label className="block space-y-1">
            <span className="text-sm font-medium text-foreground">{t('message')}</span>
            <Textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              maxLength={4096}
              rows={4}
              placeholder={t('messagePlaceholder')}
            />
            <span className="text-xs text-muted-foreground">{t('nameHint')}</span>
          </label>

          <div className="grid gap-4 sm:grid-cols-3">
            <label className="block space-y-1">
              <span className="text-sm font-medium text-foreground">{t('when')}</span>
              <Input type="datetime-local" value={when} min={minTime} onChange={(e) => setWhen(e.target.value)} />
            </label>
            <label className="block space-y-1">
              <span className="text-sm font-medium text-foreground">{t('repeat')}</span>
              <select
                value={repeat}
                onChange={(e) => setRepeat(e.target.value as Repeat)}
                className="h-9 w-full rounded-md border border-border bg-muted px-3 text-sm text-foreground"
              >
                {REPEATS.map((r) => (
                  <option key={r} value={r}>
                    {t(`repeats.${r}`)}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-sm font-medium text-foreground">{t('fromNumber')}</span>
              <select
                value={sessionId}
                onChange={(e) => setSessionId(e.target.value)}
                className="h-9 w-full rounded-md border border-border bg-muted px-3 text-sm text-foreground"
              >
                {numbers.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.label}
                    {n.status !== 'connected' ? ` — ${t('offline')}` : ''}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {selectedNumber && selectedNumber.status !== 'connected' && (
            <p className="text-xs text-amber-500">{t('numberOffline')}</p>
          )}

          {message.trim() && (
            <div className="rounded-lg bg-muted p-3 text-sm whitespace-pre-wrap text-foreground">
              <p className="mb-1 text-xs text-muted-foreground">{t('preview')}</p>
              {preview}
            </div>
          )}

          <div className="flex justify-end">
            <Button disabled={!canSave || saving} onClick={() => void save()}>
              {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <AlarmClock className="mr-2 h-4 w-4" />}
              {t('schedule')}
            </Button>
          </div>
        </div>
      )}

      <div className="space-y-2">
        <div className="flex items-center gap-2">
          {(['upcoming', 'done'] as const).map((f) => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={`rounded-full px-3 py-1 text-xs ${filter === f ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'}`}
            >
              {t(`filters.${f}`)}
            </button>
          ))}
        </div>
        {loading ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> {t('loading')}
          </p>
        ) : shown.length === 0 ? (
          <p className="text-sm text-muted-foreground">{filter === 'upcoming' ? t('emptyUpcoming') : t('emptyDone')}</p>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border bg-card">
            {shown.map((r) => (
              <li key={r.id} className="space-y-1 p-3">
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                    {r.contact_name || `+${r.phone.replace(/^\+/, '')}`}
                  </span>
                  {r.repeat !== 'none' && (
                    <span className="flex items-center gap-1 text-xs text-muted-foreground">
                      <RepeatIcon className="h-3 w-3" /> {t(`repeats.${r.repeat}`)}
                    </span>
                  )}
                  <span className={`rounded-full px-2 py-0.5 text-xs ${STATUS_CLASS[r.status]}`}>{t(`status.${r.status}`)}</span>
                  {r.status === 'scheduled' && (
                    <Button size="sm" variant="ghost" onClick={() => void cancel(r.id)}>
                      {t('cancel')}
                    </Button>
                  )}
                  {r.status !== 'scheduled' && r.status !== 'sending' && (
                    confirmingId === r.id ? (
                      <Button size="sm" variant="destructive" onClick={() => void remove(r.id)}>
                        {t('confirmDelete')}
                      </Button>
                    ) : (
                      <Button size="icon" variant="ghost" onClick={() => setConfirmingId(r.id)} aria-label={t('delete')}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )
                  )}
                </div>
                <p className="line-clamp-2 text-sm whitespace-pre-wrap text-muted-foreground">{r.message_text}</p>
                <p className="text-xs text-muted-foreground">
                  {r.status === 'scheduled' || r.status === 'sending'
                    ? t('nextAt', { when: new Date(r.send_at).toLocaleString(), number: numberLabel(r.session_id) })
                    : r.last_sent_at
                      ? t('sentAt', { when: new Date(r.last_sent_at).toLocaleString(), number: numberLabel(r.session_id) })
                      : t('dueWas', { when: new Date(r.send_at).toLocaleString() })}
                  {r.sent_count > 0 && r.repeat !== 'none' ? ` · ${t('sentTimes', { count: r.sent_count })}` : ''}
                  {r.last_error ? ` · ${r.last_error}` : ''}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
