// The shared head and section headings of a smart list (docs/plans/smart-request-cards.md): a share bar, at most a few names with
// counts that filter, the rest under "More", and a heading with its count. It knows nothing of requests or tasks.
import type { ReactNode } from "react";
import { Check, ChevronRight, type LucideIcon } from "lucide-react";
import { TAP, TAP_ROW } from "@/components/card.actions.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES, type ToneKey } from "@/lib/color.tokens.ts";
import { fmtInt } from "@/lib/format.ts";
import { SELECTED } from "@/lib/selected.style.ts";

export interface SmartPart<K extends string> { key: K; label: string; count: number }

interface Look { tone: ToneKey; Icon: LucideIcon }

const CHIP = cn(TAP, "inline-flex min-h-6 cursor-pointer items-center gap-1 rounded-full px-2 text-xs");
const chip = (on: boolean) => cn(CHIP, on ? SELECTED : "bg-foreground/[0.04] text-muted-foreground hover:bg-surface-hover", FOCUS);
/** The head's touch areas reach over the bar above and the gap below, so the list starts close under it. */
const NO_ROOM = "max-sm:py-0 pointer-coarse:py-0";

/** One of a few ways to show the list, the current one always marked. */
export interface SmartChoice<V extends string> { label: string; value: V; options: readonly { value: V; label: string }[]; onPick: (value: V) => void }

/**
 * Zero counts are left out, unless that one is pressed. Pressing the pressed one asks for all (null). `choice` is a switch at the end of
 * the line from 40rem and a group under "More" below that; the one not in use is `display: none`, so it is read once.
 */
export function SmartHead<K extends string, V extends string = string>({ label, shown, more, moreLabel, active, onPick, choice }: {
  label: string;
  /** The names always in view, each with the tone and icon of its part of the bar: the chips are the legend. */
  shown: readonly (SmartPart<K> & Look & { /** A chip only: the bar leaves it out. */ noBar?: boolean })[];
  more: readonly SmartPart<K>[];
  moreLabel: string;
  active: K | null;
  onPick: (key: K | null) => void;
  choice?: SmartChoice<V>;
}) {
  const there = <P extends SmartPart<K>>(parts: readonly P[]) => parts.filter((p) => p.count > 0 || p.key === active);
  const rest = there(more);
  const picked = rest.find((p) => p.key === active);
  const button = (p: SmartPart<K> & Partial<Look>) => (
    <button key={p.key} type="button" aria-pressed={p.key === active} onClick={() => onPick(p.key === active ? null : p.key)} className={chip(p.key === active)}>
      {p.Icon && p.tone && <p.Icon aria-hidden className={cn("size-3 shrink-0", TONE_CLASSES[p.tone].text)} />}
      {p.label} <span className="tabular-nums">{fmtInt(p.count)}</span>
    </button>
  );
  const segments = shown.filter((p) => p.count > 0 && !p.noBar);
  return (
    <div className="@container flex min-w-0 flex-col gap-1.5">
      {/* One segment compares nothing and reads as a stray thick line. */}
      {segments.length > 1 && (
        <div aria-hidden className="flex h-1 min-w-0 gap-px overflow-hidden rounded-full bg-muted">
          {segments.map((p) => <span key={p.key} className={TONE_CLASSES[p.tone].dot} style={{ flexGrow: p.count }} />)}
        </div>
      )}
      <div className={cn("flex min-w-0 flex-wrap items-center gap-1.5", TAP_ROW, NO_ROOM)}>
        <div role="group" aria-label={label} className={cn("flex min-w-0 flex-wrap gap-1.5", TAP_ROW, NO_ROOM)}>
          {there(shown).map(button)}
          {(rest.length > 0 || choice) && (
            <Popover label={moreLabel} trigger={(p) => <button type="button" {...p} className={cn(chip(!!picked), rest.length === 0 && "@[40rem]:hidden")}>{picked ? `${moreLabel}: ${picked.label}` : moreLabel}</button>}>
              {rest.length > 0 && <div role="group" aria-label={moreLabel} className="flex flex-col items-start gap-1.5 p-1">{rest.map(button)}</div>}
              {choice && (
                <div role="menu" aria-label={choice.label} className={cn("flex flex-col py-1 @[40rem]:hidden", rest.length > 0 && "border-t")}>
                  <span aria-hidden className="px-2 py-1 text-xs font-semibold text-muted-foreground">{choice.label}</span>
                  {choice.options.map((o) => (
                    <button key={o.value} type="button" role="menuitemradio" aria-checked={o.value === choice.value} onClick={() => choice.onPick(o.value)} className={cn("flex min-h-8 cursor-pointer items-center gap-2 px-2 text-left text-xs hover:bg-surface-hover max-sm:min-h-11 pointer-coarse:min-h-11", FOCUS)}>
                      <Check aria-hidden className={cn("size-3.5 shrink-0", o.value !== choice.value && "invisible")} />{o.label}
                    </button>
                  ))}
                </div>
              )}
            </Popover>
          )}
        </div>
        {choice && (
          <div role="group" aria-label={choice.label} className="ml-auto hidden gap-1 @[40rem]:flex">
            {choice.options.map((o) => (
              <button key={o.value} type="button" aria-pressed={o.value === choice.value} onClick={() => choice.onPick(o.value)} className={cn(TAP, "min-h-6 cursor-pointer rounded-md px-2 text-xs", o.value === choice.value ? SELECTED : "bg-foreground/[0.04] text-muted-foreground hover:bg-surface-hover", FOCUS)}>{o.label}</button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** A section's heading: its name and count, an action for the whole section, and a fold when it can close. */
export function SmartHeading({ title, count, counted, action, fold }: { title: string; count: number; /** Said in place of the number, ready worded. */ counted?: string; action?: ReactNode; fold?: { open: boolean; controls: string; onToggle: () => void } }) {
  const words = (
    <>
      <span className="font-semibold">{title}</span>
      {count > 0 && <span className="text-muted-foreground tabular-nums"> · {counted || fmtInt(count)}</span>}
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
