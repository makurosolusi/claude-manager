import { Pencil, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { edited: "edited", reset: "Reset", resetLabel: (what: string) => `Reset ${what} to default` },
  { edited: "diubah", reset: "Atur ulang", resetLabel: (what) => `Kembalikan ke bawaan: ${what}` },
);

/** "edited" with its pencil plus a Reset button; nothing when the field is at its default. */
export function ResetMark({ edited, label, onReset }: { edited: boolean; label: string; onReset: () => void }) {
  if (!edited) return null;
  const t = SAY();
  return (
    <span className="inline-flex items-center gap-2">
      <span className="inline-flex items-center gap-1 text-[10px] text-muted-foreground"><Pencil aria-hidden className="size-3 shrink-0 text-foreground" />{t.edited}</span>
      <Button type="button" size="xs" variant="ghost" aria-label={t.resetLabel(label)} onClick={onReset}><RotateCcw aria-hidden />{t.reset}</Button>
    </span>
  );
}
