import type { LucideIcon } from "lucide-react";
import { LayoutGrid, List } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { FILES_SIZES, type FilesSize, type FilesViewMode } from "@/lib/files.view.ts";
import { SELECTED_FILL } from "@/lib/selected.style.ts";

const SEG = `inline-flex h-7 min-w-7 items-center justify-center px-1.5 text-xs max-sm:h-11 max-sm:min-w-11 ${FOCUS}`;
const on = SELECTED_FILL;
const off = "text-muted-foreground hover:bg-accent/60 hover:text-foreground";

/** One segment: a pressed-state button with a tooltip. */
function Segment({ label, pressed, onClick, children }: { label: string; pressed: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <Tooltip content={label} side="bottom">
      <button type="button" aria-label={label} aria-pressed={pressed} onClick={onClick} className={cn(SEG, pressed ? on : off)}>{children}</button>
    </Tooltip>
  );
}

const VIEWS: readonly { id: FilesViewMode; label: string; Icon: LucideIcon }[] = [
  { id: "list", label: "List view", Icon: List }, { id: "grid", label: "Grid view", Icon: LayoutGrid },
];

/** The List / Grid segmented control of the Files header. */
export function ViewToggle({ view, onChange }: { view: FilesViewMode; onChange: (v: FilesViewMode) => void }) {
  return (
    <div role="group" aria-label="Files view" className="inline-flex divide-x overflow-hidden rounded-md border">
      {VIEWS.map(({ id, label, Icon }) => <Segment key={id} label={label} pressed={view === id} onClick={() => onChange(id)}><Icon aria-hidden className="size-3.5" /></Segment>)}
    </div>
  );
}

const SIZE_TEXT: Record<FilesSize, { short: string; label: string }> = {
  small: { short: "S", label: "Small thumbnails" }, medium: { short: "M", label: "Medium thumbnails" }, large: { short: "L", label: "Large thumbnails" },
};

/** The small / medium / large segmented control of the grid. */
export function SizeToggle({ size, onChange }: { size: FilesSize; onChange: (s: FilesSize) => void }) {
  return (
    <div role="group" aria-label="Thumbnail size" className="inline-flex divide-x overflow-hidden rounded-md border">
      {FILES_SIZES.map((s) => <Segment key={s} label={SIZE_TEXT[s].label} pressed={size === s} onClick={() => onChange(s)}>{SIZE_TEXT[s].short}</Segment>)}
    </div>
  );
}
