"use client";

import { useState, type ReactNode } from "react";
import { CircleHelp } from "lucide-react";
import { useTranslations } from "next-intl";

import { Popover, PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { TIPS_SEEN_KEY } from "@/lib/onboarding";
import { cn } from "@/lib/utils";
import type messages from "../../../messages/en.json";

export type HelpTipId = keyof (typeof messages)["Onboarding"]["tips"];

function readSeen(): string[] {
  try {
    const seen: unknown = JSON.parse(localStorage.getItem(TIPS_SEEN_KEY) ?? "[]");
    return Array.isArray(seen) ? seen : [];
  } catch {
    return [];
  }
}

/**
 * Small "?" next to an important feature. Hover or tap opens a short
 * explanation; a dot marks the ones not opened yet on this device.
 */
export function HelpTip({ id, className, children }: { id: HelpTipId; className?: string; children?: ReactNode }) {
  const t = useTranslations("Onboarding");
  const [isNew, setIsNew] = useState(() => typeof window !== "undefined" && !readSeen().includes(id));

  function onOpenChange(open: boolean) {
    if (!open || !isNew) return;
    setIsNew(false);
    try {
      localStorage.setItem(TIPS_SEEN_KEY, JSON.stringify([...readSeen(), id]));
    } catch {
      // Storage blocked: the dot simply comes back next time.
    }
  }

  const title = t(`tips.${id}.title`);
  return (
    <Popover onOpenChange={onOpenChange}>
      <PopoverTrigger
        openOnHover
        delay={150}
        aria-label={t("helpAbout", { title })}
        className={cn(
          "relative inline-flex size-7 shrink-0 items-center justify-center rounded-full align-middle text-muted-foreground outline-none hover:text-primary focus-visible:ring-3 focus-visible:ring-ring/50 data-popup-open:text-primary",
          className,
        )}
      >
        <CircleHelp className="size-4" />
        {isNew && <span aria-hidden className="absolute top-0.5 right-0 size-1.5 rounded-full bg-primary" />}
      </PopoverTrigger>
      <PopoverContent align="start" className="p-3.5 text-left font-normal tracking-normal normal-case">
        <PopoverTitle className="text-foreground">{title}</PopoverTitle>
        <PopoverDescription className="leading-relaxed">{t(`tips.${id}.text`)}</PopoverDescription>
        {children}
      </PopoverContent>
    </Popover>
  );
}
