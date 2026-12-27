import { useEffect, useRef, useState } from "react";
import { words } from "../../lang/lang.ts";
import type { WorkerView } from "../../host/workers.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { ManagerAvatar } from "@/components/manager.avatar.tsx";
import { setCompanionMinimized, useCompanionMode } from "@/components/companion.layer.tsx";
import { ProjectName } from "@/components/name.mark.tsx";
import { botIcon, botName } from "@/lib/bot.persona.ts";
import { CENTRAL_NAME, centralHref, centralOf } from "@/lib/central.ts";
import { listWorkers } from "@/lib/workers.client.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { withWorkers, workingTree, type MenuProject } from "@/lib/presence.menu.ts";
import { listRoots, type WorkspaceRoot } from "@/lib/workspace.client.ts";

/** How often the open menu reads the workers again. */
export const MENU_POLL_MS = 5000;
const LINK = "rounded-sm outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

const SAY = words(
  { nothing: "Nothing running", workingFor: (call: string) => `Working for ${call}`, again: "Show the companion again", show: "Show companion", all: "All managers" },
  { nothing: "Tidak ada yang berjalan", workingFor: (call) => `Bekerja untuk ${call}`, again: "Tampilkan pendamping lagi", show: "Tampilkan pendamping", all: "Semua manager" },
);

/** Workers of the managers that have some running, read while the menu is open and again every few seconds. */
function useMenuWorkers(managers: readonly ManagerRow[]): Record<string, WorkerView[]> {
  const [workers, setWorkers] = useState<Record<string, WorkerView[]>>({});
  const ids = withWorkers(managers).map((m) => m.id).join(",");
  useEffect(() => {
    let live = true;
    const reading = new Set<string>(); // one read at a time per manager, so a slow one holds up no other
    const load = () => {
      for (const id of ids ? ids.split(",") : []) {
        if (reading.has(id)) continue;
        reading.add(id);
        // A manager whose list fails to load keeps its last rows; the row still shows it is working.
        void listWorkers(id).then((r) => live && setWorkers((w) => ({ ...w, [id]: r.workers })), () => undefined).finally(() => reading.delete(id));
      }
    };
    load();
    const stop = startVisiblePoll(load, MENU_POLL_MS);
    return () => { live = false; stop(); };
  }, [ids]);
  return workers;
}

/** The list itself: project → manager (call name and animal) → running workers. Rows with an href open that chat in Workspace. */
export function WorkingList({ tree, onNavigate }: { tree: readonly MenuProject[]; onNavigate?: () => void }) {
  if (!tree.length) return <p className="px-4 py-3 text-sm text-muted-foreground">{SAY().nothing}</p>;
  return (
    <ul className="flex flex-col py-1">
      {tree.map((p) => (
        <li key={p.key} className="px-1">
          <a href={p.href} onClick={onNavigate} className={`${LINK} block truncate px-3 pt-2 text-xs font-medium tracking-wide text-fg-subtle uppercase hover:text-foreground`}><ProjectName name={p.name} className="flex" /></a>
          <ul className="flex flex-col">
            {p.managers.map((m) => (
              <li key={m.id}>
                <a href={m.href} onClick={onNavigate} className={`${LINK} flex min-h-9 items-center gap-2 px-3 text-sm hover:bg-surface-hover max-sm:min-h-11`}>
                  <ManagerAvatar animal={m.animal} call={m.call} name size={20} state="working" className="text-foreground" />
                </a>
                {m.workers.length > 0 && (
                  <ul aria-label={SAY().workingFor(m.call)} className="flex flex-col gap-1 pr-3 pb-1 pl-10">
                    {m.workers.map((w) => (
                      <li key={w.id} className="flex min-w-0 items-center gap-2 text-xs">
                        <AgentAvatar role={w.role} icon={botIcon(w.role)} size={16} decorative />
                        <span className="shrink-0 font-medium">{botName(w.role)}</span>
                        <span className="min-w-0 flex-1 truncate text-muted-foreground" title={w.title}>{w.title}</span>
                        <span className="shrink-0 text-muted-foreground tabular-nums">{w.elapsed}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

function LiveList({ managers, onNavigate }: { managers: readonly ManagerRow[]; onNavigate: () => void }) {
  const now = useNow(SECOND_TICK_MS);
  const workers = useMenuWorkers(managers);
  const [roots, setRoots] = useState<readonly WorkspaceRoot[]>([]);
  useEffect(() => { listRoots().then(setRoots, () => undefined); }, []);
  return <WorkingList tree={workingTree(managers, workers, roots, now)} onNavigate={onNavigate} />;
}

/** Central first in the menu (T-879): the row opens Central's page; while the companion is minimized a button brings it back. */
export function CentralItem({ central, minimized, onNavigate }: { central: ManagerRow | null; minimized: boolean; onNavigate?: () => void }) {
  const row = `${LINK} flex min-h-9 items-center gap-2 px-4 text-sm hover:bg-surface-hover max-sm:min-h-11`;
  return (
    <div className="flex items-stretch border-b py-1">
      <a href={centralHref(central?.id)} onClick={onNavigate} className={`${row} min-w-0 flex-1`}>
        <AgentAvatar role="manager" manager size={20} decorative /><span className="font-medium">{CENTRAL_NAME}</span>
      </a>
      {minimized && (
        <button type="button" title={SAY().again} onClick={() => { setCompanionMinimized(false); onNavigate?.(); }} className={`${row} text-xs text-muted-foreground`}>
          {SAY().show}
        </button>
      )}
    </div>
  );
}

/** Body of the pill's popover: Central first, then what runs where (read only while the popover is open). */
export function WorkingMenu({ managers }: { managers: readonly ManagerRow[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const minimized = useCompanionMode() === "min";
  useEffect(() => {
    const pop = ref.current?.closest<HTMLElement>("[popover]");
    if (!pop) return;
    const on = (e: Event) => setOpen((e as ToggleEvent).newState === "open");
    pop.addEventListener("toggle", on);
    return () => pop.removeEventListener("toggle", on);
  }, []);
  const close = () => ref.current?.closest<HTMLElement>("[popover]")?.hidePopover?.();
  return (
    <div ref={ref} className="w-80 max-w-full">
      <CentralItem central={centralOf(managers) ?? null} minimized={minimized} onNavigate={close} />
      {open && <LiveList managers={managers} onNavigate={close} />}
      <a href="#/managers" onClick={close} className={`${LINK} block border-t px-4 py-2 text-xs text-muted-foreground hover:text-foreground max-sm:py-3`}>{SAY().all}</a>
    </div>
  );
}
