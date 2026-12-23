import { Bot } from "lucide-react";
import type { WorkerGroup } from "@/components/manager.session.model.tsx";
import { words } from "../../lang/lang.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import type { ToolCall } from "@/lib/managers.model.ts";

/** Worker label from its Agent/Task call: the sub-agent type and the description the manager gave it. */
function labelOf(call: ToolCall | undefined): { name: string; detail: string } {
  const input = (call?.input && typeof call.input === "object" ? call.input : {}) as Record<string, unknown>;
  const name = typeof input.subagent_type === "string" ? input.subagent_type : call?.name ?? SAY().helper;
  return { name, detail: typeof input.description === "string" ? input.description : "" };
}

const SAY = words(
  { helper: "helper", failed: "failed", done: "done", working: "working", events: (n: number) => plural(n, "event"), none: "No helpers in this session yet. Helpers show here when the manager delegates." },
  { helper: "pembantu", failed: "gagal", done: "selesai", working: "bekerja", events: (n) => `${fmtInt(n)} peristiwa`, none: "Belum ada pembantu di sesi ini. Pembantu muncul di sini saat manager mendelegasikan pekerjaan." },
);

/** For an older host that lists no workers: activity grouped per Agent/Task call, with its event count and whether it has returned. */
export function WorkersList({ workers, tools }: { workers: WorkerGroup[]; tools: Record<string, ToolCall> }) {
  if (workers.length === 0) return <p className="p-4 text-sm text-muted-foreground">{SAY().none}</p>;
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
              <span className="ml-auto shrink-0 text-xs font-normal text-muted-foreground">{done ? (call.status === "error" ? SAY().failed : SAY().done) : SAY().working}</span>
            </span>
            {detail && <span className="truncate text-xs text-muted-foreground">{detail}</span>}
            <span className="text-xs text-muted-foreground tabular-nums">
              {SAY().events(w.count)} ·{Object.entries(w.kinds).map(([k, n]) => `${k} ${n}`).join(", ")}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
