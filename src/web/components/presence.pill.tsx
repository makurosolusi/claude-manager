import type { ManagerRow } from "../../server/managers.types.ts";
import { COMPANION_DOCK_ATTR, setCompanionMinimized, useCompanionMode } from "@/components/companion.layer.tsx";
import { WorkingMenu } from "@/components/presence.menu.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { isRunning, livePresence, WORKING_TRIGGER_ATTR, workingShortcutLabel } from "@/lib/presence.menu.ts";
import { ActFace } from "@/components/act.mark.tsx";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { FaceStack, STACK_GAP, type StackBot } from "@/components/face.stack.tsx";
import { actOfPresence } from "@/lib/act.ts";
import { botIcon, type Presence } from "@/lib/bot.persona.ts";
import { useTalkUnseen } from "@/components/talk.pill.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import { useManagerRows, useManagersUnread } from "@/lib/managers.list.store.ts";
import { managerStatus } from "@/lib/managers.status.ts";
import { notChecked } from "@/components/workspace.team.tsx";

const ORDER: Presence[] = ["working", "waiting", "idle"];
/** Faces the phone pill shows (no "+N" there: the whole pill is the link). */
const PHONE_FACES = 2;

const SAY = words(
  {
    working: (n: number) => `${n} working`, needs: "Needs you", idle: (n: number) => `${plural(n, "manager")} idle`, none: "No managers running",
    helpers: (head: string, n: number) => `${head} · ${plural(n, "helper")}`,
    show: "Show companion", managers: (text: string) => `Managers: ${text}`, now: "Working now", minimized: " · companion minimized", onNow: "Managers on now", minimizedRead: ", companion minimized",
  },
  {
    working: (n) => `${fmtInt(n)} bekerja`, needs: "Menunggu Anda", idle: (n) => `${fmtInt(n)} manager menganggur`, none: "Tidak ada manager yang berjalan", helpers: (head, n) => `${head} · ${fmtInt(n)} helper`,
    show: "Tampilkan pendamping", managers: (text) => `Manager: ${text}`, now: "Sedang berjalan", minimized: " · pendamping diperkecil", onNow: "Manager yang aktif", minimizedRead: ", pendamping diperkecil",
  },
);

/** What the pill shows: the managers that are on (working first), the sentence, and whether anything works right now. `unread`: the rows are not from a read that worked, so it does not say they are idle or that none runs. */
export function presenceSummary(managers: readonly ManagerRow[], now: number, unread = false): { bots: StackBot[]; text: string; live: boolean } {
  const on = managers
    .map((m) => ({ m, presence: livePresence(m, now), running: isRunning(m, now) }))
    .filter((x) => x.presence !== "offline")
    .sort((a, b) => ORDER.indexOf(a.presence) - ORDER.indexOf(b.presence));
  // A manager whose turn ended while its workers still run counts as working: the same rule as the working menu and the sidebar.
  const working = on.filter((x) => x.running).length;
  const workers = on.reduce((s, x) => s + (x.m.workers ?? 0), 0);
  const t = SAY();
  // With none on, one stopped by an error still asks for him.
  const stopped = () => managers.some((m) => ["crashed", "crash-loop"].includes(managerStatus(m, now).key));
  const head = working ? t.working(working) : on.some((x) => x.presence === "waiting") ? t.needs : on.length ? (unread ? notChecked() : t.idle(on.length)) : stopped() ? t.needs : unread ? notChecked() : t.none;
  return {
    bots: on.map((x) => ({ name: x.m.agent || "manager", manager: true, presence: x.running && x.presence !== "waiting" ? "working" : x.presence })),
    text: workers ? t.helpers(head, workers) : head,
    live: working > 0 || workers > 0,
  };
}

const SHORTCUT = workingShortcutLabel(typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform));

/**
 * Presence: faces of the managers that are on and "2 working · 3 helpers"; on desktop it opens a menu of what runs where (project, manager, workers), each row a link to that chat.
 * Alt+Shift+W opens it through the app's one listener (openWorkingMenu); the Workspace header has the same menu under More.
 * Reads the shared managers list (one visible-only poll); hidden when none is on or the host is down.
 */
export function PresencePill() {
  const managers = useManagerRows() ?? [];
  const s = presenceSummary(managers, Date.now(), useManagersUnread());
  // While the companion is minimized the pill stays (even with no manager on) and carries a dot: Central's row in its menu brings it back.
  const minimized = useCompanionMode() === "min";
  const talk = useTalkUnseen() !== null; // on a phone the talk's pill takes this place
  if (!s.bots.length && !minimized) return null;
  const ring = cn("inline-flex h-8 items-center gap-2 rounded-full text-xs", s.live ? "bg-tone-info/10" : "bg-foreground/[0.04]");
  const LINK = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
  const dot = minimized && <span aria-hidden className="absolute top-0.5 right-0.5 size-2.5 rounded-full bg-tone-info ring-2 ring-background" />;
  const dock = { [COMPANION_DOCK_ATTR]: "" };
  return (
    <>
      {/* Phones: no menu there, so a minimized companion gets its own button back. */}
      {minimized && !talk && (
        <button type="button" {...dock} aria-label={SAY().show} title={SAY().show} onClick={() => setCompanionMinimized(false)}
          className={cn("relative inline-flex min-h-11 min-w-11 items-center justify-center rounded-full sm:hidden", LINK)}>
          {/* The dot sits on the face's corner: on the 44 px button's corner the scrolling top bar cuts it off. */}
          <span className="relative inline-flex"><AgentAvatar role="manager" manager size={22} decorative />{dot}</span>
        </button>
      )}
      {/* Phones: the whole pill is one link to Managers; the faces are pictures and the summary is read out. */}
      {s.bots.length > 0 && !talk && (
        <a href="#/managers" className={cn(ring, "min-h-11 min-w-11 justify-center px-1 sm:hidden", LINK)}>
          <span aria-hidden className={cn("flex items-center", STACK_GAP)}>
            {s.bots.slice(0, PHONE_FACES).map((b, i) => (
              <span key={i} className="relative inline-flex">
                <ActFace act={b.presence === "working" || b.presence === "waiting" ? actOfPresence(b.presence) : undefined} size={22}>
                  <AgentAvatar role={b.name} manager icon={botIcon(b.name)} size={22} decorative className="ring-2 ring-background" />
                </ActFace>
              </span>
            ))}
          </span>
          <span className="sr-only">{SAY().managers(s.text)}</span>
        </a>
      )}
      <span className="max-sm:hidden">
        <Popover label={SAY().now} align="end" trigger={(p) => (
          <Tooltip side="bottom" content={`${SAY().now} (${SHORTCUT})${minimized ? SAY().minimized : ""}`}>
            <button type="button" {...p} {...{ [WORKING_TRIGGER_ATTR]: "" }} {...dock} aria-keyshortcuts="Alt+Shift+W"
              className={cn(ring, "relative pr-3 pl-1 font-medium whitespace-nowrap text-foreground hover:bg-surface-hover", LINK)}>
              {s.bots.length ? <FaceStack bots={s.bots} label={SAY().onNow} max={3} size={22} />
                : <AgentAvatar role="manager" manager size={22} decorative />}
              {s.text}
              {minimized && <span className="sr-only">{SAY().minimizedRead}</span>}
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
