import type { ManagerRow } from "../../server/managers.types.ts";
import { COMPANION_DOCK_ATTR, setCompanionMinimized, useCompanionMode } from "@/components/companion.layer.tsx";
import { WorkingMenu } from "@/components/presence.menu.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { isRunning, livePresence, WORKING_TRIGGER_ATTR, workingShortcutLabel } from "@/lib/presence.menu.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { FaceStack, type StackBot } from "@/components/face.stack.tsx";
import { botIcon, type Presence } from "@/lib/bot.persona.ts";
import { cn } from "@/lib/cn.ts";
import { plural } from "@/lib/format.ts";
import { useManagerRows } from "@/lib/managers.list.store.ts";

const ORDER: Presence[] = ["working", "waiting", "idle"];
/** Faces the phone pill shows (no "+N" there: the whole pill is the link). */
const PHONE_FACES = 2;
/** Faces the compact pill (Workspace header) shows before "+N". */
const COMPACT_FACES = 2;

/** What the pill shows: the managers that are on (working first), the sentence, and whether anything works right now. */
export function presenceSummary(managers: readonly ManagerRow[], now: number): { bots: StackBot[]; text: string; live: boolean } {
  const on = managers
    .map((m) => ({ m, presence: livePresence(m, now), running: isRunning(m, now) }))
    .filter((x) => x.presence !== "offline")
    .sort((a, b) => ORDER.indexOf(a.presence) - ORDER.indexOf(b.presence));
  // A manager whose turn ended while its workers still run counts as working: the same rule as the working menu and the sidebar.
  const working = on.filter((x) => x.running).length;
  const workers = on.reduce((s, x) => s + (x.m.workers ?? 0), 0);
  const head = working ? `${working} working` : on.some((x) => x.presence === "waiting") ? "Needs you" : `${plural(on.length, "manager")} idle`;
  return {
    bots: on.map((x) => ({ name: x.m.agent || "manager", manager: true, presence: x.presence })),
    text: workers ? `${head} · ${plural(workers, "worker")}` : head,
    live: working > 0 || workers > 0,
  };
}

const SHORTCUT = workingShortcutLabel(typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform));

/**
 * Presence: faces of the managers that are on and "2 working · 3 workers"; on desktop it opens a menu of what runs where (project, manager, workers), each row a link to that chat.
 * `compact` (the Workspace header): faces only, desktop only, the sentence in its name and tooltip. Alt+Shift+W opens it through the app's one listener (openWorkingMenu).
 * Reads the shared managers list (one visible-only poll); hidden when none is on or the host is down.
 */
export function PresencePill({ compact = false }: { compact?: boolean }) {
  const managers = useManagerRows() ?? [];
  const s = presenceSummary(managers, Date.now());
  // While the companion is minimized the pill stays (even with no manager on) and carries a dot: Central's row in its menu brings it back.
  const minimized = useCompanionMode() === "min";
  if (!s.bots.length && !minimized) return null;
  const ring = cn("inline-flex h-8 items-center gap-2 rounded-full border text-xs", s.live && "border-tone-info/40 bg-tone-info/5");
  const LINK = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
  const dot = minimized && <span aria-hidden className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full bg-tone-info ring-2 ring-background" />;
  const dock = { [COMPANION_DOCK_ATTR]: "" };
  return (
    <>
      {/* Phones: no menu there, so a minimized companion gets its own button back. */}
      {minimized && (
        <button type="button" {...dock} aria-label="Show companion" title="Show companion" onClick={() => setCompanionMinimized(false)}
          className={cn("relative inline-flex min-h-11 min-w-11 items-center justify-center rounded-full sm:hidden", LINK)}>
          <AgentAvatar role="manager" manager size={22} decorative className="rounded-full" />{dot}
        </button>
      )}
      {/* Phones: the whole pill is one link to Managers; the faces are pictures and the summary is read out. */}
      {!compact && s.bots.length > 0 && (
        <a href="#/managers" className={cn(ring, "min-h-11 min-w-11 justify-center px-1 sm:hidden", LINK)}>
          <span aria-hidden className="flex items-center">
            {s.bots.slice(0, PHONE_FACES).map((b, i) => <AgentAvatar key={i} role={b.name} manager icon={botIcon(b.name)} size={22} decorative className={cn("rounded-full ring-2 ring-background", i > 0 && "-ml-2")} />)}
          </span>
          <span className="sr-only">Managers: {s.text}</span>
        </a>
      )}
      <span className="max-sm:hidden">
        <Popover label="Working now" align="end" trigger={(p) => (
          <Tooltip side="bottom" content={`${compact ? s.text : "Working now"} (${SHORTCUT})${minimized ? " · companion minimized" : ""}`}>
            <button type="button" {...p} {...{ [WORKING_TRIGGER_ATTR]: "" }} {...dock} aria-keyshortcuts="Alt+Shift+W" aria-label={compact ? `Working now: ${s.text}${minimized ? ", companion minimized" : ""}` : undefined}
              className={cn(ring, "relative", compact ? "px-1" : "pr-3 pl-1 font-medium whitespace-nowrap text-foreground", "hover:bg-surface-hover", LINK)}>
              {s.bots.length ? <FaceStack bots={s.bots} label="Managers on now" max={compact ? COMPACT_FACES : 3} size={22} live={s.live} />
                : <AgentAvatar role="manager" manager size={22} decorative className="rounded-full" />}
              {!compact && s.text}
              {!compact && minimized && <span className="sr-only">, companion minimized</span>}
              {dot}
            </button>
          </Tooltip>
        )}>
          <WorkingMenu managers={managers} />
        </Popover>
      </span>
    </>
  );
}
