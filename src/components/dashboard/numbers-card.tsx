'use client'

import Link from 'next/link'
import { useFormatter, useTranslations } from 'next-intl'

import { HelpTip } from '@/components/onboarding/help-tip'
import { buttonVariants } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { DashboardOverview } from '@/lib/dashboard/overview'
import { cn } from '@/lib/utils'
import { Skeleton } from './skeleton'

/** Linked WhatsApp numbers: an agent's own, or every agent's for admins. */
export function NumbersCard({ data }: { data: DashboardOverview | null }) {
  const t = useTranslations('Dashboard.overview.numbers')
  const tStatus = useTranslations('Settings.whatsapp.linked.status')
  const format = useFormatter()
  const own = data?.scope === 'own'

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-1">
          {t(own ? 'titleOwn' : 'titleAll')}
          <HelpTip id="numbersCard" />
        </CardTitle>
        <CardDescription>{t(own ? 'descriptionOwn' : 'descriptionAll')}</CardDescription>
        <CardAction>
          <Link href="/settings?tab=whatsapp" className={buttonVariants({ variant: 'ghost', size: 'sm' })}>
            {t('manage')}
          </Link>
        </CardAction>
      </CardHeader>
      <CardContent className="px-2">
        {!data ? (
          <Skeleton className="mx-2 h-16" />
        ) : data.numbers.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3 px-2">
            <p className="text-sm text-muted-foreground">{t('empty')}</p>
            <Link href="/settings?tab=whatsapp" className={buttonVariants({ size: 'sm' })}>
              {t('connect')}
            </Link>
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('number')}</TableHead>
                {!own && <TableHead>{t('connectedBy')}</TableHead>}
                <TableHead>{t('status')}</TableHead>
                <TableHead className="text-right">{t('chats')}</TableHead>
                <TableHead className="text-right">{t('received')}</TableHead>
                <TableHead className="text-right">{t('sent')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.numbers.map((n) => (
                <TableRow key={n.id}>
                  <TableCell>
                    {n.label}
                    {n.phone && <span className="ml-2 text-xs text-muted-foreground">+{n.phone.replace(/\D/g, '')}</span>}
                  </TableCell>
                  {!own && <TableCell>{n.ownerName || t('unknownOwner')}</TableCell>}
                  <TableCell>
                    <span className="inline-flex items-center gap-1.5 text-xs">
                      <span
                        className={cn('size-2 rounded-full', n.status === 'connected' ? 'bg-status-good' : 'bg-status-warning')}
                        aria-hidden
                      />
                      {tStatus(n.status)}
                    </span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{format.number(n.chats)}</TableCell>
                  <TableCell className="text-right tabular-nums">{format.number(n.incoming)}</TableCell>
                  <TableCell className="text-right tabular-nums">{format.number(n.outgoing)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  )
}
