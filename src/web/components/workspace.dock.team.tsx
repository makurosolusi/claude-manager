import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { Truncate } from "@/components/ui/truncate.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { Elapsed, Face, STATE_TONE, TeamView, type TeamProps } from "@/components/workspace.team.tsx";
import { plural } from "@/lib/format.ts";
import { taskText } from "@/lib/workspace.team.ts";

/** Idle bots shown as faces before "+N". */
const FACES_MAX = 6;
/** Tallest the Team card grows, so Running, Session and Work stay in view (Tailwind `max-h-56`). */
const TEAM_MAX = "max-h-56";

/** The one-line summary of the Team card while it is closed. */
export const teamMeta = (bots: TeamProps["bots"]) => {
  const busy = bots.filter((b) => b.state === "working").length;
  return `${plural(bots.length, "bot")}${busy ? ` · ${busy} working` : ""}`;
};

/**
 * The team in the dock: bots that work or wait first, each a button with its status and task; the idle ones fold into one row of faces
 * ("9 bots · all quiet") that opens the full team view. The body scrolls past a fixed height.
 */
export function TeamCard(props: TeamProps) {
  const active = props.bots.filter((b) => b.state === "working" || b.state === "paused");
  const idle = props.bots.filter((b) => !active.includes(b));
  return (
    <div className={`flex ${TEAM_MAX} flex-col gap-2 overflow-y-auto p-3`}>
      {active.length > 0 && (
        <ul aria-label="Bots at work" className="flex flex-col gap-1">
          {active.map((b) => {
            const w = b.worker;
            const task = w?.description && taskText(w.description, props.hidePaths);
            const since = b.state === "working" ? w?.startedAt : undefined;
            const open = w && props.onOpenWorker ? () => props.onOpenWorker!(w.taskId) : undefined;
            const body = (
              <>
                <Face role={b.name} size={22} working={b.state === "working"} />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  {/* Line 1: the name and the state badge. Line 2: the task (cut with a tooltip) and its time, which never wraps. */}
                  <span className="flex min-w-0 items-center gap-2"><Truncate className="min-w-0 flex-1 text-sm font-medium">{b.name}</Truncate><ToneBadge tone={STATE_TONE[b.state].tone} className="shrink-0">{STATE_TONE[b.state].label}</ToneBadge></span>
                  {(task || since) && (
                    <span className="flex min-w-0 items-baseline gap-1 text-xs text-muted-foreground">
                      {task && <Truncate className="min-w-0 flex-1">{task}</Truncate>}
                      {since && <span className="ml-auto shrink-0 whitespace-nowrap">{task && "· "}<Elapsed since={since} /></span>}
                    </span>
                  )}
                </span>
              </>
            );
            const cls = "flex min-h-8 w-full min-w-0 items-center gap-2 rounded-md px-1 py-1 text-left";
            return <li key={b.name}>{open ? <button type="button" onClick={open} aria-label={`${b.name}, ${STATE_TONE[b.state].label}. Open its live view`} className={`${cls} hover:bg-accent motion-safe:transition-colors max-sm:min-h-11 ${FOCUS}`}>{body}</button> : <div className={cls}>{body}</div>}</li>;
          })}
        </ul>
      )}
      {props.bots.length === 0 && <p className="text-xs text-muted-foreground">This team has no bots yet.</p>}
      {idle.length > 0 && (
        <details className="group/idle">
          <summary className={`flex min-h-8 cursor-pointer list-none items-center gap-2 rounded-md px-1 hover:bg-accent motion-safe:transition-colors max-sm:min-h-11 [&::-webkit-details-marker]:hidden ${FOCUS}`}>
            <span aria-hidden className="flex min-w-0 items-center gap-1 overflow-hidden">
              {idle.slice(0, FACES_MAX).map((b) => <AgentAvatar key={b.name} role={b.name} size={20} decorative className="shrink-0 rounded-full" />)}
              {idle.length > FACES_MAX && <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-muted px-1 text-[10px] font-medium">+{idle.length - FACES_MAX}</span>}
            </span>
            <span className="ml-auto shrink-0 whitespace-nowrap text-xs text-muted-foreground" title={active.length ? "The rest of the team is quiet" : "The whole team is quiet"}>{idle.length === props.bots.length ? plural(idle.length, "bot") : `${idle.length} idle`}</span>
          </summary>
          <div className="-mx-3 mt-2 border-t"><TeamView {...props} className="w-full" /></div>
        </details>
      )}
    </div>
  );
}
