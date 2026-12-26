import { TAP } from "@/components/claude.ui.tsx";
import { Button } from "@/components/ui/button.tsx";
import { VerdictLine } from "@/components/verdict.line.tsx";
import type { BrowserVerdict } from "@/lib/browser.judge.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { takeOver: "Take over", loadFailed: (what: string, why: string) => `Couldn't load ${what}. ${why}`, retry: "Retry" },
  { takeOver: "Ambil alih", loadFailed: (what, why) => `Tidak bisa memuat ${what}. ${why}`, retry: "Coba lagi" },
);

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
export function BrowserVerdictLine({ verdict, onTakeOver }: { verdict: BrowserVerdict; onTakeOver?: (id: string) => void }) {
  const id = verdict.takeOver;
  return (
    <VerdictLine level={verdict.level} title={verdict.title} line={verdict.line}
      action={id && onTakeOver && <Button type="button" size="xs" variant="outline" className={TAP} onClick={() => onTakeOver(id)}>{SAY().takeOver}</Button>} />
  );
}
