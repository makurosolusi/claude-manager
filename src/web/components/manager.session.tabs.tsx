import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { words } from "../../lang/lang.ts";
import { DRAWER_WIDE } from "@/components/shell.drawer.tsx";
import { cn } from "@/lib/cn.ts";
import { parseHash, withParams } from "@/lib/hash.route.ts";
import { SELECTED_LINE } from "@/lib/selected.style.ts";
import { MANAGER_PANELS, nextTab, pageTabOf, shownTab, type PageTab } from "@/lib/manager.tabs.ts";

const canMatch = () => typeof matchMedia === "function";
const isWide = () => !canMatch() || matchMedia(DRAWER_WIDE).matches;
function onWidth(changed: () => void): () => void {
  if (!canMatch()) return () => {};
  const mq = matchMedia(DRAWER_WIDE);
  mq.addEventListener("change", changed);
  return () => mq.removeEventListener("change", changed);
}
const hashNow = () => (typeof location === "undefined" ? "" : location.hash);

export interface SessionTab { tab: PageTab; wide: boolean; setTab: (t: PageTab) => void }

/** The page's tab, from and to its address, and whether the chat has its own column (at least 1024px). */
export function useSessionTab(): SessionTab {
  const wide = useSyncExternalStore(onWidth, isWide, isWide);
  const [tab, set] = useState<PageTab>(() => pageTabOf(hashNow()));
  useEffect(() => {
    const read = () => set(pageTabOf(location.hash));
    addEventListener("hashchange", read);
    return () => removeEventListener("hashchange", read);
  }, []);
  const setTab = (t: PageTab) => {
    set(t); // at once: a prefilled composer must be visible before it takes focus
    location.hash = withParams(parseHash(location.hash), { tab: t === "chat" ? undefined : t });
  };
  return { tab: shownTab(tab, wide), wide, setTab };
}

export const tabId = (t: PageTab) => `manager-tab-${t}`;
export const panelId = (t: PageTab) => `manager-panel-${t}`;
const SAY = words(
  { tab: { chat: "Chat", team: "Team", timeline: "Timeline", memory: "Memory", abilities: "Abilities" }, terminal: "Terminal", region: "Manager", waiting: " waiting for you" },
  { tab: { chat: "Chat", team: "Tim", timeline: "Linimasa", memory: "Ingatan", abilities: "Kemampuan" }, terminal: "Terminal", region: "Manager", waiting: " menunggu Anda" },
);
const label = (t: PageTab, terminal: boolean) => (t === "chat" && terminal ? SAY().terminal : SAY().tab[t]);

interface Props extends SessionTab {
  /** Terminal mode: the Chat tab is called Terminal. */
  terminal: boolean;
  /** Cards waiting for the owner, shown on the Chat tab. */
  waiting: number;
}

/** Tab row with arrow keys, Home and End. */
export function SessionTabs({ tab, wide, setTab, terminal, waiting }: Props) {
  const refs = useRef<Partial<Record<PageTab, HTMLButtonElement | null>>>({});
  const tabs: readonly PageTab[] = wide ? MANAGER_PANELS : ["chat", ...MANAGER_PANELS];
  const onKeyDown = (e: React.KeyboardEvent) => {
    const next = nextTab(tabs, tab, e.key);
    if (!next) return;
    e.preventDefault();
    setTab(next);
    refs.current[next]?.focus();
  };
  return (
    <div role="tablist" aria-label={SAY().region} onKeyDown={onKeyDown} className="flex shrink-0 overflow-x-auto border-b px-2">
      {tabs.map((t) => (
        <button
          key={t}
          ref={(el) => { refs.current[t] = el; }}
          id={tabId(t)}
          type="button"
          role="tab"
          aria-selected={t === tab}
          aria-controls={t === tab ? panelId(t) : undefined}
          tabIndex={t === tab ? 0 : -1}
          onClick={() => setTab(t)}
          className={cn("min-h-11 shrink-0 border-b-2 px-3 text-sm font-medium whitespace-nowrap outline-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring", t === tab ? SELECTED_LINE : "border-transparent text-muted-foreground hover:text-foreground")}
        >
          {label(t, terminal)}
          {t === "chat" && waiting > 0 && <span className="ml-1 tabular-nums">({waiting}<span className="sr-only">{SAY().waiting}</span>)</span>}
        </button>
      ))}
    </div>
  );
}
