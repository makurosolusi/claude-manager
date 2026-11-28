import { useRef } from "react";
import { Bot, X } from "lucide-react";
import type { WorkerGroup } from "@/components/manager.session.model.tsx";
import { Button } from "@/components/ui/button.tsx";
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
  tools: Record<string, ToolCall>;
}

/** Worker activity grouped per Agent/Task call: name, what it was asked, event count, and whether it has returned. */
export function WorkersList({ workers, tools }: Props) {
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

/** Right rail at ≥1024px: one tab, Workers (the Brain tab arrives with the brain in v0.6.1). */
export function WorkersRail(props: Props) {
  return (
    <aside aria-label="Workers" className="hidden w-80 shrink-0 flex-col overflow-y-auto border-l lg:flex">
      <div role="tablist" className="flex border-b px-2">
        <span role="tab" aria-selected className="border-b-2 border-foreground px-2 py-2 text-sm font-medium">Workers</span>
      </div>
      <WorkersList {...props} />
    </aside>
  );
}

/** Below 1024px: a button that opens the workers as a bottom sheet (native dialog: Esc and focus handling built in). */
export function WorkersSheet(props: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => ref.current?.showModal()} className="lg:hidden max-sm:min-h-11">
        <Bot aria-hidden /> Workers{props.workers.length ? ` (${props.workers.length})` : ""}
      </Button>
      <dialog
        ref={ref}
        aria-label="Workers"
        onClick={(e) => e.target === ref.current && ref.current?.close()}
        className="m-0 mt-auto max-h-[70dvh] w-full max-w-none rounded-t-xl border bg-background p-0 pb-[env(safe-area-inset-bottom)] text-foreground backdrop:bg-black/40 lg:hidden"
      >
        <div className="flex items-center justify-between border-b px-4 py-2">
          <h2 className="text-sm font-semibold">Workers</h2>
          <Button size="icon" variant="ghost" aria-label="Close workers" onClick={() => ref.current?.close()} className="size-11">
            <X aria-hidden />
          </Button>
        </div>
        <WorkersList {...props} />
      </dialog>
    </>
  );
}
