import type { ReactNode } from "react";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { PROMPT_MAX, PROMPT_WARN_RATIO } from "@/lib/agent.form.ts";
import { cn } from "@/lib/cn.ts";

export const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
/** Text control look shared by textarea (Input covers `<input>`). */
export const CONTROL = "w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-xs outline-hidden placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive disabled:opacity-50 dark:bg-input/30";
/** `aria-describedby` value for a field built with `Hint`/`ErrorText`. */
export const describe = (id: string, error?: string): string => (error ? `${id}-hint ${id}-err` : `${id}-hint`);

export const Hint = ({ id, children }: { id: string; children: ReactNode }) => <p id={`${id}-hint`} className="text-xs text-muted-foreground">{children}</p>;
export const ErrorText = ({ id, error }: { id: string; error?: string }) =>
  error ? <p id={`${id}-err`} className={cn("text-xs", TONE_CLASSES.danger.text)}>{error}</p> : null;

/** `n / max` counter; warning tone from `warn`, danger above max. */
export function Counter({ n, max, warn = max }: { n: number; max: number; warn?: number }) {
  const tone = n > max ? TONE_CLASSES.danger.text : n >= warn ? TONE_CLASSES.warning.text : "text-muted-foreground";
  return <span className={cn("font-mono text-xs tabular-nums", tone)}>{n.toLocaleString("en-US")} / {max.toLocaleString("en-US")}</span>;
}
export const PROMPT_WARN_AT = PROMPT_MAX * PROMPT_WARN_RATIO;

/** Label + control + hint/error wrapper; the control gets `id` and `describe(id, error)` from the caller. */
export function Field({ id, label, hint, error, counter, children }: { id: string; label: string; hint?: ReactNode; error?: string; counter?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="text-sm font-medium">{label}</label>
        {counter}
      </div>
      {children}
      {hint && <Hint id={id}>{hint}</Hint>}
      <ErrorText id={id} error={error} />
    </div>
  );
}

/** Fieldset with a legend, optional action (e.g. a Reset mark), hint and an error line (ids derive from `id`). */
export function Group({ id, legend, hint, error, action, children }: { id: string; legend: string; hint?: ReactNode; error?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <fieldset aria-describedby={describe(id, error)} className="flex min-w-0 flex-col gap-3 rounded-lg border p-4">
      <legend className="px-1 text-sm font-medium">{legend}</legend>
      {action && <div className="-mt-2 flex justify-end">{action}</div>}
      {hint && <Hint id={id}>{hint}</Hint>}
      {children}
      <ErrorText id={id} error={error} />
    </fieldset>
  );
}
