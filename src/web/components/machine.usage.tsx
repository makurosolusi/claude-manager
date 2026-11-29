import type { CleanupId, ProjectUsage, UsageView } from "../../server/machine.types.ts";
import { CopyButton } from "@/components/agent.copy.tsx";
import { Scroll, TABLE, TAP, TD, TH } from "@/components/claude.ui.tsx";
import { Panel } from "@/components/panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { fmtInt, fmtRelative } from "@/lib/format.ts";
import { UI_ICON } from "@/lib/icon.map.ts";
import { fmtBytes } from "@/lib/machine.ts";

/** The server's hint row (no size, no cleanup): shown as one line with a copy button. */
const HINT_ID = "hint-caches";
const CACHE_CMD = "bun pm cache rm && npm cache clean --force";

/** The expandable "By project" table (top 50 transcript folders). */
export function ProjectsTable({ projects, now }: { projects: ProjectUsage[]; now: number }) {
  if (!projects.length) return null;
  return (
    <details>
      <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-8">By project ({projects.length})</summary>
      <Scroll>
        <table className={TABLE}>
          <thead><tr><th className={TH}>Project</th><th className={TH}>Size</th><th className={TH}>Sessions</th><th className={TH}>Newest</th></tr></thead>
          <tbody className="divide-y">
            {projects.map((p) => (
              <tr key={p.slug}>
                <td className={`${TD} font-mono text-xs break-all`}>{p.path_display}</td>
                <td className={`${TD} text-xs tabular-nums`}>{fmtBytes(p.bytes)}</td>
                <td className={`${TD} text-xs tabular-nums`}>{fmtInt(p.sessions)}</td>
                <td className={`${TD} text-xs`}>{fmtRelative(p.newestAt, now)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Scroll>
    </details>
  );
}

interface Props { view: UsageView; readOnly: boolean; busy: boolean; now: number; onScan: () => void; onClean: (item: CleanupId) => void }

/** Disk use: one row per measured area with Clean up where the catalogue allows it, plus the project table. Hook-free. */
export function UsagePanel({ view, readOnly, busy, now, onScan, onClean }: Props) {
  const scanning = view.status === "scanning";
  const Spin = UI_ICON.loading;
  const status = scanning ? <span role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground"><Spin aria-hidden className="size-3.5 animate-spin" />Scanning…</span> : <span className="text-xs text-muted-foreground">{view.scannedAt ? `Scanned ${fmtRelative(view.scannedAt, now)}` : "Not scanned yet"}</span>;
  return (
    <Panel title="Disk use" action={<div className="flex items-center gap-3">{status}{!readOnly && <Button size="xs" variant="outline" disabled={scanning || busy} onClick={onScan} className={TAP}>Rescan</Button>}</div>}>
      {view.status === "error" && <p role="alert" className="text-sm text-tone-danger-fg">Scan failed: {view.error ?? "unknown error"}</p>}
      {view.partialReason && <p className="text-xs text-muted-foreground">Partial result: {view.partialReason}</p>}
      {!view.rows.length && !scanning && view.status !== "error" && <p className="text-sm text-muted-foreground">Nothing measured yet.</p>}
      <ul className="flex flex-col divide-y">
        {view.rows.map((r) => r.id === HINT_ID ? (
          <li key={r.id} className="flex items-center gap-2 py-2 text-xs text-muted-foreground">{r.label}: {r.note}<CopyButton text={CACHE_CMD} label="Copy cache cleanup commands" /></li>
        ) : (
          <li key={r.id} className="flex items-center gap-3 py-2">
            <span className="min-w-0 flex-1">
              <span className="block text-sm">{r.label}{r.partial && <span className="text-xs text-muted-foreground"> · partial</span>}</span>
              <span className="block truncate font-mono text-xs text-muted-foreground" title={r.path_display}>{r.path_display}</span>
              {r.note && <span className="block text-xs text-muted-foreground">{r.note}</span>}
            </span>
            <span className="shrink-0 text-right text-xs tabular-nums"><span className="block">{fmtBytes(r.bytes)}</span><span className="block text-muted-foreground">{fmtInt(r.files)} files</span></span>
            {!readOnly && r.cleanup && <Button size="xs" variant="outline" disabled={busy} onClick={() => onClean(r.cleanup!)} className={TAP}>Clean up</Button>}
          </li>
        ))}
      </ul>
      {view.rows.length > 0 && <p className="text-xs text-muted-foreground">Total {fmtBytes(view.totalBytes)}</p>}
      <ProjectsTable projects={view.projects} now={now} />
    </Panel>
  );
}
