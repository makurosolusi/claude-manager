import { NeedsBadge } from "@/components/needs.badge.tsx";
import { DueBadge } from "@/components/reminders.badge.tsx";
import { NavLiveBadge } from "@/components/nav.live.badge.tsx";
import { cn } from "@/lib/cn.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { rangeParam, type Range } from "@/lib/range.ts";
import { INBOX_PATH, navPlace, shownTabs, stripFor, type NavItem } from "@/lib/shell.routes.ts";
import { useFeedbackNew, useWaitingMessages } from "@/lib/use.nav.live.ts";
import { useNavPresenceValue } from "@/lib/use.nav.presence.ts";

const LINK = "inline-flex min-h-11 shrink-0 items-center gap-1.5 px-4 text-sm outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-9";
function WaitingBadge({ tick }: { tick: number }) {
  const count = useWaitingMessages(tick);
  return count > 0 ? <NavLiveBadge live={{ count, word: "waiting", pulse: false }} /> : null;
}

function FeedbackBadge({ tick }: { tick: number }) {
  const count = useFeedbackNew(tick);
  return count > 0 ? <NavLiveBadge live={{ count, word: "new", pulse: false }} /> : null;
}

/** The item's own count, shown on its first tab like the sidebar shows it on the item. */
function TabBadge({ item, tick }: { item: NavItem; tick: number }) {
  if (item.badge === "needs") return <NeedsBadge />;
  if (item.badge === "reminders") return <DueBadge tick={tick} />;
  return item.path === INBOX_PATH ? <WaitingBadge tick={tick} /> : null;
}

/**
 * The section strip above a page: links to the sibling pages of its sidebar item (Team: Managers, Agents, Divisions), plus the item's
 * action (Hire, Connect a device). A `<nav>` of links with `aria-current`, not a tablist, so it never nests in a page's own tabs. Nothing on record
 * pages and on untabbed items; one shown tab and no action also shows nothing.
 */
export function SectionTabs({ path, range, tick }: { path: string; range: Range; tick: number }) {
  const presence = useNavPresenceValue();
  const strip = stripFor(path);
  if (!strip) return null;
  const { item, tab } = strip;
  const tabs = shownTabs(item, presence, path);
  const action = item.action;
  if (tabs.length < 2 && !action) return null;
  const params = { range: rangeParam(range) };
  const place = navPlace(path);
  return (
    <nav aria-label={item.label} className="flex gap-1 overflow-x-auto border-b">
      {tabs.map((t, i) => {
        const here = t === tab;
        return (
          <a key={t.path} href={hashHref(t.path, params)} aria-current={here ? "page" : undefined}
            className={cn(LINK, "rounded-t-md", here ? "border-b-2 border-foreground font-semibold" : "text-muted-foreground hover:text-foreground")}>
            {t.label}
            {i === 0 && <TabBadge item={item} tick={tick} />}
            {t.showWhen === "feedback" && <FeedbackBadge tick={tick} />}
          </a>
        );
      })}
      {action && (
        <a href={hashHref(action.path, { ...params, ...action.params })} aria-current={place?.item === item && !place.tab ? "page" : undefined}
          className={cn(LINK, "ml-auto rounded-t-md", place?.item === item && !place.tab ? "border-b-2 border-foreground font-semibold" : "text-muted-foreground hover:text-foreground")}>
          {action.label}
        </a>
      )}
    </nav>
  );
}
