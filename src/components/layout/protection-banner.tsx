"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { ShieldAlert } from "lucide-react";
import { createClient } from "@/lib/supabase/client";

/** Shown on every page while campaigns are paused, so an admin notices. */
export function ProtectionBanner() {
  const t = useTranslations("Protection");
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    let stopped = false;
    const check = async () => {
      // RLS limits this to the member's own account.
      const { data } = await createClient().from("messaging_protection").select("paused").maybeSingle();
      if (!stopped) setPaused(data?.paused === true);
    };
    void check();
    const timer = setInterval(() => void check(), 60000);
    window.addEventListener("protection-changed", check);
    return () => {
      stopped = true;
      clearInterval(timer);
      window.removeEventListener("protection-changed", check);
    };
  }, []);

  if (!paused) return null;
  return (
    <div role="alert" className="flex items-center gap-2 border-b border-orange-500/40 bg-orange-500/10 px-4 py-2 text-sm text-foreground">
      <ShieldAlert className="h-4 w-4 shrink-0 text-orange-500" />
      <span className="flex-1">{t("banner")}</span>
      <Link href="/protection" className="font-medium underline">
        {t("review")}
      </Link>
    </div>
  );
}
