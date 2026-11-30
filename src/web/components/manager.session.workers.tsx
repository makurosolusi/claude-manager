import { useEffect, useRef, useState } from "react";
import { DRAWER_WIDE } from "@/components/shell.drawer.tsx";
import { MANAGER_TABS, type ManagerTab, tabOf } from "@/lib/manager.tabs.ts";
import { Bot, Brain, X } from "lucide-react";
import type { ManagerRecord } from "../../host/host.types.ts";
import { DecisionsPanel } from "@/components/manager.decisions.panel.tsx";
import { RulesPanel } from "@/components/manager.rules.panel.tsx";
import { BrainPanel, type BrainPanelProps } from "@/components/manager.session.brain.tsx";
import { LiveWorkers } from "@/components/manager.session.worker.list.tsx";
import type { WorkerView } from "../../host/workers.types.ts";
import type { WorkerGroup } from "@/components/manager.session.model.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import type { ToolCall } from "@/lib/managers.model.ts";
import { plural } from "@/lib/format.ts";

/** Worker label from its Agent/Task call: the sub-agent type and the description the manager gave it. */
function labelOf(call: ToolCall | undefined): { name: string; detail: string } {
  const input = (call?.input && typeof call.input === "object" ? call.input : {}) as Record<string, unknown>;
  const name = typeof input.subagent_type === "string" ? input.subagent_type : call?.name ?? "worker";
  return { name, detail: typeof input.description === "string" ? input.description : "" };
}

interface Props {
  workers: WorkerGroup[];
  /** From the status view; null/absent from an older host. */
  workerViews?: WorkerView[] | null;
  /** Replaces the page's worker list (after an action or a refetch). */
  onWorkers?: (list: WorkerView[]) => void;
  tools: Record<string, ToolCall>;
  brain: BrainPanelProps;
  /** Whose rules and decisions the Rules and Decisions tabs show. */
  manager: Pick<ManagerRecord, "id" | "agent">;
}

/** Worker activity grouped per Agent/Task call: name, what it was asked, event count, and whether it has returned. */
export function WorkersList({ workers, tools }: Pick<Props, "workers" | "tools">) {
  if (workers.length === 0) return <p className="p-4 text-sm text-muted-foreground">No workers in this session yet. Workers show here when the manager delegates.</p>;
  return (
    <ul className="flex flex-col divide-y">
      {workers.map((w) => {
        const call = tools[w.parentToolUseId];
        const { name, detail } = labelOf(call);
        const done = call && call.status !== "running";
        return (
          <li key={w.parentToolUseId} className="flex min-w-0 flex-col gap-0.5 px-4 py-3">
            <span className="flex items-center gap-2 text-sm font-medium">
              <Bot aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{name}</span>
              <span className="ml-auto shrink-0 text-xs font-normal text-muted-foreground">{done ? (call.status === "error" ? "failed" : "done") : "working"}</span>
            </span>
            {detail && <span className="truncate text-xs text-muted-foreground">{detail}</span>}
            <span className="text-xs text-muted-foreground tabular-nums">
              {plural(w.count, "event")} · {Object.entries(w.kinds).map(([k, n]) => `${k} ${n}`).join(", ")}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

type Tab = ManagerTab;
const TABS = MANAGER_TABS.map((id): [Tab, string] => [id, id[0]!.toUpperCase() + id.slice(1)]);
/** The tab of the page's address, now and when it changes. */
function useTabLink(onTab: (t: Tab) => void): void {
  useEffect(() => {
    const read = () => { const t = tabOf(location.hash); if (t) onTab(t); };
    read();
    addEventListener("hashchange", read);
    return () => removeEventListener("hashchange", read);
  }, []);
}

function RailTabs({ tab, onTab }: { tab: Tab; onTab: (t: Tab) => void }) {
  return (
    <div role="tablist" className="flex border-b px-2">
      {TABS.map(([id, label]) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={tab === id}
          onClick={() => onTab(id)}
          className={cn("border-b-2 px-2 py-2 text-sm font-medium outline-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11", tab === id ? "border-foreground" : "border-transparent text-muted-foreground")}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** Host-reported worker state when the status view has it; the Agent-call derivation only for an older host. */
const WorkersTab = ({ workers, workerViews, onWorkers, tools, brain }: Props) =>
  workerViews ? <LiveWorkers managerId={brain.managerId} workers={workerViews} readOnly={brain.readOnly} onWorkers={onWorkers} /> : <WorkersList workers={workers} tools={tools} />;

function RailPanel(p: Props & { tab: Tab }) {
  return (
    <div role="tabpanel">
      {p.tab === "workers" && <WorkersTab {...p} />}
      {p.tab === "rules" && <RulesPanel manager={p.manager} />}
      {p.tab === "decisions" && <DecisionsPanel managerId={p.manager.id} />}
      {p.tab === "brain" && <BrainPanel {...p.brain} />}
    </div>
  );
}

/** Right rail at ≥1024px: tabs Workers · Rules · Decisions · Brain. */
export function WorkersRail(props: Props) {
  const [tab, setTab] = useState<Tab>("workers");
  useTabLink(setTab);
  return (
    <aside aria-label="Workers, rules, decisions and brain" className="hidden w-80 shrink-0 flex-col overflow-y-auto border-l lg:flex">
      <RailTabs tab={tab} onTab={setTab} />
      <RailPanel {...props} tab={tab} />
    </aside>
  );
}

/** Below 1024px: Workers and Brain buttons that open the same bottom sheet on their tab (native dialog: Esc and focus handling built in). */
export function WorkersSheet(props: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<Tab>("workers");
  // The panel mounts on first open, so a closed sheet never fetches the brain.
  const [opened, setOpened] = useState(false);
  const open = (t: Tab) => { setTab(t); setOpened(true); if (!ref.current?.open) ref.current?.showModal(); };
  useTabLink((t) => { if (!matchMedia(DRAWER_WIDE).matches) open(t); }); // wide windows show the rail
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => open("workers")} className="lg:hidden max-sm:min-h-11">
        <Bot aria-hidden /> Workers{(props.workerViews ?? props.workers).length ? ` (${(props.workerViews ?? props.workers).length})` : ""}
      </Button>
      <Button size="icon-sm" variant="ghost" aria-label="Brain" onClick={() => open("brain")} className="lg:hidden max-sm:size-11">
        <Brain aria-hidden />
      </Button>
      <dialog
        ref={ref}
        aria-label="Workers and brain"
        onClick={(e) => e.target === ref.current && ref.current?.close()}
        className="m-0 mt-auto max-h-[70dvh] w-full max-w-none rounded-t-xl border bg-background p-0 pb-[env(safe-area-inset-bottom)] text-foreground backdrop:bg-black/40 lg:hidden"
      >
        <div className="flex items-center justify-between border-b pr-2">
          <RailTabs tab={tab} onTab={setTab} />
          <Button size="icon" variant="ghost" aria-label="Close sheet" onClick={() => ref.current?.close()} className="size-11">
            <X aria-hidden />
          </Button>
        </div>
        {opened && <RailPanel {...props} tab={tab} />}
      </dialog>
    </>
  );
}
