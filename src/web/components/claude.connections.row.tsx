import { useState, type DragEvent } from "react";
import { ArrowDown, ArrowUp, GripVertical, Pause } from "lucide-react";
import type { ConnEntryView } from "../../claude/connections.types.ts";
import { FieldHint } from "@/components/field.hint.tsx";
import { TAP } from "@/components/claude.ui.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { centralText, deadHelp, expiryText, hostOf, HELP, lastCallText, LAST_ACTIVE_NOTE, quotaText, stateChip, usedByText } from "@/lib/claude.connection.ts";

/** Drag state the card owns: which row is dragged and which edge of which row it is over. */
export interface RowDrag {
  dragging: string | null;
  over: { id: string; edge: "before" | "after" } | null;
  onStart: (e: DragEvent, id: string) => void;
  onOver: (e: DragEvent, id: string) => void;
  onDrop: (e: DragEvent, id: string) => void;
  onEnd: () => void;
}

/** Per-entry facts the view adds (vision cap, estimated price); absent = unknown (e.g. an older server or a fixture). */
export interface ConnRowFacts {
  vision?: boolean | null;
  price?: { input: number; output: number } | null;
}

const usd = (n: number): string => `$${n.toFixed(2).replace(/\.?0+$/, "")}`;
/** "≈ $X / $Y per 1M tokens (estimate)": input and output USD per 1M tokens. */
export const priceText = (p: { input: number; output: number }): string => `≈ ${usd(p.input)} / ${usd(p.output)} per 1M tokens (estimate)`;

/** Dims a paused row's quiet parts. Muted text at 85% stays above 4.5:1 on the paused background in both themes (4.68 light, 5.51 dark). */
const PAUSED_DIM = "opacity-85";

interface Props {
  e: ConnEntryView & ConnRowFacts; usedByKnown: boolean; index: number; count: number; active: boolean; manual: boolean; preferred: boolean; canWrite: boolean; busy: boolean;
  drag: RowDrag; testNote: { ok: boolean; text: string } | null;
  onMove: (by: -1 | 1) => void; onPrefer: () => void; onEdit: () => void; onRemove: () => void; onTest: () => void; onSwitch: () => void;
  onPause: () => void;
  /** The only entry not paused: it can't be paused, nor removed while paused ones remain. */
  lastActive: boolean;
  /** Merge (keep the original) or Replace (keep this row) for a duplicate; unset = not offered. */
  onDedupe?: (how: "merge" | "replace") => void;
  /** "Same account as ...: not a backup." on the first entry of a group sharing a fingerprint. */
  sameNote?: string | null;
}

