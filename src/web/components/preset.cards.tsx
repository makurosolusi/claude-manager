import { useRef, useState, type KeyboardEvent } from "react";
import { Check, ChevronDown, TriangleAlert } from "lucide-react";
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
    details: "Details", detailsNamed: (name: string) => `Details of ${name}`,
  },
  {
    active: "Aktif", unavailable: "Tidak tersedia:", group: "Preset izin", edit: "Ubah", duplicate: "Gandakan", remove: "Hapus",
    editNamed: (name) => `Ubah ${name}`, duplicateNamed: (name) => `Gandakan ${name}`, removeNamed: (name) => `Hapus ${name}`,
    details: "Rincian", detailsNamed: (name) => `Rincian ${name}`,
  },
);

const TAP = "min-h-11 sm:min-h-8";
const FOCUS = "focus-ring-inset";
const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

const isSkip = (p: PresetView) => p.mode === "bypassPermissions";

interface CardProps { preset: PresetView; checked: boolean; open: boolean; tabIndex: number; locked: boolean; onPick: () => void }
/** One preset as a radio: the name and who it is for; what Claude does, asks and never does shows for the picked (or opened) one. */
function Card({ preset: p, checked, open, tabIndex, locked, onPick }: CardProps) {
  const off = locked || !!p.disabled;
  const t = SAY();
  const say = byLines();
  const text = cardText(p);
  return (
    <button type="button" role="radio" aria-checked={checked} aria-disabled={off} tabIndex={tabIndex} data-preset={p.id}
      onClick={() => { if (!off && !checked) onPick(); }}
      className={cn("flex min-h-11 w-full flex-1 flex-col gap-1.5 rounded-md p-3 text-left text-sm", FOCUS, !off && !checked && "cursor-pointer hover:bg-surface-hover")}>
      <span className="flex flex-wrap items-center gap-x-2 font-medium">
        <span className="flex min-w-0 items-center gap-2">
          {isSkip(p) && <TriangleAlert aria-hidden className="size-4 shrink-0 text-tone-danger-fg" />}
          <span className={cn("min-w-0 break-words", isSkip(p) && "text-tone-danger-fg")}>{p.name}</span>
        </span>
        {checked && <span className="inline-flex items-center gap-1 text-xs"><Check aria-hidden className="size-3.5" />{t.active}</span>}
      </span>
      <span className="text-xs text-muted-foreground">{text.bestFor}</span>
      {p.notes && <span className="text-xs break-words text-muted-foreground">{p.notes}</span>}
      {(checked || open) && (
        <>
          <span className="text-xs"><strong className="font-medium">{say.itself}</strong> {text.itself}</span>
          <span className="text-xs"><strong className="font-medium">{say.asks}</strong> {text.asks}</span>
          <span className="text-xs"><strong className="font-medium">{say.never}</strong> {text.never}</span>
        </>
      )}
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
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) => setOpened((was) => { const next = new Set(was); if (!next.delete(id)) next.add(id); return next; });
  // Skip permissions is the default, so it comes first, whatever order the presets were made in.
  const shown = [...presets.filter(isSkip), ...presets.filter((p) => !isSkip(p))];
  const move = (e: KeyboardEvent) => {
    const step = STEP[e.key];
    const cards = [...(ref.current?.querySelectorAll<HTMLElement>("[role=radio]") ?? [])];
    const i = cards.indexOf(e.target as HTMLElement);
    if (i < 0 || (!step && e.key !== "Home" && e.key !== "End")) return;
    e.preventDefault();
    cards.at(step ? (i + step) % cards.length : e.key === "Home" ? 0 : -1)?.focus();
  };
  const first = shown.find((p) => p.id === active)?.id ?? shown[0]?.id;
  const t = SAY();
  return (
    <div ref={ref} role="radiogroup" aria-label={t.group}aria-busy={busy} onKeyDown={move} className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
      {shown.map((p) => (
        <div key={p.id} className={cn("flex min-w-0 flex-col rounded-md bg-foreground/[0.04]", p.id === active && SELECTED)}>
          <Card preset={p} checked={p.id === active} open={opened.has(p.id)} tabIndex={p.id === first ? 0 : -1} locked={!writable || !canApply || busy} onPick={() => onPick(p)} />
          <div className="flex flex-wrap gap-2 px-1 pb-1 empty:hidden">
            {p.id !== active && (
              <Button size="sm" variant="ghost" className={TAP} aria-expanded={opened.has(p.id)} aria-label={t.detailsNamed(p.name)} onClick={() => toggle(p.id)}>
                {t.details}<ChevronDown aria-hidden className={cn("motion-safe:transition-transform", opened.has(p.id) && "rotate-180")} />
              </Button>
            )}
            {writable && canApply && (
              <>
                {!p.ready && <Button size="sm" variant="outline" className={TAP} disabled={busy} aria-label={t.editNamed(p.name)} onClick={() => onEdit(p)}>{t.edit}</Button>}
                <Button size="sm" variant="ghost" className={TAP} disabled={busy} aria-label={t.duplicateNamed(p.name)} onClick={() => onDuplicate(p)}>{t.duplicate}</Button>
                {!p.ready && <Button size="sm" variant="ghost" className={`${TAP} ml-auto text-tone-danger-fg`} disabled={busy} aria-label={t.removeNamed(p.name)} onClick={() => onDelete(p)}>{t.remove}</Button>}
              </>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
