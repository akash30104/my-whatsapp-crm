"use client";

import { useState, type KeyboardEvent, type PointerEvent } from "react";
import { useTranslations } from "next-intl";

import { Input } from "@/components/ui/input";
import { hexToHsv, hsvToHex, parseHex, wheelToHueSat, type Hsv } from "@/lib/color";

const SIZE = 200;

/** Colour wheel (hue around, saturation outwards) + brightness + hex code. */
export function ColorWheel({
  value,
  onChange,
}: {
  value: string;
  onChange: (hex: string) => void;
}) {
  const t = useTranslations("Settings.appearance");
  // Grey and black have no hue of their own, so remember the picked point
  // for as long as it still stands for `value`.
  const [picked, setPicked] = useState<Hsv | null>(null);
  const hsv = picked && hsvToHex(picked) === value ? picked : hexToHsv(value);
  const [typing, setTyping] = useState<string | null>(null);

  function pick(next: Hsv) {
    setPicked(next);
    onChange(hsvToHex(next));
  }

  function pickAt(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const point = wheelToHueSat(
      e.clientX - box.left - box.width / 2,
      e.clientY - box.top - box.height / 2,
      box.width / 2,
    );
    // From black every point looks the same, so start at full brightness.
    pick({ ...point, v: hsv.v < 0.05 ? 1 : hsv.v });
  }

  function onKeyDown(e: KeyboardEvent) {
    const steps: Record<string, Partial<Hsv>> = {
      ArrowRight: { h: (hsv.h + 5) % 360 },
      ArrowLeft: { h: (hsv.h + 355) % 360 },
      ArrowUp: { s: Math.min(1, hsv.s + 0.05) },
      ArrowDown: { s: Math.max(0, hsv.s - 0.05) },
    };
    if (!steps[e.key]) return;
    e.preventDefault();
    pick({ ...hsv, ...steps[e.key] });
  }

  const angle = (hsv.h * Math.PI) / 180;
  const full = hsvToHex({ ...hsv, v: 1 });

  return (
    <div data-tour="color-wheel" className="flex flex-col items-center gap-6 rounded-lg border border-border bg-card p-5 sm:flex-row">
      <div
        role="slider"
        tabIndex={0}
        aria-label={t("wheelLabel")}
        aria-valuemin={0}
        aria-valuemax={360}
        aria-valuenow={Math.round(hsv.h)}
        aria-valuetext={value}
        onKeyDown={onKeyDown}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          pickAt(e);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) pickAt(e);
        }}
        className="relative shrink-0 cursor-crosshair touch-none rounded-full outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        style={{
          width: SIZE,
          height: SIZE,
          background:
            `linear-gradient(rgb(0 0 0 / ${1 - hsv.v}) 0 0), ` +
            "radial-gradient(closest-side, #fff, transparent), " +
            "conic-gradient(#f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)",
        }}
      >
        <span
          aria-hidden
          className="pointer-events-none absolute size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgb(0_0_0/0.5)]"
          style={{
            left: `${50 + 50 * hsv.s * Math.sin(angle)}%`,
            top: `${50 - 50 * hsv.s * Math.cos(angle)}%`,
            background: value,
          }}
        />
      </div>

      <div className="w-full min-w-0 flex-1 space-y-4">
        <label className="block space-y-2 text-sm text-foreground">
          <span>{t("brightness")}</span>
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(hsv.v * 100)}
            onChange={(e) => pick({ ...hsv, v: Number(e.target.value) / 100 })}
            className="h-3 w-full cursor-pointer appearance-none rounded-full"
            style={{ background: `linear-gradient(to right, #000, ${full})`, accentColor: value }}
          />
        </label>
        <label className="block space-y-2 text-sm text-foreground">
          <span>{t("colorCode")}</span>
          <span className="flex items-center gap-2">
            <span
              aria-hidden
              className="size-8 shrink-0 rounded-md border border-border"
              style={{ background: value }}
            />
            <Input
              value={typing ?? value.toUpperCase()}
              maxLength={7}
              spellCheck={false}
              className="w-32 font-mono"
              onChange={(e) => {
                setTyping(e.target.value);
                const hex = parseHex(e.target.value);
                // Wait for all six digits: "#ff8" is also valid on its own.
                if (hex && e.target.value.replace("#", "").trim().length === 6) onChange(hex);
              }}
              onBlur={() => {
                const hex = typing === null ? null : parseHex(typing);
                if (hex) onChange(hex);
                setTyping(null);
              }}
            />
          </span>
        </label>
        <p className="text-xs text-muted-foreground">{t("wheelHint")}</p>
      </div>
    </div>
  );
}
