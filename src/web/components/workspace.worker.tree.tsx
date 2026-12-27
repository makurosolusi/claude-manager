import { CircleStop } from "lucide-react";
import type { PoolAgent } from "../../server/divisions.types.ts";
import type { WorkerView } from "../../host/workers.types.ts";
import { ActMark } from "@/components/act.mark.tsx";
import type { WorkerGroup } from "@/components/manager.session.model.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { Elapsed, Face, STATE_TONE } from "@/components/workspace.team.tsx";
import { actOfBotState, actOfTool } from "@/lib/act.ts";
import { fmtTokens } from "@/lib/format.ts";
import { personaFor } from "@/lib/workspace.persona.ts";
import { botStateOf, taskText, type BotState } from "@/lib/workspace.team.ts";
import { stepWords } from "@/lib/workspace.turn.ts";
import { childrenOf, workerLabel } from "@/lib/workspace.workers.ts";
import { words } from "../../lang/lang.ts";

/** What a tree row reads besides the worker: faces, live steps, privacy and where a click goes. */
export interface TreeContext {
  workers: readonly WorkerView[] | null;
  groups?: readonly WorkerGroup[];
  pool?: readonly PoolAgent[];
  hidePaths?: boolean;
  onOpenWorker?: (taskId: string) => void;
}

const SAY = words(
  { live: (who: string) => `${who}. Open its live view`, tokens: (n: string) => `${n} tokens`, helpers: "Helpers it started" },
  { live: (who) => `${who}. Buka tampilan langsungnya`, tokens: (n) => `${n} token`, helpers: "Helper yang dijalankannya" },
);

/** Most tree levels drawn; deeper workers are still in the panel of their parent's row. */
const MAX_DEPTH = 4;

/** The picture in a helper's state badge; it moves only while the helper works (`tool`: what it runs). */
export function StateLead({ state, tool }: { state: BotState; tool?: string | null }) {
  if (state === "stopped") return <CircleStop aria-hidden className="size-3.5 shrink-0" />;
  return <ActMark act={actOfBotState(state, tool)} still={state !== "working"} />;
}

/** One worker: face, name, type and task, its live step, time and tokens; a click opens its live panel. */
function WorkerRow({ w, ctx, depth }: { w: WorkerView; ctx: TreeContext; depth: number }) {
  const state = botStateOf(w.status);
  const tone = STATE_TONE[state];
  const nick = personaFor(w.type, ctx.pool).nickname;
  const live = state === "working";
  const tool = ctx.groups?.find((g) => g.parentToolUseId === w.toolUseId)?.lastTool ?? w.lastTool;
  const step = live ? stepWords(tool) : null;
  const label = taskText(workerLabel(w), ctx.hidePaths);
  const body = (
    <>
      <Face role={w.type} size={20} act={live ? actOfTool(tool) : undefined} />
      <span className="flex min-w-0 flex-1 flex-col leading-tight">
        <span className="truncate"><span className="font-medium">{nick}</span><span className="text-muted-foreground"> · {w.type}{label !== w.type ? ` · ${label}` : ""}</span></span>
        {step && <span className="truncate text-tone-info-fg">{step}…</span>}
      </span>
      <span className="flex shrink-0 items-center gap-2 text-muted-foreground tabular-nums">
        {w.tokens !== undefined && <span className="max-sm:hidden">{SAY().tokens(fmtTokens(w.tokens))}</span>}
        <ToneBadge tone={tone.tone} lead={<StateLead state={state} tool={tool} />}>{live ? <>{tone.label} · <Elapsed since={w.startedAt} /></> : tone.label}</ToneBadge>
      </span>
    </>
  );
  const kids = depth < MAX_DEPTH && w.toolUseId ? childrenOf(w.toolUseId, ctx.workers) : [];
  return (
    <li className="flex min-w-0 flex-col">
      {ctx.onOpenWorker ? (
        <button type="button" onClick={() => ctx.onOpenWorker!(w.taskId)} aria-label={SAY().live(`${nick}, ${w.type}, ${label}, ${tone.label}`)}
          className={`flex min-h-9 w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left hover:bg-accent max-sm:min-h-11 ${FOCUS}`}>{body}</button>
      ) : <div className="flex min-h-9 min-w-0 items-center gap-2 px-1.5 py-1">{body}</div>}
      {kids.length > 0 && <WorkerTree list={kids} ctx={ctx} depth={depth + 1} />}
    </li>
  );
}

/** Workers under one parent as an indented tree (manager -> debugger, coder). Nothing when the list is empty. */
export function WorkerTree({ list, ctx, depth = 0 }: { list: readonly WorkerView[]; ctx: TreeContext; depth?: number }) {
  if (list.length === 0) return null;
  return (
    <ul aria-label={SAY().helpers}className="ml-3 flex flex-col gap-0.5 border-l pl-2 text-xs">
      {list.map((w) => <WorkerRow key={w.taskId} w={w} ctx={ctx} depth={depth} />)}
    </ul>
  );
}
