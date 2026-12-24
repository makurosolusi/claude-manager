import { useRef, type KeyboardEvent } from "react";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { byLines, cardText, noteText } from "@/lib/presets.text.ts";
import { SELECTED } from "@/lib/selected.style.ts";
import type { PresetView } from "../../server/presets.types.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    active: "Active", unavailable: "Not available:", group: "Permission preset", edit: "Edit", duplicate: "Duplicate", remove: "Delete",
    editNamed: (name: string) => `Edit ${name}`, duplicateNamed: (name: string) => `Duplicate ${name}`, removeNamed: (name: string) => `Delete ${name}`,
  },
  {
    active: "Aktif", unavailable: "Tidak tersedia:", group: "Preset izin", edit: "Ubah", duplicate: "Gandakan", remove: "Hapus",
    editNamed: (name) => `Ubah ${name}`, duplicateNamed: (name) => `Gandakan ${name}`, removeNamed: (name) => `Hapus ${name}`,
  },
);

const TAP = "min-h-11 sm:min-h-8";
const FOCUS = "focus-ring-inset";
const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

interface CardProps { preset: PresetView; checked: boolean; tabIndex: number; locked: boolean; onPick: () => void }
/** One preset as a radio: the name, who it is for, and what Claude does, asks and never does. */
function Card({ preset: p, checked, tabIndex, locked, onPick }: CardProps) {
  const off = locked || !!p.disabled;
  const t = SAY();
  const say = byLines();
  const text = cardText(p);
  return (
    <button type="button" role="radio" aria-checked={checked} aria-disabled={off} tabIndex={tabIndex} data-preset={p.id}
      onClick={() => { if (!off && !checked) onPick(); }}
      className={cn("flex min-h-11 w-full flex-col gap-1.5 rounded-md border p-3 text-left text-sm", FOCUS, checked ? SELECTED : !off && "cursor-pointer hover:bg-surface-hover")}>
      <span className="flex flex-wrap items-center gap-x-2 font-medium">
        <span className="min-w-0 break-words">{p.name}</span>
        {checked && <span className="inline-flex items-center gap-1 text-xs"><Check aria-hidden className="size-3.5" />{t.active}</span>}
      </span>
      <span className="text-xs text-muted-foreground">{text.bestFor}</span>
      {p.notes && <span className="text-xs break-words text-muted-foreground">{p.notes}</span>}
      <span className="text-xs"><strong className="font-medium">{say.itself}</strong> {text.itself}</span>
      <span className="text-xs"><strong className="font-medium">{say.asks}</strong> {text.asks}</span>
      <span className="text-xs"><strong className="font-medium">{say.never}</strong> {text.never}</span>
      {p.disabled && <span className="text-xs text-tone-warning-fg">{t.unavailable} {noteText(p.disabled)}</span>}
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
  const t = SAY();
  return (
    <div ref={ref} role="radiogroup" aria-label={t.group}aria-busy={busy} onKeyDown={move} className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
      {presets.map((p) => (
        <div key={p.id} className="flex min-w-0 flex-col gap-1.5">
          <Card preset={p} checked={p.id === active} tabIndex={p.id === first ? 0 : -1} locked={!writable || !canApply || busy} onPick={() => onPick(p)} />
          {writable && canApply && (
            <div className="flex flex-wrap gap-2">
              {!p.ready && <Button size="sm" variant="outline" className={TAP} disabled={busy} aria-label={t.editNamed(p.name)} onClick={() => onEdit(p)}>{t.edit}</Button>}
              <Button size="sm" variant="ghost" className={TAP} disabled={busy} aria-label={t.duplicateNamed(p.name)} onClick={() => onDuplicate(p)}>{t.duplicate}</Button>
              {!p.ready && <Button size="sm" variant="ghost" className={`${TAP} ml-auto text-tone-danger-fg`} disabled={busy} aria-label={t.removeNamed(p.name)} onClick={() => onDelete(p)}>{t.remove}</Button>}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
