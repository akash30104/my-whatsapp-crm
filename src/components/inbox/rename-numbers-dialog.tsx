"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

export interface NamedNumber {
  id: string;
  label: string;
  phone?: string | null;
  display_name?: string | null;
}

/** Admins: change the names shown in the inbox's number filter. */
export function RenameNumbersDialog({
  numbers,
  onClose,
  onRenamed,
}: {
  numbers: NamedNumber[];
  onClose: () => void;
  onRenamed: (id: string, label: string) => void;
}) {
  const t = useTranslations("Inbox.renameNumbers");
  const [names, setNames] = useState(() => new Map(numbers.map((n) => [n.id, n.label])));
  const [saving, setSaving] = useState(false);

  const changed = numbers.filter((n) => names.get(n.id)?.trim() !== n.label);
  const hasEmpty = numbers.some((n) => !names.get(n.id)?.trim());

  async function save() {
    setSaving(true);
    try {
      for (const n of changed) {
        const res = await fetch(`/api/wa-web/sessions/${n.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ label: names.get(n.id) }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          toast.error(data.error || t("failed"));
          return;
        }
        onRenamed(n.id, data.session.label);
      }
      toast.success(t("saved"));
      onClose();
    } catch {
      toast.error(t("failed"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
          className="space-y-4"
        >
          <div className="max-h-[50vh] space-y-3 overflow-y-auto p-1">
            {numbers.map((n) => (
              <label key={n.id} className="block space-y-1">
                <span className="text-xs text-muted-foreground">
                  {[n.phone ? `+${n.phone}` : t("notLinked"), n.display_name].filter(Boolean).join(" · ")}
                </span>
                <Input
                  value={names.get(n.id) ?? ""}
                  maxLength={60}
                  disabled={saving}
                  onChange={(e) => setNames(new Map(names).set(n.id, e.target.value))}
                />
              </label>
            ))}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
              {t("cancel")}
            </Button>
            <Button type="submit" disabled={saving || hasEmpty || changed.length === 0}>
              {saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
              {t("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
