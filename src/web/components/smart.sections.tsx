// The shared head and section headings of a smart list (docs/plans/smart-request-cards.md): a share bar, at most a few names with
// counts that filter, the rest under "More", and a heading with its count. It knows nothing of requests or tasks.
import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { TAP, TAP_ROW } from "@/components/card.actions.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES, type ToneKey } from "@/lib/color.tokens.ts";
import { fmtInt } from "@/lib/format.ts";
import { SELECTED } from "@/lib/selected.style.ts";

export interface SmartPart<K extends string> { key: K; label: string; count: number }

const CHIP = cn(TAP, "inline-flex min-h-6 cursor-pointer items-center gap-1 rounded-full border px-2 text-xs");
const chip = (on: boolean) => cn(CHIP, on ? SELECTED : "text-muted-foreground hover:bg-surface-hover", FOCUS);

/** Zero counts are left out, unless that one is pressed. Pressing the pressed one asks for all (null). */
export function SmartHead<K extends string>({ label, shown, more, moreLabel, active, onPick, end }: {
  label: string;
  /** The names always in view, each with the tone of its part of the bar. */
  shown: readonly (SmartPart<K> & { tone: ToneKey })[];
  more: readonly SmartPart<K>[];
  moreLabel: string;
  active: K | null;
  onPick: (key: K | null) => void;
  /** Sits at the end of the names' line; takes its own line only when there is no room. */
  end?: ReactNode;
}) {
  const there = <P extends SmartPart<K>>(parts: readonly P[]) => parts.filter((p) => p.count > 0 || p.key === active);
  const rest = there(more);
  const picked = rest.find((p) => p.key === active);
  const button = (p: SmartPart<K>) => (
    <button key={p.key} type="button" aria-pressed={p.key === active} onClick={() => onPick(p.key === active ? null : p.key)} className={chip(p.key === active)}>
      {p.label} <span className="tabular-nums">{fmtInt(p.count)}</span>
    </button>
  );
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div aria-hidden className="flex h-1 min-w-0 gap-px overflow-hidden rounded-full bg-muted">
        {shown.filter((p) => p.count > 0).map((p) => <span key={p.key} className={TONE_CLASSES[p.tone].dot} style={{ flexGrow: p.count }} />)}
      </div>
      <div className={cn("flex min-w-0 flex-wrap items-center gap-1.5", TAP_ROW)}>
        <div role="group" aria-label={label} className={cn("flex min-w-0 flex-wrap gap-1.5", TAP_ROW)}>
          {there(shown).map(button)}
          {rest.length > 0 && (
            <Popover label={moreLabel} trigger={(p) => <button type="button" {...p} className={chip(!!picked)}>{picked ? `${moreLabel}: ${picked.label}` : moreLabel}</button>}>
              <div role="group" aria-label={moreLabel} className="flex flex-col items-start gap-1.5 p-1">{rest.map(button)}</div>
            </Popover>
          )}
        </div>
        {end && <div className="ml-auto flex">{end}</div>}
      </div>
    </div>
  );
}

/** A section's heading: its name and count, an action for the whole section, and a fold when it can close. */
export function SmartHeading({ title, count, action, fold }: { title: string; count: number; action?: ReactNode; fold?: { open: boolean; controls: string; onToggle: () => void } }) {
  const words = (
    <>
      <span className="font-semibold">{title}</span>
      {count > 0 && <span className="text-muted-foreground tabular-nums"> · {fmtInt(count)}</span>}
    </>
  );
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
      <h3 className="min-w-0 py-1 text-xs break-words">
        {fold ? (
          <button type="button" aria-expanded={fold.open} aria-controls={fold.controls} onClick={fold.onToggle} className={cn(TAP, "flex cursor-pointer items-center gap-1 rounded-md text-left", FOCUS)}>
            <ChevronRight aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground motion-safe:transition-transform", fold.open && "rotate-90")} />
            <span>{words}</span>
          </button>
        ) : words}
      </h3>
      {action}
    </div>
  );
}
