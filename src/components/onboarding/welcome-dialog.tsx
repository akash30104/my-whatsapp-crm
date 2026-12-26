"use client";

import { useState } from "react";
import { AlarmClock, Bot, LayoutDashboard, MessageSquare, Send, Smartphone, Users } from "lucide-react";
import { useTranslations } from "next-intl";

import { BrandLogo } from "@/components/layout/brand-logo";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { hasMinRole, type AccountRole } from "@/lib/auth/roles";
import { cn } from "@/lib/utils";

const FEATURES = [
  { id: "inbox", icon: MessageSquare },
  { id: "bulk", icon: Send },
  { id: "reminders", icon: AlarmClock },
  { id: "ai", icon: Bot },
] as const;

/** Introduction shown on first sign-in: welcome → what it does → first steps. */
export function WelcomeDialog({
  role,
  name,
  onStartTour,
  onClose,
}: {
  role: AccountRole;
  name: string | null;
  onStartTour: () => void;
  onClose: () => void;
}) {
  const t = useTranslations("Onboarding.welcome");
  const [page, setPage] = useState(0);

  const who = hasMinRole(role, "admin") ? "admin" : role === "agent" ? "agent" : "viewer";
  const firstSteps = [
    { id: "one", icon: who === "viewer" ? LayoutDashboard : Smartphone },
    { id: "two", icon: MessageSquare },
    { id: "three", icon: who === "admin" ? Users : LayoutDashboard },
  ] as const;

  const pages = [
    {
      title: name ? t("titleName", { name }) : t("title"),
      text: t("text"),
      body: <BrandLogo className="mx-auto h-28 p-2" />,
    },
    {
      title: t("featuresTitle"),
      text: t("featuresText"),
      body: (
        <List items={FEATURES.map((f) => ({ ...f, title: t(`features.${f.id}.title`), text: t(`features.${f.id}.text`) }))} />
      ),
    },
    {
      title: t("startTitle"),
      text: t(`start.${who}.intro`),
      body: <List items={firstSteps.map((s) => ({ ...s, text: t(`start.${who}.${s.id}`) }))} />,
    },
  ];
  const current = pages[page];
  const last = page === pages.length - 1;

  return (
    <Dialog open disablePointerDismissal onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] gap-6 overflow-y-auto p-6 sm:max-w-lg">
        <div className="flex min-h-72 flex-col justify-center gap-6">
          {page === 0 && current.body}
          <div className="space-y-2 text-center">
            <DialogTitle className="text-xl leading-tight font-semibold text-balance">{current.title}</DialogTitle>
            <DialogDescription className="text-pretty">{current.text}</DialogDescription>
          </div>
          {page > 0 && current.body}
        </div>
        <div className="flex items-center justify-between gap-3">
          <div className="flex gap-1.5" role="img" aria-label={t("page", { current: page + 1, total: pages.length })}>
            {pages.map((_, i) => (
              <span key={i} className={cn("h-1.5 w-5 rounded-full", i === page ? "bg-primary" : "bg-muted")} />
            ))}
          </div>
          <div className="flex gap-2">
            {page === 0 ? (
              <Button variant="ghost" onClick={onClose}>
                {t("skip")}
              </Button>
            ) : (
              <Button variant="ghost" onClick={() => setPage(page - 1)}>
                {t("back")}
              </Button>
            )}
            <Button onClick={() => (last ? onStartTour() : setPage(page + 1))}>
              {last ? t("startTour") : t("next")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function List({ items }: { items: { id: string; icon: typeof Bot; title?: string; text: string }[] }) {
  return (
    <ul className="space-y-4">
      {items.map(({ id, icon: Icon, title, text }) => (
        <li key={id} className="flex items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Icon className="size-4.5" />
          </span>
          <span className={cn("text-sm text-muted-foreground", !title && "self-center")}>
            {title && <span className="block font-medium text-foreground">{title}</span>}
            {text}
          </span>
        </li>
      ))}
    </ul>
  );
}
