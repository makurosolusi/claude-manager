import { useId, type ReactNode } from "react";

/** A titled settings card on the budget page. */
export function Panel({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-3 rounded-lg border bg-card p-4">
      <div className="flex flex-col gap-0.5">
        <h2 id={id} className="text-sm font-semibold">{title}</h2>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

/** Row class for a labelled checkbox or select, 44px tall on phones. */
export const FIELD_ROW = "flex min-h-11 items-center gap-2 text-sm sm:min-h-9";
/** Label row of a checkbox: the whole row is the 44px tap target. */
export const CHECK_ROW = "flex min-h-11 cursor-pointer items-center gap-2 text-sm";
/** Checkbox with a visible keyboard focus ring. */
export const CHECK_BOX = "size-4 outline-hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring";
/** Native select, styled like the shared input. */
export const SELECT =
  "h-11 min-w-0 rounded-md border border-input bg-background px-3 text-sm outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-60 sm:h-9";
