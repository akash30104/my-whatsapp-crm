"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { placeCard, type Box, type TourStep, type TourStepId } from "@/lib/onboarding";

const PAD = 6;

function findTarget(names: string[]): HTMLElement | null {
  for (const name of names) {
    for (const el of document.querySelectorAll<HTMLElement>(`[data-tour="${name}"]`)) {
      const r = el.getBoundingClientRect();
      // The closed phone menu sits off screen to the left.
      if (r.width > 0 && r.height > 0 && r.right > 0 && r.left < window.innerWidth) return el;
    }
  }
  return null;
}

/** Step-by-step tour: opens each page and highlights one feature on it. */
export function Tour({
  steps,
  onNavigate,
  onClose,
}: {
  steps: (TourStep & { id: TourStepId })[];
  onNavigate: (href: string) => void;
  onClose: () => void;
}) {
  const t = useTranslations("Onboarding.tour");
  const [index, setIndex] = useState(0);
  const [box, setBox] = useState<Box | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  // State, not a ref: the portal mounts the card after the first layout pass.
  const [card, setCard] = useState<HTMLDivElement | null>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const navigateRef = useRef(onNavigate);
  useEffect(() => {
    navigateRef.current = onNavigate;
  });

  const step = steps[index];
  const last = index === steps.length - 1;

  useEffect(() => {
    navigateRef.current(step.href);
  }, [step]);

  // Pages load and scroll while the tour is open, so follow the target.
  useEffect(() => {
    let scrolledTo: HTMLElement | null = null;
    let previous = "";
    const measure = () => {
      const el = findTarget(step.targets);
      if (el && el !== scrolledTo) {
        el.scrollIntoView({ block: "nearest" });
        scrolledTo = el;
      }
      const r = el?.getBoundingClientRect();
      const next = r
        ? { top: r.top - PAD, left: r.left - PAD, width: r.width + PAD * 2, height: r.height + PAD * 2 }
        : null;
      const key = JSON.stringify(next);
      if (key !== previous) {
        previous = key;
        setBox(next);
      }
    };
    measure();
    const timer = setInterval(measure, 150);
    return () => clearInterval(timer);
  }, [step]);

  useLayoutEffect(() => {
    if (!card) return;
    const place = () => {
      setPos(
        placeCard(
          box,
          { width: card.offsetWidth, height: card.offsetHeight },
          { width: window.innerWidth, height: window.innerHeight },
        ),
      );
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [card, box, index]);

  return (
    <Dialog.Root open disablePointerDismissal onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-[60]" />
        <div
          aria-hidden
          className="pointer-events-none fixed z-[60] rounded-lg ring-2 ring-primary transition-all duration-200 motion-reduce:transition-none"
          style={{
            ...(box ?? { top: 0, left: 0, width: 0, height: 0 }),
            boxShadow: `0 0 0 3px var(--primary), 0 0 0 200vmax rgb(0 0 0 / ${box ? 0.6 : 0.35})`,
          }}
        />
        <Dialog.Popup
          ref={setCard}
          initialFocus={nextRef}
          className="fixed z-[61] w-[min(20rem,calc(100vw-2rem))] rounded-xl bg-popover p-4 text-sm text-popover-foreground shadow-xl ring-1 ring-foreground/10 outline-none"
          // Transparent, not hidden: a hidden button cannot take the first focus.
          style={pos ?? { top: 0, left: 0, opacity: 0 }}
        >
          <p className="text-xs font-medium text-primary">
            {t("progress", { current: index + 1, total: steps.length })}
          </p>
          <div aria-live="polite">
            <Dialog.Title className="mt-1 text-base font-semibold text-foreground">
              {t(`steps.${step.id}.title`)}
            </Dialog.Title>
            <Dialog.Description className="mt-1 leading-relaxed text-muted-foreground">
              {t(`steps.${step.id}.text`)}
            </Dialog.Description>
          </div>
          <div className="mt-4 flex items-center gap-2">
            {!last && (
              <Button size="sm" variant="ghost" className="mr-auto" onClick={onClose}>
                {t("skip")}
              </Button>
            )}
            {index > 0 && (
              <Button
                size="sm"
                variant="outline"
                className={last ? "ml-auto" : undefined}
                onClick={() => setIndex(index - 1)}
              >
                {t("back")}
              </Button>
            )}
            <Button ref={nextRef} size="sm" onClick={() => (last ? onClose() : setIndex(index + 1))}>
              {last ? t("finish") : t("next")}
            </Button>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
