import { useEffect, useState } from "react";
import type { ManagerRow } from "../../server/managers.types.ts";
import { FaceStack, type StackBot } from "@/components/face.stack.tsx";
import { presenceOf, type Presence } from "@/lib/bot.persona.ts";
import { cn } from "@/lib/cn.ts";
import { plural } from "@/lib/format.ts";
import { listManagers } from "@/lib/managers.client.ts";
import { LIST_POLL_MS } from "@/lib/managers.live.ts";
import { managerStatus } from "@/lib/managers.status.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";

const ORDER: Presence[] = ["working", "waiting", "idle"];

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
    bots: on.map((x) => ({ name: "manager", manager: true, presence: x.presence })),
    text: workers ? `${head} · ${plural(workers, "worker")}` : head,
    live: working > 0 || workers > 0,
  };
}

/** Top-bar presence: faces of the managers that are on, "2 working · 3 workers", linking to Managers. Polls while the tab is visible; hidden when none is on or the host is down. */
export function PresencePill() {
  const [managers, setManagers] = useState<ManagerRow[]>([]);
  useEffect(() => {
    let live = true;
    const load = () => listManagers().then((r) => { if (live) setManagers(r.managers); }, () => { if (live) setManagers([]); });
    void load();
    const stop = startVisiblePoll(load, LIST_POLL_MS);
    return () => { live = false; stop(); };
  }, []);
  const s = presenceSummary(managers, Date.now());
  if (!s.bots.length) return null;
  return (
    <span className={cn("inline-flex h-8 items-center gap-2 rounded-full border pr-3 pl-1 text-xs max-sm:pr-1", s.live && "border-tone-info/40 bg-tone-info/5")}>
      <FaceStack bots={s.bots} label="Managers on now" max={3} size={22} live={s.live} />
      <a href="#/managers" className="rounded-sm font-medium whitespace-nowrap text-foreground outline-hidden hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:hidden">
        {s.text}
      </a>
    </span>
  );
}
