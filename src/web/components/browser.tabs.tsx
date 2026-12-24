import { useEffect, useState } from "react";
import { Plus, X } from "lucide-react";
import { cn } from "@/lib/cn.ts";
import { chromeTone } from "@/lib/browser.tone.ts";
import type { BrowserTab } from "@/lib/browser.view.ts";
import type { BrowserFeed } from "@/lib/use.browser.feed.ts";
import { words } from "../../lang/lang.ts";

export interface TabStripViewProps {
  tabs: BrowserTab[];
  /** True while this viewer holds control: tabs can be switched, closed and opened. */
  enabled: boolean;
  onSwitch: (tab: string) => void;
  onClose: (tab: string) => void;
  onNew: () => void;
  /** On the black stage (white text); otherwise the colours follow the theme. */
  onDark?: boolean;
}

const SAY = words(
  { newTab: "New tab", tabs: "Tabs", close: "Close tab", closeOf: (name: string) => `Close tab ${name}` },
  { newTab: "Tab baru", tabs: "Tab", close: "Tutup tab", closeOf: (name) => `Tutup tab ${name}` },
);

const tabName = (t: BrowserTab): string => t.title || t.url || SAY().newTab;

/** The tab strip as plain markup: one button per tab with a close button, and a plus for a new tab; while only watching, the tabs are labels and the close and plus buttons are left out. */
export function TabStripView({ tabs, enabled, onSwitch, onClose, onNew, onDark }: TabStripViewProps) {
  const tone = chromeTone(onDark);
  const light = tone.ghost;
  const say = SAY();
  return (
    <div role="tablist" aria-label={say.tabs}className="flex items-center gap-1 overflow-x-auto">
      {tabs.map((t) => (
        <div key={t.id} className={cn("flex min-w-0 max-w-56 items-center rounded-md border", tone.edge, t.active && tone.active)}>
          <button
            type="button"
            role="tab"
            aria-selected={t.active}
            disabled={!enabled}
            title={tabName(t)}
            className={cn("min-w-0 flex-1 truncate px-2 py-1 text-left text-xs disabled:cursor-default", light)}
            onClick={() => onSwitch(t.id)}
          >
            {tabName(t)}
          </button>
          {enabled && (
            <button type="button" aria-label={say.closeOf(tabName(t))} title={say.close} className={cn("rounded p-1", light)} onClick={() => onClose(t.id)}>
              <X aria-hidden className="size-3" />
            </button>
          )}
        </div>
      ))}
      {enabled && (
        <button type="button" aria-label={say.newTab} title={say.newTab} className={cn("rounded p-1", light)} onClick={onNew}>
          <Plus aria-hidden className="size-4" />
        </button>
      )}
    </div>
  );
}

export interface TabStripProps {
  feed: BrowserFeed | null;
  id: string;
  enabled: boolean;
  onDark?: boolean;
}

/** The big view's tab strip: follows the session's `bstate.tabs` (a popup's tab shows up and turns active there) and sends `btab`. Hidden until the first `bstate`. */
export function TabStrip({ feed, id, enabled, onDark }: TabStripProps) {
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
      onDark={onDark}
      onSwitch={(tab) => void feed?.tab(id, "switch", tab)}
      onClose={(tab) => void feed?.tab(id, "close", tab)}
      onNew={() => void feed?.tab(id, "new")}
    />
  );
}
