import { useEffect, useRef } from "react";
import type { ManagerRow } from "../../server/managers.types.ts";
import { WorkingMenu } from "@/components/presence.menu.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { isWorkingShortcut, workingShortcutLabel } from "@/lib/presence.menu.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { FaceStack, type StackBot } from "@/components/face.stack.tsx";
import { botIcon, presenceOf, type Presence } from "@/lib/bot.persona.ts";
import { cn } from "@/lib/cn.ts";
import { plural } from "@/lib/format.ts";
import { useManagerRows } from "@/lib/managers.list.store.ts";
import { managerStatus } from "@/lib/managers.status.ts";

const ORDER: Presence[] = ["working", "waiting", "idle"];
/** Faces the phone pill shows (no "+N" there: the whole pill is the link). */
const PHONE_FACES = 2;

/** What the pill shows: the managers that are on (working first), the sentence, and whether anything works right now. */
export function presenceSummary(managers: readonly ManagerRow[], now: number): { bots: StackBot[]; text: string; live: boolean } {
  const on = managers
    .map((m) => ({ m, presence: presenceOf(managerStatus(m, now, m.workers ?? 0).key) }))
    .filter((x) => x.presence !== "offline")
    .sort((a, b) => ORDER.indexOf(a.presence) - ORDER.indexOf(b.presence));
  const working = on.filter((x) => x.presence === "working").length;
  const workers = on.reduce((s, x) => s + (x.m.workers ?? 0), 0);
  const head = working ? `${working} working` : on.some((x) => x.presence === "waiting") ? "Needs you" : `${plural(on.length, "manager")} idle`;
  return {
    bots: on.map((x) => ({ name: x.m.agent || "manager", manager: true, presence: x.presence })),
    text: workers ? `${head} · ${plural(workers, "worker")}` : head,
    live: working > 0 || workers > 0,
  };
}

const SHORTCUT = workingShortcutLabel(typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform));

/** Top-bar presence: faces of the managers that are on and "2 working · 3 workers"; on desktop it opens a menu of what runs where (project, manager, workers), each row a link to that chat. Alt+Shift+W opens it. Reads the shared managers list (one visible-only poll); hidden when none is on or the host is down. */
export function PresencePill() {
  const managers = useManagerRows() ?? [];
  const s = presenceSummary(managers, Date.now());
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (isWorkingShortcut(e) && trigger.current?.offsetParent) { e.preventDefault(); trigger.current.click(); } };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  if (!s.bots.length) return null;
  const ring = cn("inline-flex h-8 items-center gap-2 rounded-full border text-xs", s.live && "border-tone-info/40 bg-tone-info/5");
  const LINK = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
  return (
    <>
      {/* Phones: the whole pill is one link to Managers; the faces are pictures and the summary is read out. */}
      <a href="#/managers" className={cn(ring, "min-h-11 px-1 sm:hidden", LINK)}>
        <span aria-hidden className="flex items-center">
          {s.bots.slice(0, PHONE_FACES).map((b, i) => <AgentAvatar key={i} role={b.name} manager icon={botIcon(b.name)} size={22} decorative className={cn("rounded-full ring-2 ring-background", i > 0 && "-ml-2")} />)}
        </span>
        <span className="sr-only">Managers: {s.text}</span>
      </a>
      <span className="max-sm:hidden">
        <Popover label="Working now" align="end" trigger={(p) => (
          <Tooltip side="bottom" content={`Working now (${SHORTCUT})`}>
            <button ref={trigger} type="button" {...p} aria-keyshortcuts="Alt+Shift+W" className={cn(ring, "pr-3 pl-1 font-medium whitespace-nowrap text-foreground hover:bg-surface-hover", LINK)}>
              <FaceStack bots={s.bots} label="Managers on now" max={3} size={22} live={s.live} />
              {s.text}
            </button>
          </Tooltip>
        )}>
          <WorkingMenu managers={managers} />
        </Popover>
      </span>
    </>
  );
}
