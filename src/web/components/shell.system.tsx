import { useCallback, useEffect, useState } from "react";
import { ChevronsUpDown } from "lucide-react";
import type { SyncMeta } from "../../server/dashboard.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { SystemDetails, type EngineInfo, type SystemAction } from "@/components/shell.system.details.tsx";
import { Toast } from "@/components/toaster.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { SHELL_ICON } from "@/lib/icon.map.ts";
import { listManagers, restartHost, startHost, whyOf } from "@/lib/managers.client.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { refreshMeta } from "@/lib/sync.meta.ts";
import { hostState, syncState, syncSummary, systemStatus } from "@/lib/system.status.ts";
import { refreshInbox, useInbox } from "@/lib/use.managers.ts";

/** "Checking the sync…" goes away on its own; the result shows in the card. */
const INFO_TOAST_MS = 4000;
const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring";

/** The client calls an action may make; tests pass fakes. */
export const SYSTEM_CALLS = { startHost, restartHost, refreshMeta };

/** Runs a popover action's call; resolves to the toast text. */
export async function runSystemAction(a: SystemAction, calls: typeof SYSTEM_CALLS = SYSTEM_CALLS): Promise<string> {
  if (a.run === "startHost") { await calls.startHost(); return "Engine started"; }
  if (a.run === "restartHost") { await calls.restartHost(); return "Engine restarted. Managers resume on their next message."; }
  calls.refreshMeta();
  return "Checking the sync…";
}

type Note = { tone: "success" | "danger" | "info"; text: string };

/**
 * Sidebar and drawer System card: one status for the managers engine and the background sync (dot pulses while healthy),
 * a one-line summary, and a popover with the details, the reason when it is stalled, and the fixes. `rail` = icon only.
 */
export function SystemCard({ meta, rail, tall }: { meta: SyncMeta | undefined; rail?: boolean; tall?: boolean }) {
  const { error, loaded } = useInbox();
  const now = useNow(SECOND_TICK_MS);
  const host = hostState(error, loaded);
  const st = systemStatus(host, syncState(meta, now), !!meta?.warnings.length);
  const summary = syncSummary(meta, now);
  const [engine, setEngine] = useState<EngineInfo | null>(null);
  const [opened, setOpened] = useState(0);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const closeNote = useCallback(() => setNote(null), []);

  // Engine facts are fetched each time the popover opens (not polled): the card itself needs only the shared inbox.
  useEffect(() => {
    if (!opened || host !== "up") return;
    let live = true;
    listManagers().then(
      (r) => live && setEngine({ managers: r.managers.length, running: r.managers.filter((m) => m.pid !== null).length, startedAt: r.hostStartedAt }),
      (e: unknown) => live && (setEngine(null), console.warn(`system card: managers list unavailable: ${whyOf(e)}`)),
    );
    return () => { live = false; };
  }, [opened, host]);

  const run = async (a: SystemAction) => {
    setBusy(true);
    try {
      const text = await runSystemAction(a);
      setNote({ tone: a.run === "refreshMeta" ? "info" : "success", text });
      refreshInbox();
    } catch (e) {
      setNote({ tone: "danger", text: `${a.label.replace("…", "")} failed: ${whyOf(e)}` });
    } finally {
      setBusy(false);
    }
  };
  const onAction = (a: SystemAction) => (a.confirm ? setConfirm(true) : void run(a));

  const dot = <span aria-hidden className={cn("size-2 shrink-0 rounded-full", TONE_CLASSES[st.tone].dot, st.live && "motion-safe:animate-pulse")} />;
  const label = `System: ${st.label}. ${summary}. Show details`;
  return (
    <>
      {/* Announces the status word only when it changes, never the ticking age. */}
      <span role="status" className="sr-only">{`System ${st.label}`}</span>
      <Popover label="System status" trigger={(p) => {
        const button = (
          <button
            type="button" aria-label={label} {...p} onClick={() => { if (!p["aria-expanded"]) setOpened((n) => n + 1); }}
            className={cn(
              "group relative flex w-full items-center rounded-md text-[13px] text-muted-foreground hover:bg-surface-hover hover:text-foreground aria-expanded:bg-surface-hover", FOCUS,
              rail ? "size-9 justify-center" : cn("gap-2.5 px-3", tall ? "h-11" : "h-8"),
            )}
          >
            {rail ? (
              <>
                <SHELL_ICON.host aria-hidden className="size-4" />
                <span className="absolute top-1.5 right-1.5 flex rounded-full ring-2 ring-background">{dot}</span>
              </>
            ) : (
              <>
                <span className="flex size-4 shrink-0 items-center justify-center">{dot}</span>
                <span className="font-medium text-foreground">{st.label}</span>
                <span className="min-w-0 truncate text-xs tabular-nums">{summary}</span>
                <ChevronsUpDown aria-hidden className="ml-auto size-3.5 shrink-0 opacity-60 group-hover:opacity-100" />
              </>
            )}
          </button>
        );
        return rail ? <Tooltip side="right" content={`${st.label} · ${summary}`}>{button}</Tooltip> : button;
      }}>
        <SystemDetails status={st} host={host} meta={meta} now={now} engine={engine} busy={busy} onAction={onAction} />
      </Popover>
      <ConfirmDialog
        open={confirm} destructive busy={busy}
        title="Restart the managers engine?"
        body="Every running manager is suspended and resumes on its next message. Use this when the engine or the sync is stuck."
        confirmLabel="Restart engine"
        onConfirm={() => { setConfirm(false); void run({ id: "restart", label: "Restart engine", run: "restartHost" }); }}
        onCancel={() => setConfirm(false)}
      />
      {note && <Toast tone={note.tone} onClose={closeNote} autoDismissMs={note.tone === "info" ? INFO_TOAST_MS : undefined}>{note.text}</Toast>}
    </>
  );
}
