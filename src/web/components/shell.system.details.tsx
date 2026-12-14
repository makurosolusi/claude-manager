import type { ReactNode } from "react";
import type { SyncMeta } from "../../server/dashboard.types.ts";
import { closeMenu } from "@/components/manager.session.menu.tsx";
import { StatusPill } from "@/components/status.pill.tsx";
import { useDashboardPlace } from "@/lib/remote.only.ts";
import { cn } from "@/lib/cn.ts";
import { fmtDuration, fmtRelative, plural } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { syncExplain, syncState, type HostState, type SystemStatus } from "@/lib/system.status.ts";

/** What the popover knows about the engine once opened: managers in its state and when it started; `null` while loading. */
export interface EngineInfo { managers: number; running: number; startedAt?: string }

/** One popover action: a link (`href`) or a call (`run`); `confirm` asks first. */
export interface SystemAction { id: "start" | "restart" | "check" | "logs" | "machine"; label: string; href?: string; run?: "startHost" | "restartHost" | "refreshMeta"; confirm?: boolean; force?: boolean }

/** The actions for this state: start a stopped engine or restart a running one (restart only on the laptop: `local` false drops it), re-check the sync, open Logs and Machine. */
export function systemActions(host: HostState, sync: ReturnType<typeof syncState>, local = true): SystemAction[] {
  const engine: SystemAction = host === "down" || host === "stopped"
    ? { id: "start", label: "Start engine", run: "startHost" }
    : { id: "restart", label: "Restart engine…", run: "restartHost", confirm: true };
  const bad = sync === "failed" || sync === "stalled";
  return [
    ...(engine.id === "restart" && !local ? [] : [engine]),
    { id: "check", label: bad ? "Retry sync check" : "Check sync now", run: "refreshMeta" },
    { id: "logs", label: "Open logs", href: hashHref("/logs") },
    { id: "machine", label: "Open Machine", href: hashHref("/machine") },
  ];
}

const HOST_WORDS: Record<HostState, string> = {
  checking: "Checking…", up: "Running", down: "Not running", stopped: "Stopped by you", error: "Not answering",
};
const ITEM = "flex h-8 w-full items-center px-3 text-left text-[13px] outline-hidden hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring max-lg:h-11";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-0.5">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 truncate text-right tabular-nums">{children}</dd>
    </div>
  );
}

interface Props {
  status: SystemStatus;
  host: HostState;
  meta: SyncMeta | undefined;
  now: number;
  engine: EngineInfo | null;
  busy: boolean;
  onAction: (a: SystemAction) => void;
}

/** Popover body: engine facts, the sync in plain words with its real reason, and the actions as a menu (arrow keys, Esc). */
export function SystemDetails({ status, host, meta, now, engine, busy, onAction }: Props) {
  const sync = syncState(meta, now);
  const bad = sync === "failed" || sync === "stalled";
  const up = host === "up";
  const { local } = useDashboardPlace();
  return (
    <div className="flex w-76 max-w-full flex-col text-[13px]">
      <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
        <span className="font-medium">System</span>
        <StatusPill status={{ key: status.live ? "working" : "idle", label: status.label, tone: status.tone }} />
      </div>
      <dl className="border-b px-3 py-2">
        <div className="pb-1 text-[11px] font-medium tracking-wide text-fg-subtle uppercase">Engine</div>
        <Row label="State">{HOST_WORDS[host]}</Row>
        <Row label="Uptime">{up && engine?.startedAt ? fmtDuration(now - Date.parse(engine.startedAt)) : "—"}</Row>
        <Row label="Managers">{engine ? `${plural(engine.managers, "manager")} · ${engine.running} running` : up ? "Loading…" : "—"}</Row>
      </dl>
      <dl className="border-b px-3 py-2">
        <div className="pb-1 text-[11px] font-medium tracking-wide text-fg-subtle uppercase">Sync</div>
        <p className="pb-1.5 text-xs text-muted-foreground">
          Every {fmtDuration(meta?.interval_ms ?? 0)} the dashboard imports new Claude Code transcripts, then checks the managers engine.
        </p>
        <Row label="Last sync">{fmtRelative(meta?.synced_at, now)}</Row>
        <p className={cn("mt-1.5 rounded-sm px-2 py-1.5 text-xs", bad ? (sync === "failed" ? "bg-tone-danger-bg text-tone-danger-fg" : "bg-tone-warning-bg text-tone-warning-fg") : "bg-muted text-muted-foreground")}>
          {syncExplain(meta, now)}
        </p>
      </dl>
      <div role="menu" aria-label="System actions" className="flex flex-col py-1">
        {systemActions(host, sync, local !== false).map((a) =>
          a.href ? (
            <a key={a.id} role="menuitem" href={a.href} className={ITEM} onClick={(e) => closeMenu(e, () => {})}>{a.label}</a>
          ) : (
            <button key={a.id} type="button" role="menuitem" disabled={busy && a.run !== "refreshMeta"} className={cn(ITEM, "disabled:opacity-60")} onClick={(e) => closeMenu(e, () => onAction(a))}>
              {a.label}
            </button>
          ),
        )}
      </div>
    </div>
  );
}
