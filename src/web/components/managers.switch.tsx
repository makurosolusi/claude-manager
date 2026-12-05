import { PageTabs } from "@/components/page.header.tsx";
import { hashHref } from "@/lib/hash.route.ts";

const TABS = [
  { id: "managers", label: "Managers", path: "/managers" },
  { id: "live", label: "Live sessions", path: "/live" },
] as const;
type View = (typeof TABS)[number]["id"];

/** Id prefix of the Managers / Live sessions tabs; the page body carries `${VIEW_TABS}-panel-<id>`. */
export const VIEW_TABS = "managers-view";

/** Managers and Live sessions as page tabs under the header (both live in the same nav slot; each tab is its own route). */
export function ViewSwitch({ active }: { active: View }) {
  const go = (id: View) => { if (id !== active) location.hash = hashHref(TABS.find((t) => t.id === id)!.path); };
  return <PageTabs tabs={TABS} value={active} onChange={go} label="Managers and live sessions" idBase={VIEW_TABS} />;
}
