import { TriangleAlert } from "lucide-react";
import type { Warning } from "../../host/health.ts";
import { Button } from "@/components/ui/button.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { sayWarning } from "@/lib/host.say.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ warnings: "Host warnings", dismiss: "Dismiss" }, { warnings: "Peringatan layanan latar aplikasi", dismiss: "Tutup" });

interface Props {
  warnings: readonly Warning[];
  /** Omitted or false (read-only dashboard): the message shows without a Dismiss button. */
  canWrite: boolean;
  onDismiss?: (code: string) => void;
}

/** Host-level warnings (corrupt state file, leftover processes) above the list; each can be dismissed. */
export function HostHealthStrip({ warnings, canWrite, onDismiss }: Props) {
  if (warnings.length === 0) return null;
  return (
    <ul aria-label={SAY().warnings}className="flex flex-col gap-1.5">
      {warnings.map((w) => (
        <li key={w.code} className={cn("flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border px-3 py-1.5 text-sm", TONE_CLASSES.warning.badge)}>
          <TriangleAlert aria-hidden className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 break-words">{sayWarning(w).text}</span>
          {canWrite && onDismiss && <Button size="sm" variant="outline" onClick={() => onDismiss(w.code)} className="max-sm:min-h-11">{SAY().dismiss}</Button>}
        </li>
      ))}
    </ul>
  );
}
