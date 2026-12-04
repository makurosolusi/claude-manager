import { ChevronRight } from "lucide-react";
import type { WorkerView } from "../../host/workers.types.ts";
import type { WorkerGroup } from "@/components/manager.session.model.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Elapsed, Face, STATE_TONE } from "@/components/workspace.team.tsx";
import { fmtDuration } from "@/lib/format.ts";
import type { ToolCall } from "@/lib/managers.model.ts";
import { botStateOf, delegationOf, type BotState } from "@/lib/workspace.team.ts";

const SUMMARY = "group flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 py-1.5 text-sm outline-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring [&::-webkit-details-marker]:hidden";

/** The card's state: the host's worker when it lists one, else the Agent call's own status (an older host, or a foreground call). */
function stateOf(call: ToolCall, worker: WorkerView | undefined): BotState {
  if (worker) return botStateOf(worker.status);
  return call.status === "running" ? "working" : call.status === "error" ? "failed" : "done";
}

/** "Delegated to <face> <bot>: <task>" with live status; opens to what the bot did (its last tool, step counts and what it reported). */
export function DelegatedCard({ call, worker, steps }: { call: ToolCall; worker?: WorkerView; steps?: WorkerGroup }) {
  const d = delegationOf(call)!;
  const state = stateOf(call, worker);
  const s = STATE_TONE[state];
  const ended = worker?.endedAt ? Date.parse(worker.endedAt) - Date.parse(worker.startedAt) : null;
  return (
    <details className="min-w-0 rounded-lg border bg-card motion-safe:transition-colors">
      <summary className={SUMMARY}>
        <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground group-open:rotate-90 motion-safe:transition-transform" />
        <Face role={d.bot} size={22} working={state === "working"} />
        <span className="min-w-0 flex-1 truncate"><span className="text-muted-foreground">Delegated to </span><span className="font-medium">{d.bot}</span>{d.task && <span className="text-muted-foreground">: {d.task}</span>}</span>
        <ToneBadge tone={s.tone} className="shrink-0">{state === "working" && worker ? <>{s.label} · <Elapsed since={worker.startedAt} /></> : s.label}</ToneBadge>
      </summary>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 border-t px-3 py-2 text-xs text-muted-foreground">
        {worker?.lastTool && <><dt>Last step</dt><dd className="font-mono break-all">{worker.lastTool}</dd></>}
        {steps && <><dt>Steps</dt><dd>{steps.count} ({Object.entries(steps.kinds).map(([k, n]) => `${k} ${n}`).join(", ")})</dd></>}
        {ended !== null && ended >= 0 && <><dt>Took</dt><dd className="tabular-nums">{fmtDuration(ended)}</dd></>}
        {worker?.result && <><dt>Reported</dt><dd className="line-clamp-6 whitespace-pre-wrap text-foreground">{worker.result}</dd></>}
        {!worker && !steps && <><dt>Steps</dt><dd>The bot's steps show here once it reports them.</dd></>}
      </dl>
    </details>
  );
}

/** The delegation cards of one reply, matched to the host's workers by the Agent call id. */
export function DelegatedCards({ calls, workers, groups }: { calls: ToolCall[]; workers: WorkerView[] | null; groups: WorkerGroup[] }) {
  if (calls.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5">
      {calls.map((c) => <DelegatedCard key={c.id} call={c} worker={workers?.find((w) => w.toolUseId === c.id)} steps={groups.find((g) => g.parentToolUseId === c.id)} />)}
    </div>
  );
}
