import type { ReactNode } from "react";
import { CircleAlert } from "lucide-react";
import { cn } from "@/lib/cn.ts";

/** Text input look of the job form: 44px on phones, 36px from `sm`. */
export const INPUT = "min-h-11 w-full rounded-md border border-input bg-transparent px-3 py-2 text-base outline-hidden focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-tone-danger-border sm:min-h-9 sm:text-sm dark:bg-input/30";

/** Ids of a field's label, hint and error, so inputs can point `aria-describedby` at them. */
export const fieldIds = (id: string) => ({ hint: `${id}-hint`, error: `${id}-error` });

/** Label, control, then the error (or the hint when there is none). */
export function Field({ id, label, hint, error, aside, children }: { id: string; label: ReactNode; hint?: ReactNode; error?: string; aside?: ReactNode; children: ReactNode }) {
  const ids = fieldIds(id);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2"><label htmlFor={id} className="text-sm font-medium">{label}</label>{aside}</div>
      {children}
      {error ? <p id={ids.error} className="flex items-start gap-1.5 text-xs text-tone-danger-fg"><CircleAlert aria-hidden className="mt-px size-3.5 shrink-0" />{error}</p>
        : hint && <p id={ids.hint} className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** One numbered section of the sheet: "1 What", "2 When", "3 Limits". */
export function Section({ n, title, id, children, className }: { n: number; title: string; id: string; children: ReactNode; className?: string }) {
  return (
    <section aria-labelledby={id} className={cn("flex flex-col gap-4 px-4 py-5 sm:px-6", className)}>
      <h3 id={id} className="flex items-center gap-2 text-sm font-semibold">
        <span aria-hidden className="inline-flex size-5 items-center justify-center rounded-full bg-muted text-[11px] tabular-nums text-muted-foreground">{n}</span>{title}
      </h3>
      {children}
    </section>
  );
}
