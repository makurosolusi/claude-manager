import { useEffect, useRef } from "react";
import { NeedsBadge }from "@/components/needs.badge.tsx";
import { DueBadge } from "@/components/reminders.badge.tsx";
import { ToolsTabNote, TOOLS_PATH } from "@/components/tools.tab.note.tsx";
import { cn } from "@/lib/cn.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { SECTION_ICON } from "@/lib/icon.map.ts";
import { rangeParam, type Range } from "@/lib/range.ts";
import { navPlace, shownTabs, stripFor, type NavItem } from "@/lib/shell.routes.ts";
import { useNavPresenceValue } from "@/lib/use.nav.presence.ts";

const LINK = "inline-flex min-h-11 shrink-0 items-center gap-1.5 px-4 text-sm outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-9";

/** The item's own count, shown on its first tab like the sidebar shows it on the item. */
function TabBadge({ item, tick }: { item: NavItem; tick: number }) {
  if (item.badge === "needs") return <NeedsBadge />;
  return item.badge === "reminders" ? <DueBadge tick={tick} /> : null;
}

/** The page's icon, then the label in a cell as wide as its bold form (an unseen copy), so the tabs do not move when another one turns bold. */
function TabLabel({ path, text }: { path: string; text: string }) {
  const Icon = SECTION_ICON[path];
  return (
    <>
      {Icon && <Icon aria-hidden className="size-4 shrink-0" />}
      <span className="grid justify-items-center">
        <span className="col-start-1 row-start-1">{text}</span>
        <span aria-hidden className="invisible col-start-1 row-start-1 font-semibold">{text}</span>
      </span>
    </>
  );
}

/** Scroll the strip sideways, at once, until its current link shows. Only `scrollLeft` moves, never the page. */
export function revealCurrent(strip: HTMLElement) {
  const current = strip.querySelector('[aria-current="page"]');
  if (!current) return;
  const box = strip.getBoundingClientRect();
  const link = current.getBoundingClientRect();
  if (link.right > box.right) strip.scrollLeft += link.right - box.right;
  else if (link.left < box.left) strip.scrollLeft -= box.left - link.left;
}

/**
 * The section strip above a page: links to the sibling pages of its sidebar item (Team: Managers, Agents, Divisions), plus the item's
 * action (Hire, Connect a device). A `<nav>` of links with `aria-current`, not a tablist, so it never nests in a page's own tabs. Nothing on record
 * pages and on untabbed items; one shown tab and no action also shows nothing.
 */
export function SectionTabs({ path, range, tick }: { path: string; range: Range; tick: number }) {
  const presence = useNavPresenceValue();
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = nav.current;
    if (!el) return;
    revealCurrent(el);
    if (typeof ResizeObserver === "undefined") return;
    // Badges and notes load after the strip and can push the current link out again.
    const watch = new ResizeObserver(() => revealCurrent(el));
    for (const child of el.children) watch.observe(child);
    return () => watch.disconnect();
  }, [path, presence]);
  const strip = stripFor(path);
  if (!strip) return null;
  const { item, tab } = strip;
  const tabs = shownTabs(item, presence, path);
  const action = item.action;
  if (tabs.length < 2 && !action) return null;
  const params = { range: rangeParam(range) };
  const place = navPlace(path);
  return (
    <nav ref={nav} aria-label={item.label} className="flex gap-1 overflow-x-auto border-b">
      {tabs.map((t, i) => {
        const here = t === tab;
        return (
          <a key={t.path} href={hashHref(t.path, params)} aria-current={here ? "page" : undefined}
            className={cn(LINK, "rounded-t-md", here ? "border-b-2 border-foreground font-semibold" : "text-muted-foreground hover:text-foreground")}>
            <TabLabel path={t.path} text={t.label} />
            {i === 0 && <TabBadge item={item} tick={tick} />}
            {t.path === TOOLS_PATH && <ToolsTabNote tick={tick} />}
          </a>
        );
      })}
      {action && (
        <a href={hashHref(action.path, { ...params, ...action.params })} aria-current={place?.item === item && !place.tab ? "page" : undefined}
          className={cn(LINK, "ml-auto rounded-t-md", place?.item === item && !place.tab ? "border-b-2 border-foreground font-semibold" : "text-muted-foreground hover:text-foreground")}>
          <TabLabel path={action.path} text={action.label} />
        </a>
      )}
    </nav>
  );
}
