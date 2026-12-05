import type { DiskFree, Pressure, SystemView } from "../../server/machine.types.ts";
import { Panel } from "@/components/panel.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { UI_ICON } from "@/lib/icon.map.ts";
import { fmtBytes, pctOf } from "@/lib/machine.ts";

const PRESSURE: Record<Pressure, { label: string; tone: ToneKey }> = {
  normal: { label: "Normal", tone: "success" },
  warning: { label: "Warning", tone: "warning" },
  critical: { label: "Critical", tone: "danger" },
  unknown: { label: "Unknown", tone: "neutral" },
};
const ROOT_LABEL = { home: "home", claude: "Claude", "claude-manager": "claude-manager", temp: "temp" } as const;
/** From this used share a volume bar turns warning, then danger. */
const WARN_USED_PCT = 85;
const DANGER_USED_PCT = 95;
const FILL: Record<ToneKey, string> = { success: "bg-tone-success", warning: "bg-tone-warning", danger: "bg-tone-danger", info: "bg-tone-info", neutral: "bg-tone-neutral" };
/** Threshold tone of a used share: ok, warning from 85 %, danger from 95 %. */
export const usedTone = (pct: number): ToneKey => (pct >= DANGER_USED_PCT ? "danger" : pct >= WARN_USED_PCT ? "warning" : "success");

/** Horizontal meter; `pct` is the filled share. */
export function Bar({ pct, label, tone = FILL.success }: { pct: number; label: string; tone?: string }) {
  return (
    <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} className="h-2 w-full overflow-hidden rounded-full bg-muted">
      <div className={`h-full ${tone}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

function DiskRow({ d }: { d: DiskFree }) {
  const used = pctOf(d.totalBytes - d.freeBytes, d.totalBytes);
  const tone = FILL[usedTone(used)];
  return (
    <li className="flex flex-col gap-1">
      <div className="flex flex-wrap justify-between gap-x-3 text-xs">
        <span><span className="font-mono">{d.mount}</span> <span className="text-muted-foreground">({d.roots.map((r) => ROOT_LABEL[r]).join(", ")})</span></span>
        <span className="tabular-nums text-muted-foreground">{fmtBytes(d.freeBytes)} free of {fmtBytes(d.totalBytes)}</span>
      </div>
      <Bar pct={used} label={`Disk used ${d.mount}`} tone={tone} />
    </li>
  );
}

/** "Now" card: RAM and pressure, swap, load against cores, and one free-space bar per volume. Hook-free. */
export function SystemPanel({ sys }: { sys: SystemView }) {
  const { mem } = sys;
  const avail = mem.availableBytes; // null = the OS reading failed: show "—", never a made-up 0 B or a full bar
  const used = avail === null ? null : pctOf(mem.totalBytes - avail, mem.totalBytes);
  const p = PRESSURE[mem.pressure];
  return (
    <Panel title="Now" action={<ToneBadge tone={p.tone} icon={UI_ICON.time}>{`Memory pressure: ${p.label}`}</ToneBadge>}>
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap justify-between gap-x-3 text-xs">
          <span>RAM</span>
          <span className="tabular-nums text-muted-foreground">{avail === null ? "—" : fmtBytes(avail)} available of {fmtBytes(mem.totalBytes)}</span>
        </div>
        {used !== null && <Bar pct={used} label="RAM used" tone={FILL[mem.pressure === "unknown" ? "neutral" : p.tone]} />}
      </div>
      <dl className="grid grid-cols-1 gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
        <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Swap</dt><dd className="tabular-nums">{mem.swapUsedBytes === null || mem.swapTotalBytes === null ? "—" : `${fmtBytes(mem.swapUsedBytes)} of ${fmtBytes(mem.swapTotalBytes)}`}</dd></div>
        <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Load 1/5/15 · {sys.cpus} cores</dt><dd className="tabular-nums">{sys.load.map((l) => l.toFixed(2)).join(" / ")}</dd></div>
      </dl>
      <ul className="flex flex-col gap-3" aria-label="Free disk space">{sys.disks.map((d) => <DiskRow key={d.mount} d={d} />)}</ul>
      {sys.errors.length > 0 && <p className="text-xs text-muted-foreground">Some readings are missing: {sys.errors.join("; ")}</p>}
    </Panel>
  );
}
