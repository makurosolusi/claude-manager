import { useEffect, useRef, type MouseEvent } from "react";
import { Eye, EyeOff } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { hide: "Hide", unhide: "Unhide", selection: "Selection", selected: (n: string) => `${n} selected`, clear: "Clear" },
  { hide: "Sembunyikan", unhide: "Tampilkan lagi", selection: "Pilihan", selected: (n) => `${n} dipilih`, clear: "Kosongkan" },
);
const FOCUS = "focus-ring";

/** Row checkbox with an indeterminate state; `onPick(shift)` reports whether Shift was held (range select). `roving` = inside the treegrid, where the row holds focus and Space selects. */
export function SelectBox({ state, label, onPick, roving }: { state: "all" | "some" | "none"; label: string; onPick: (shift: boolean) => void; roving?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = state === "some"; }, [state]);
  // Phones: the label is the 44px target. Its padding is taken back by the margin, so the cell keeps its size.
  return (
    <label onClick={(e) => e.stopPropagation()} className="inline-flex align-middle max-sm:-m-3 max-sm:cursor-pointer max-sm:p-3">
    <input
      ref={ref}
      type="checkbox"
      tabIndex={roving ? -1 : undefined}
      checked={state === "all"}
      aria-checked={state === "some" ? "mixed" : state === "all"}
      aria-label={label}
      // onClick, not onChange: only the click event carries shiftKey. React re-renders `checked` from state.
      onClick={(e: MouseEvent<HTMLInputElement>) => { e.stopPropagation(); onPick(e.shiftKey); }}
      readOnly
      className={cn("size-4 cursor-pointer accent-primary max-sm:size-5", FOCUS)}
    />
    </label>
  );
}

/** Per-row quick Hide / Unhide: shown on row hover or focus, always on touch screens. */
export function RowHideAction({ unhide, name, onClick, roving }: { unhide: boolean; name: string; onClick: () => void; roving?: boolean }) {
  const Icon = unhide ? Eye : EyeOff;
  const label = `${unhide ? SAY().unhide : SAY().hide} ${name}`;
  return (
    <Button
      type="button"
      variant="ghost"
      size={unhide ? "xs" : "icon-xs"}
      tabIndex={roving ? -1 : undefined}
      aria-label={label}
      title={label}
      onClick={(e) => { e.stopPropagation(); onClick(); }}
      className={cn("shrink-0 max-sm:min-h-11 max-sm:min-w-11", !unhide && "opacity-0 focus-visible:opacity-100 pointer-coarse:opacity-100 [tr:focus-within_&]:opacity-100 [tr:hover_&]:opacity-100")}
    >
      <Icon aria-hidden />
      {unhide && SAY().unhide}
    </Button>
  );
}

/** Sticky bar shown while rows are selected: count, the bulk Hide (or Unhide) and Clear. */
export function BulkBar({ count, unhide, onApply, onClear }: { count: number; unhide: boolean; onApply: () => void; onClear: () => void }) {
  if (count === 0) return null;
  const Icon = unhide ? Eye : EyeOff;
  return (
    <div role="region" aria-label={SAY().selection}className="sticky top-12 z-20 flex flex-wrap items-center gap-2 rounded-md border bg-card px-3 py-2 text-sm shadow-sm">
      <span className="font-medium tabular-nums">{SAY().selected(fmtInt(count))}</span>
      <span aria-hidden className="text-muted-foreground">·</span>
      <Button type="button" size="sm" variant="outline" onClick={onApply} className={cn("max-sm:h-11", FOCUS)}>
        <Icon aria-hidden />
        {unhide ? SAY().unhide : SAY().hide}
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={onClear} className={cn("max-sm:h-11", FOCUS)}>{SAY().clear}</Button>
    </div>
  );
}
