import { Bot, CircleAlert, CircleCheck, CirclePause, CircleSlash, LoaderCircle, Pin, TriangleAlert, type LucideIcon } from "lucide-react";
import type { Severity } from "../../host/health.ts";
import type { ManagerRecord } from "../../host/host.types.ts";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { TONE_CLASSES, type ToneKey } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { fmtUsd, plural } from "@/lib/format.ts";
import { projectLabel, TONE_KEY } from "@/lib/managers.list.ts";
import { managerBadge } from "@/lib/managers.model.ts";
import type { RowSummary } from "@/lib/managers.live.ts";

const STATUS_ICON: Record<string, LucideIcon> = {
  working: LoaderCircle, starting: LoaderCircle, needs_you: CircleAlert, idle: CircleCheck, stuck: TriangleAlert,
  suspended: CirclePause, exited: CircleSlash, crashed: TriangleAlert, "crash-loop": TriangleAlert,
};

/** Status of a manager as a tone badge (icon + label, colour is never the only cue). */
export function StatusBadge({ m }: { m: Pick<ManagerRecord, "status" | "exit"> }) {
  const b = managerBadge(m);
  const label = b.label === "needs_you" ? "needs you" : b.label;
  return (
    <span title={b.reason}>
      <ToneBadge tone={TONE_KEY[b.tone]} icon={STATUS_ICON[b.label] ?? Bot}>{label}</ToneBadge>
    </span>
  );
}

const HEALTH_TONE: Record<Severity, { tone: ToneKey; label: string }> = {
  info: { tone: "info", label: "Health notice" }, warn: { tone: "warning", label: "Health warning" }, error: { tone: "danger", label: "Health problem" },
};

/** Health dot: green when healthy, otherwise the worst warning's tone. */
export function HealthDot({ severity }: { severity?: Severity }) {
  const h = severity ? HEALTH_TONE[severity] : { tone: "success" as ToneKey, label: "Healthy" };
  return <span role="img" aria-label={h.label} title={h.label} className={cn("inline-block size-2 rounded-full", TONE_CLASSES[h.tone].dot)} />;
}

/** Project name with a pin icon and the `~`-path under it. */
export function ProjectCell({ m, home }: { m: ManagerRecord; home: string | null }) {
  const p = projectLabel(m.cwd, home);
  return (
    <span className="flex min-w-0 flex-col">
      <span className="flex items-center gap-1.5 font-medium">
        <span className="truncate">{p.name}</span>
        {m.pinned && <Pin aria-label="Pinned" className="size-3.5 shrink-0 text-muted-foreground" />}
      </span>
      <span className="truncate font-mono text-xs text-muted-foreground" title={m.cwd}>{p.path}</span>
    </span>
  );
}

/** "2 workers" for a row; "—" while the first snapshot has not arrived. */
export const workersText = (s: RowSummary | undefined): string => (s ? plural(s.workers, "worker") : "—");
/** Cost of the session so far; "—" until known. */
export const costText = (s: RowSummary | undefined): string => (s ? fmtUsd(s.costUsd) : "—");
