import { useRef, type KeyboardEvent } from "react";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import type { PresetView } from "../../server/presets.types.ts";

const TAP = "min-h-11 sm:min-h-8";
const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

interface CardProps { preset: PresetView; checked: boolean; tabIndex: number; locked: boolean; onPick: () => void }
/** One preset as a radio: the name, who it is for, and what Claude does, asks and never does. */
function Card({ preset: p, checked, tabIndex, locked, onPick }: CardProps) {
  const off = locked || !!p.disabled;
  return (
    <button type="button" role="radio" aria-checked={checked} aria-disabled={off} tabIndex={tabIndex} data-preset={p.id}
      onClick={() => { if (!off && !checked) onPick(); }}
      className={cn("flex min-h-11 w-full flex-col gap-1.5 rounded-md border p-3 text-left text-sm", FOCUS, checked ? "border-foreground bg-surface-hover" : !off && "cursor-pointer hover:bg-surface-hover")}>
      <span className="flex flex-wrap items-center gap-x-2 font-medium">
        <span className="min-w-0 break-words">{p.name}</span>
        {checked && <span className="inline-flex items-center gap-1 text-xs"><Check aria-hidden className="size-3.5" />Active</span>}
      </span>
      <span className="text-xs text-muted-foreground">{p.bestFor}</span>
      {p.notes && <span className="text-xs break-words text-muted-foreground">{p.notes}</span>}
      <span className="text-xs"><strong className="font-medium">By itself:</strong> {p.itself}</span>
      <span className="text-xs"><strong className="font-medium">Asks:</strong> {p.asks}</span>
      <span className="text-xs"><strong className="font-medium">Never:</strong> {p.never}</span>
      {p.disabled && <span className="text-xs text-tone-warning-fg">Not available: {p.disabled}</span>}
    </button>
  );
}

interface Props {
  presets: readonly PresetView[]; active: string | null; writable: boolean; canApply: boolean; busy: boolean;
  onPick: (p: PresetView) => void; onEdit: (p: PresetView) => void; onDuplicate: (p: PresetView) => void; onDelete: (p: PresetView) => void;
}

/** The presets as one radio group. Arrow keys only move; Space or Enter picks, so passing over a card never applies it. */
export function PresetCards({ presets, active, writable, canApply, busy, onPick, onEdit, onDuplicate, onDelete }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const move = (e: KeyboardEvent) => {
    const step = STEP[e.key];
    const cards = [...(ref.current?.querySelectorAll<HTMLElement>("[role=radio]") ?? [])];
    const i = cards.indexOf(e.target as HTMLElement);
    if (i < 0 || (!step && e.key !== "Home" && e.key !== "End")) return;
    e.preventDefault();
    cards.at(step ? (i + step) % cards.length : e.key === "Home" ? 0 : -1)?.focus();
  };
  const first = presets.find((p) => p.id === active)?.id ?? presets[0]?.id;
  return (
    <div ref={ref} role="radiogroup" aria-label="Permission preset" aria-busy={busy} onKeyDown={move} className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
      {presets.map((p) => (
        <div key={p.id} className="flex min-w-0 flex-col gap-1.5">
          <Card preset={p} checked={p.id === active} tabIndex={p.id === first ? 0 : -1} locked={!writable || !canApply || busy} onPick={() => onPick(p)} />
          {writable && canApply && (
            <div className="flex flex-wrap gap-2">
              {!p.ready && <Button size="sm" variant="outline" className={TAP} disabled={busy} aria-label={`Edit ${p.name}`} onClick={() => onEdit(p)}>Edit</Button>}
              <Button size="sm" variant="ghost" className={TAP} disabled={busy} aria-label={`Duplicate ${p.name}`} onClick={() => onDuplicate(p)}>Duplicate</Button>
              {!p.ready && <Button size="sm" variant="ghost" className={`${TAP} ml-auto text-tone-danger-fg`} disabled={busy} aria-label={`Delete ${p.name}`} onClick={() => onDelete(p)}>Delete</Button>}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
