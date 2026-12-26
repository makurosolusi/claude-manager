import { useState } from "react";
import { ChevronLeft, TriangleAlert } from "lucide-react";
import type { BrainHistoryLine, BrainListRow, BrainSectionId, BrainView } from "../../brain/brain.types.ts";
import { BrainHistory } from "@/components/brain.history.tsx";
import { GlobalNotes } from "@/components/brain.global.tsx";
import { BrainSectionsList } from "@/components/brain.sections.tsx";
import { BrainTabs, type BrainTab } from "@/components/brain.tabs.tsx";
import { HostDown, SessionSkeleton } from "@/components/manager.session.states.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { useApi } from "@/lib/api.client.ts";
import { brainApi, type BrainApi } from "@/lib/brain.client.ts";
import { globalBrainApi, type GlobalBrainApi } from "@/lib/brain.global.client.ts";
import { costLine, isEmptyBrain, saveEdit, type BrainEdit } from "@/lib/brain.model.ts";
import { useBrain } from "@/lib/brain.use.ts";
import { fmtProject } from "@/lib/format.ts";
import { useNow } from "@/lib/now.ts";

export interface BrainActions {
  edit: (e: BrainEdit) => Promise<string | null>;
  pin: (section: BrainSectionId, id: string, pinned: boolean) => void;
  undo: (ts: string) => void;
  retry: () => void;
  reload: () => void;
  /** Moves a project item to the global notes. */
  move?: (id: string) => void;
}

interface BodyProps {
  view: BrainView;
  history: BrainHistoryLine[];
  readOnly: boolean;
  /** A save answered 412. */
  stale: boolean;
  error: string | null;
  /** Ts of the undo in flight. */
  busy: string | null;
  actions: BrainActions;
  /** The project's name from the memory list, for a brain that records no folder. */
  name?: string | undefined;
}

/** Header, cost line, failure line with Retry, the sections and the history of one loaded brain. */
export function BrainBody({ view, history, readOnly, stale, error, busy, actions, name }: BodyProps) {
  const now = useNow();
  const failure = view.meta.failure;
  const back = { href: "#/managers", label: "Back to managers" }; // #/memory has its own page now
  return (
    <div className="flex flex-col gap-4">
      <header className="flex min-w-0 items-start gap-2">
        <a href={back.href} aria-label={back.label} className="inline-flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-surface-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11">
          <ChevronLeft aria-hidden className="size-4" />
        </a>
        <div className="flex min-w-0 flex-col gap-0.5">
          <h1 className="truncate text-title font-semibold" title={view.key}>{view.cwd ? fmtProject(view.cwd) : name ?? "Project brain"}</h1>
          {view.cwd && <p className="truncate font-mono text-xs text-muted-foreground" title={view.cwd}>{view.cwd}</p>}
          <p className="text-[13px] text-muted-foreground tabular-nums">{costLine(view, now)}</p>
        </div>
      </header>
      {failure && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-tone-warning-border bg-tone-warning-bg p-3 text-sm text-tone-warning-fg">
          <TriangleAlert aria-hidden className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 break-words">Last checkpoint failed: {failure.cause}</span>
          {!readOnly && <Button size="sm" variant="outline" className="max-sm:min-h-11" onClick={actions.retry}>Retry</Button>}
        </div>
      )}
      {stale && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-tone-warning-border bg-tone-warning-bg p-3 text-sm text-tone-warning-fg">
          <span className="min-w-0 flex-1">Changed elsewhere</span>
          <Button size="sm" variant="outline" className="max-sm:min-h-11" onClick={actions.reload}>Reload</Button>
        </div>
      )}
      {error && !stale && <p role="alert" className="text-sm break-words text-tone-danger-fg">{error}</p>}
      {isEmptyBrain(view.sections) && (
        <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
          This brain is empty. It fills in as managers work on this project{readOnly ? "." : ", or write the first goal yourself."}
        </p>
      )}
      <BrainSectionsList sections={view.sections} readOnly={readOnly} onEdit={actions.edit} onPin={actions.pin} {...(actions.move ? { onMove: actions.move } : {})} />
      <BrainHistory items={history} readOnly={readOnly} busy={busy} onUndo={actions.undo} />
    </div>
  );
}

/** `#/managers/brain/<key>`: one project's brain. `?m=<manager id>` lets Retry run a checkpoint for that manager. */
export function BrainPage({ brainKey, params, api = brainApi, globalApi = globalBrainApi }: { brainKey: string; params: URLSearchParams; api?: BrainApi; globalApi?: GlobalBrainApi }) {
  const [tab, setTab] = useState<BrainTab>(params.get("tab") === "global" ? "global" : "project");
  const readOnly = useWriteMode() === false;
  // The project tab remounts (and refetches) when opened, so a move on the Global tab needs no reload hook.
  if (tab === "global") return <BrainTabs tab={tab} onTab={setTab}><GlobalNotes brainKey={brainKey} readOnly={readOnly} api={globalApi} /></BrainTabs>;
  return <BrainTabs tab={tab} onTab={setTab}><ProjectBrain brainKey={brainKey} params={params} api={api} globalApi={globalApi} /></BrainTabs>;
}

/** The "This project" tab: one project's brain. */
function ProjectBrain({ brainKey, params, api, globalApi }: { brainKey: string; params: URLSearchParams; api: BrainApi; globalApi: GlobalBrainApi }) {
  const { load, reload, set } = useBrain(brainKey, api);
  const readOnly = useWriteMode() === false;
  const [stale, setStale] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const managerId = params.get("m");
  const unnamed = load.state === "ready" && !load.view.cwd;
  const list = useApi<{ items: BrainListRow[] }>(unnamed ? "/api/brain" : null);

  const guard = async (call: () => Promise<unknown>, name: string | null = null) => {
    setBusy(name);
    setError(null);
    try {
      await call();
      reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const reloadFresh = () => { setStale(false); setError(null); reload(); };

  if (load.state === "loading") return <SessionSkeleton />;
  if (load.state === "host-down") return <HostDown cause={load.message} stoppedByOwner={load.stoppedByOwner} canStart={!readOnly} onStarted={reload} />;
  if (load.state === "none") return <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">There is no brain with this key. Open it from a manager or the managers list.</p>;
  if (load.state === "error") return <p role="alert" className="text-sm break-words text-tone-danger-fg">Couldn't load this brain. {load.message}</p>;
  const { view, history } = load;
  const actions: BrainActions = {
    edit: async (e) => {
      const r = await saveEdit(api, view, e);
      if (r.ok) { set(r.view); setStale(false); reload(); return null; }
      if (r.stale) setStale(true);
      return r.error;
    },
    pin: (_s, id, pinned) => void guard(() => api.pin(view.key, id, pinned)),
    undo: (ts) => void guard(() => api.undo(view.key, ts), ts),
    retry: () => void guard(async () => {
      const r = managerId ? await api.checkpoint(managerId) : { queued: true };
      if (!r.queued) throw new Error(r.reason ?? "Checkpoint not queued");
    }),
    reload: reloadFresh,
    move: (id) => void guard(() => globalApi.move("project", id, view.key)),
  };
  return <BrainBody name={list.data?.items.find((r) => r.key === view.key)?.name} view={view} history={history}readOnly={readOnly} stale={stale} error={error} busy={busy} actions={actions} />;
}
