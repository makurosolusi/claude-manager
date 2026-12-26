import { ChevronDown, FileUp, Plus, Puzzle } from "lucide-react";
import { useAgentFilePicker } from "@/components/agentfile.install.button.tsx";
import { buttonVariants } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { pillClass, PillNav } from "@/components/ui/tabs.tsx";
import { AGENT_TABS, type AgentTab } from "@/lib/agents.owner.ts";
import { AGENTS_PATH } from "@/lib/agents.table.ts";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    sections: "Agent sections", add: "Add agent", create: "New agent", market: "Browse market", hire: "Hire from a plugin",
  },
  {
    sections: "Bagian agent", add: "Tambah agent", create: "Agent baru", market: "Lihat Market", hire: "Rekrut dari plugin",
  },
);

interface Props {
  tab: AgentTab;
  params: URLSearchParams;
  /** Agents per tab; undefined while loading. */
  counts?: Partial<Record<AgentTab, number>>;
}

/** Tab links of the Agents page. A tab starts with its own filters; the time range and the comparison stay. */
export function AgentsTabs({ tab, params, counts }: Props) {
  const keep = { range: params.get("range") ?? undefined, compare: params.get("compare") ?? undefined };
  const say = SAY();
  return (
    <PillNav label={say.sections} current={tab}>
      {AGENT_TABS.map((t) => (
        <a key={t.id} href={hashHref(AGENTS_PATH, { tab: t.id, ...keep })} aria-current={t.id === tab ? "page" : undefined} className={pillClass(t.id === tab)}>
          {t.label}{counts?.[t.id] !== undefined && <span className="ml-1.5 text-xs tabular-nums">{fmtInt(counts[t.id]!)}</span>}
        </a>
      ))}
    </PillNav>
  );
}

const MENU_ITEM = "flex min-h-11 w-full items-center gap-2 rounded-sm px-2 text-left text-sm outline-hidden hover:bg-accent focus-visible:bg-accent sm:min-h-8";

/** The page's one main action: every way to add an agent. Read-only keeps the two that only browse. */
export function AgentsAddMenu({ write, hireHref }: { write: boolean; hireHref: string }) {
  const say = SAY();
  const file = useAgentFilePicker();
  return (
    <>
      <Popover label={say.add} align="end" trigger={(t) => (
        <button type="button" {...t} className={cn(buttonVariants(), "max-sm:min-h-11")}>
          <Plus aria-hidden />{say.add}<ChevronDown aria-hidden />
        </button>
      )}>
        <div role="menu" aria-label={say.add} className="flex flex-col p-1">
          {write && <a role="menuitem" href="#/agents?new=1" className={MENU_ITEM}><Plus aria-hidden className="size-4" />{say.create}</a>}
          <a role="menuitem" href="#/market" className={MENU_ITEM}><NAV_ICON.market aria-hidden className="size-4" />{say.market}</a>
          <a role="menuitem" href={hireHref} className={MENU_ITEM}><Puzzle aria-hidden className="size-4" />{say.hire}</a>
          {write && (
            <button type="button" role="menuitem" className={MENU_ITEM} onClick={(e) => { e.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover(); file.pick(); }}>
              <FileUp aria-hidden className="size-4" />{file.label}
            </button>
          )}
        </div>
      </Popover>
      {file.input}
    </>
  );
}
