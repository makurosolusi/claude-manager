import { CircleCheck, CircleDashed, TriangleAlert } from "lucide-react";
import { TAP } from "@/components/claude.ui.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { BrowserVerdict } from "@/lib/browser.judge.ts";
import { cn } from "@/lib/cn.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { takeOver: "Take over", loadFailed: (what: string, why: string) => `Couldn't load ${what}. ${why}`, retry: "Retry" },
  { takeOver: "Ambil alih", loadFailed: (what, why) => `Tidak bisa memuat ${what}. ${why}`, retry: "Coba lagi" },
);
const ICON = { good: CircleCheck, warn: TriangleAlert, unknown: CircleDashed };

/** A load failure with its reason and a Retry. */
export function LoadError({ what, message, onRetry }: { what: string; message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-danger-fg">
      <span className="min-w-0 break-words">{SAY().loadFailed(what, message)}</span>
      <Button size="sm" variant="outline" className="max-sm:min-h-11" onClick={onRetry}>{SAY().retry}</Button>
    </div>
  );
}

/** The line under the page title: what is going on, and Take over when an agent waits. */
export function VerdictLine({ verdict, onTakeOver }: { verdict: BrowserVerdict; onTakeOver?: (id: string) => void }) {
  const Icon = ICON[verdict.level];
  const id = verdict.takeOver;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <span className="flex min-w-0 items-start gap-2">
        <Icon aria-hidden className={cn("mt-0.5 size-3.5 shrink-0", verdict.level === "warn" && "text-tone-warning-fg", verdict.level === "good" && "text-tone-success-fg")} />
        <span className="min-w-0 break-words">
          <span className={cn(verdict.level === "warn" && "font-medium text-tone-warning-fg")}>{verdict.title}</span>
          {/* A no-break space ties each dot to the piece before it, so no line starts with one. */}
          {verdict.line && verdict.line.split(" · ").map((piece) => ` · ${piece}`).join("")}
        </span>
      </span>
      {id && onTakeOver && <Button type="button" size="xs" variant="outline" className={TAP} onClick={() => onTakeOver(id)}>{SAY().takeOver}</Button>}
    </span>
  );
}
