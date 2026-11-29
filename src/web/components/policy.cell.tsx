import { Clock } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { TONE_CLASSES, type ToneKey } from "@/lib/color.tokens.ts";
import { overlayLabel, overlayTip } from "@/lib/authority.client.ts";
import { cn } from "@/lib/cn.ts";
import { CAP_PLAIN, DECISION_LABEL } from "@/lib/policy.matrix.ts";
import { DECISIONS } from "../../policy/policy.presets.ts";
import type { Overlay } from "../../policy/policy.overlays.ts";
import type { Capability, Decision, PolicyRow } from "../../server/policy.types.ts";

const DECISION_TONE: Record<Decision, ToneKey> = { allow: "success", ask: "warning", deny: "danger", default: "neutral" };

interface Props {
  row: PolicyRow;
  cap: Capability;
  /** Read-only mode renders a label instead of a select. */
  editable: boolean;
  /** True while a write is running (the select is disabled). */
  busy?: boolean;
  /** The value being saved, shown instead of the stored one until the page refetches. */
  shown?: Decision;
  onChange: (d: Decision) => void;
  /** What the preset gives this cell, for the "changed from preset" hint. */
  preset?: { label: string; decision: Decision };
  /** Why editing is off (source run); replaces the usual title. */
  lockTitle?: string;
  /** The temporary permission on this cell (GET /api/authority), shown as a clock and "until 07:00". */
  overlay?: Overlay;
}

/** One matrix cell: a tone dot plus a native select (Allow on Push/Secrets/Settings is confirmed first), or a plain label in read-only mode. */
export function PolicyCell({ row, cap, editable, busy, shown, onChange, preset, lockTitle, overlay }: Props) {
  const c = row.cells[cap];
  const decision = shown ?? c.decision;
  const edited = c.source === "override";
  const dot = <span aria-hidden className={cn("size-2 shrink-0 rounded-full", TONE_CLASSES[DECISION_TONE[decision]].dot)} />;
  // A temporary permission never lifts a Block, and on an Allow it changes nothing, so it only shows where it decides.
  const lifted = overlay && decision !== "deny" && decision !== "allow" ? overlay : null;
  const title = edited && preset ? `Changed from preset (${preset.label}: ${DECISION_LABEL[preset.decision]})` : edited ? "Changed from preset" : undefined;
  return (
    <span title={lockTitle ?? title} className="inline-flex flex-col items-start gap-0.5">
      <span className="inline-flex items-center gap-1">
        {dot}
        {editable ? (
          <select
            aria-label={`${row.row} ${CAP_PLAIN[cap]}`}
            data-cell={`${row.row}.${cap}`}
            value={decision}
            disabled={busy}
            onChange={(e) => onChange(e.target.value as Decision)}
            className={cn("min-h-11 rounded-md border bg-background px-1.5 py-1 text-xs outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-8", edited && "font-semibold")}
          >
            {DECISIONS.map((d) => <option key={d} value={d}>{DECISION_LABEL[d]}</option>)}
          </select>
        ) : <span className={cn("text-xs", edited && "font-semibold")}>{DECISION_LABEL[decision]}</span>}
        {edited && <span aria-hidden className="size-1.5 rounded-full bg-foreground" />}
        {edited && <span className="sr-only">Edited</span>}
      </span>
      {lifted && (
        <Tooltip focusable className="outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring" content={overlayTip(lifted)}>
          <span className="inline-flex items-center gap-0.5 text-[11px] whitespace-nowrap text-tone-success-fg">
            <Clock aria-hidden className="size-3" />{overlayLabel(lifted)}
          </span>
        </Tooltip>
      )}
    </span>
  );
}
