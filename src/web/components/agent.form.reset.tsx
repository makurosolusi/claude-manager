import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";

/** "edited" dot (same look as a changed policy cell) plus a Reset button; nothing when the field is at its default. */
export function ResetMark({ edited, label, onReset }: { edited: boolean; label: string; onReset: () => void }) {
  if (!edited) return null;
  return (
    <span className="inline-flex items-center gap-2">
      <span className="inline-flex items-center gap-1 text-[10px] text-muted-foreground"><span aria-hidden className="size-1.5 rounded-full bg-foreground" />edited</span>
      <Button type="button" size="xs" variant="ghost" aria-label={`Reset ${label} to default`} onClick={onReset}><RotateCcw aria-hidden />Reset</Button>
    </span>
  );
}
