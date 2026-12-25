import { useEffect } from "react";
import { SWITCH_SAY } from "@/components/managers.page.words.ts";
import { PageTabs } from "@/components/page.header.tsx";
import { hashHref } from "@/lib/hash.route.ts";

const TABS = [
  { id: "managers", path: "/managers" },
  { id: "live", path: "/live" },
  { id: "work", path: "/managers/work" },
] as const;
type View = (typeof TABS)[number]["id"];

/** Id prefix of the Managers / Live sessions tabs; the page body carries `${VIEW_TABS}-panel-<id>`. */
export const VIEW_TABS = "managers-view";

// Each tab is its own route, so the page (and the focused tab) remounts on a switch; remember which tab to focus again.
let refocus: View | null = null;

/** The tab to focus after a switch to `active` (once), else null. */
export function takeRefocus(active: View): View | null {
  const hit = refocus === active ? active : null;
  refocus = null;
  return hit;
}

/** Managers, Live sessions and Work overview as page tabs under the header (both live in the same nav slot); focus stays on the tab across the route change. */
export function ViewSwitch({ active }: { active: View }) {
  useEffect(() => { if (takeRefocus(active)) document.getElementById(`${VIEW_TABS}-tab-${active}`)?.focus(); }, [active]);
  const go = (id: View) => {
    if (id === active) return;
    refocus = id;
    location.hash = hashHref(TABS.find((t) => t.id === id)!.path);
  };
  const t = SWITCH_SAY();
  return <PageTabs tabs={TABS.map((tab) => ({ ...tab, label: t[tab.id] }))} value={active} onChange={go} label={t.label} idBase={VIEW_TABS} />;
}