/** One connection of the list: name, host, state chip, expiry, who uses it, and its actions (no token fingerprint, no unknown quota). */
export function ConnectionRow({ e, usedByKnown, index, count, active, manual, preferred, canWrite, busy, drag, testNote, onMove, onPrefer, onEdit, onRemove, onTest, onSwitch, onPause, lastActive, onDedupe, sameNote }: Props) {
  const chip = stateChip(e, active);
  const expiry = expiryText(e);
  const quota = quotaText(e);
  const central = centralText(e);
  const edge = drag.over?.id === e.id && drag.dragging !== e.id ? drag.over.edge : null;
  const [focused, setFocused] = useState(false);
  const off = busy || !canWrite;
  const paused = Boolean(e.paused);
  const pauseButton = (count > 1 || paused) && <Button size="xs" variant={paused ? "default" : "outline"} disabled={off || lastActive} aria-label={`${paused ? "Resume" : "Pause"} ${e.name}`} className={TAP} onClick={onPause}>{paused ? "Resume" : "Pause"}</Button>;
  const meta = (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
        <span>{e.kind === "login" ? "Claude login" : hostOf(e.baseUrl)}</span>
        {expiry && <span className={expiry.warn && !paused ? "text-tone-warning-fg" : undefined}>{expiry.warn && "! "}{expiry.text}</span>}
      </div>
      {e.models && Object.keys(e.models).length > 0 && (
        <p className="break-all text-xs text-muted-foreground">Models: {(["opus", "sonnet", "haiku"] as const).map((t) => `${t} → ${e.models?.[t] ?? "same name"}`).join(" · ")}</p>
      )}
      {quota && <p className="text-xs text-muted-foreground">{quota}</p>}
      {central && <p className="text-xs text-muted-foreground">{central}</p>}
      {e.price && <p className="text-xs text-muted-foreground">{priceText(e.price)}</p>}
      <p className="text-xs text-muted-foreground">Used by: {usedByText(e, usedByKnown)} · {lastCallText(e)}</p>
    </>
  );
  return (
    <li
      draggable={canWrite && !busy} onDragStart={(ev) => drag.onStart(ev, e.id)} onDragOver={(ev) => drag.onOver(ev, e.id)} onDrop={(ev) => drag.onDrop(ev, e.id)} onDragEnd={drag.onEnd}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      className={cn("relative flex flex-col gap-1.5 px-3 py-2.5", paused && "bg-muted/70", drag.dragging === e.id && "opacity-50", focused && (paused ? "bg-muted" : "bg-muted/30"))}
    >
      {edge && <span aria-hidden className={cn("pointer-events-none absolute inset-x-1 z-10 h-0.5 rounded-full bg-primary", edge === "before" ? "-top-px" : "-bottom-px")} />}
      <div className="flex flex-wrap items-center gap-2">
        {canWrite && <GripVertical aria-hidden className={cn("size-4 flex-none cursor-grab text-muted-foreground", paused && PAUSED_DIM)} />}
        <span className={cn("min-w-0 break-words font-medium", paused && "text-muted-foreground")}>{e.name}</span>
        <ToneBadge tone={chip.tone} icon={paused ? Pause : undefined}>{chip.text}</ToneBadge>
        <FieldHint label="connection states" text={HELP.state} />
        {e.api === "openai" && <ToneBadge tone={paused ? "neutral" : "info"}>OpenAI</ToneBadge>}
        {e.vision === true && <ToneBadge tone={paused ? "neutral" : "info"}>Reads images</ToneBadge>}
        {e.vision === false && <ToneBadge tone={paused ? "neutral" : "danger"}>No images</ToneBadge>}
        {manual && preferred && <ToneBadge tone={paused ? "neutral" : "info"}>Preferred</ToneBadge>}
        <span className={cn("ml-auto flex items-center gap-1", paused && "text-muted-foreground")}>
          {canWrite && (
            <>
              <Button size="xs" variant="ghost" disabled={off || index === 0} aria-label={`Move ${e.name} up`} className={`${TAP} max-sm:w-11`} onClick={() => onMove(-1)}><ArrowUp aria-hidden className="size-4" /></Button>
              <Button size="xs" variant="ghost" disabled={off || index === count - 1} aria-label={`Move ${e.name} down`} className={`${TAP} max-sm:w-11`} onClick={() => onMove(1)}><ArrowDown aria-hidden className="size-4" /></Button>
            </>
          )}
        </span>
      </div>
      {paused ? <div className={cn("flex flex-col gap-1.5", PAUSED_DIM)}>{meta}</div> : meta}
      {sameNote && <p role="note" className="text-xs text-tone-warning-fg">{sameNote}</p>}
      {e.duplicateOf && (
        <p role="note" className="flex flex-wrap items-center gap-2 text-xs text-tone-warning-fg">
          <span>Duplicate of {e.duplicateOf.name}: the same {e.kind === "login" ? "Claude login" : "token"}. Keep one.</span>
          {canWrite && onDedupe && (
            <>
              <Button size="xs" variant="outline" disabled={off} className={TAP} onClick={() => onDedupe("merge")}>Merge into {e.duplicateOf.name}</Button>
              <Button size="xs" variant="outline" disabled={off} className={TAP} onClick={() => onDedupe("replace")}>Replace {e.duplicateOf.name}</Button>
            </>
          )}
        </p>
      )}
      {e.health.status === "dead" && <p role="note" className={cn("text-xs", paused ? "text-muted-foreground" : "text-tone-danger-fg")}>{deadHelp(e)}</p>}
      {testNote && <p role={testNote.ok ? "status" : "alert"} className={cn("text-xs", testNote.ok ? "text-tone-success-fg" : "text-tone-danger-fg")}>{testNote.text}</p>}
      {canWrite && (
        <div className="flex flex-wrap gap-1.5">
          {paused && pauseButton}
          {manual && !preferred && !paused && <Button size="xs" variant="outline" disabled={off} className={TAP} onClick={onPrefer}>Prefer</Button>}
          {!active && e.health.status !== "dead" && <Button size="xs" variant="outline" disabled={off} className={TAP} onClick={onSwitch}>Switch now</Button>}
          {e.kind === "token" && <Button size="xs" variant="outline" disabled={off} className={TAP} onClick={onTest}>{e.health.status === "exhausted" ? "Recheck" : "Test"}</Button>}
          {!paused && pauseButton}
          <Button size="xs" variant="outline" disabled={off} className={TAP} onClick={onEdit}>{e.kind === "token" ? "Replace token" : "Edit"}</Button>
          <Button size="xs" variant="outline" disabled={off || (lastActive && count > 1)} className={TAP} onClick={onRemove}>Remove</Button>
        </div>
      )}
      {canWrite && lastActive && count > 1 && <p className="text-xs text-muted-foreground">{LAST_ACTIVE_NOTE}</p>}
    </li>
  );
}
