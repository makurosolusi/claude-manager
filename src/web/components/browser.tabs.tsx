import { useEffect, useState } from "react";
import { Plus, X } from "lucide-react";
import { cn } from "@/lib/cn.ts";
import type { BrowserTab } from "@/lib/browser.view.ts";
import type { BrowserFeed } from "@/lib/use.browser.feed.ts";

export interface TabStripViewProps {
  tabs: BrowserTab[];
  /** True while this viewer holds control: tabs can be switched, closed and opened. */
  enabled: boolean;
  onSwitch: (tab: string) => void;
  onClose: (tab: string) => void;
  onNew: () => void;
}

const tabName = (t: BrowserTab): string => t.title || t.url || "New tab";

/** The tab strip as plain markup: one button per tab with a close button, and a plus for a new tab. */
export function TabStripView({ tabs, enabled, onSwitch, onClose, onNew }: TabStripViewProps) {
  const light = "text-white hover:bg-white/10";
  return (
    <div role="tablist" aria-label="Tabs" className="flex items-center gap-1 overflow-x-auto">
      {tabs.map((t) => (
        <div key={t.id} className={cn("flex min-w-0 max-w-56 items-center rounded-md border border-white/20", t.active && "bg-white/15")}>
          <button
            type="button"
            role="tab"
            aria-selected={t.active}
            disabled={!enabled}
            title={enabled ? tabName(t) : `${tabName(t)} (take over first)`}
            className={cn("min-w-0 flex-1 truncate px-2 py-1 text-left text-xs disabled:cursor-default", light)}
            onClick={() => onSwitch(t.id)}
          >
            {tabName(t)}
          </button>
          <button type="button" disabled={!enabled} aria-label={`Close tab ${tabName(t)}`} title="Close tab" className={cn("rounded p-1 disabled:opacity-40", light)} onClick={() => onClose(t.id)}>
            <X aria-hidden className="size-3" />
          </button>
        </div>
      ))}
      <button type="button" disabled={!enabled} aria-label="New tab" title={enabled ? "New tab" : "New tab (take over first)"} className={cn("rounded p-1 disabled:opacity-40", light)} onClick={onNew}>
        <Plus aria-hidden className="size-4" />
      </button>
    </div>
  );
}

export interface TabStripProps {
  feed: BrowserFeed | null;
  id: string;
  enabled: boolean;
}

/** The big view's tab strip: follows the session's `bstate.tabs` (a popup's tab shows up and turns active there) and sends `btab`. Hidden until the first `bstate`. */
export function TabStrip({ feed, id, enabled }: TabStripProps) {
  const [tabs, setTabs] = useState<BrowserTab[]>(() => feed?.state(id)?.tabs ?? []);
  useEffect(() => {
    setTabs(feed?.state(id)?.tabs ?? []);
    const off = feed?.on("state", (s) => { if (s.id === id) setTabs(s.tabs ?? []); });
    return () => off?.();
  }, [feed, id]);
  if (tabs.length === 0) return null;
  return (
    <TabStripView
      tabs={tabs}
      enabled={enabled}
      onSwitch={(tab) => void feed?.tab(id, "switch", tab)}
      onClose={(tab) => void feed?.tab(id, "close", tab)}
      onNew={() => void feed?.tab(id, "new")}
    />
  );
}
