import { useId } from "react";
import { isMac } from "@/components/command.palette.tsx";
import { NeedsBadge } from "@/components/needs.badge.tsx";
import { DueBadge } from "@/components/reminders.badge.tsx";
import { NavLiveBadge, navLiveText } from "@/components/nav.live.badge.tsx";
import { SidebarFooter } from "@/components/shell.sidebar.footer.tsx";
import { useWide } from "@/components/shell.status.bar.tsx";
import { centralWaiting } from "@/lib/central.ts";
import { fmtInt } from "@/lib/format.ts";
import { useManagerRows } from "@/lib/managers.list.store.ts";
import { useNeeds } from "@/lib/needs.store.ts";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import type { SyncMeta } from "../../server/dashboard.types.ts";
import { RobotFace } from "@/bots/index.ts";
import { cn } from "@/lib/cn.ts";
import { ScrollFade } from "@/components/ui/scroll.fade.tsx";
import { hashHref } from "@/lib/hash.route.ts";
import { SHELL_ICON, UI_ICON } from "@/lib/icon.map.ts";
import { rangeParam, type Range } from "@/lib/range.ts";
import type { NavLive } from "@/lib/nav.live.ts";
import { useNavLive } from "@/lib/use.nav.live.ts";
import { useNavPresence } from "@/lib/use.nav.presence.ts";
import { workspaceNavHref } from "@/lib/workspace.restore.ts";
import { activeNav, itemShown, NAV_GROUPS, SETTINGS_NAV, shownTabs, type NavItem } from "@/lib/shell.routes.ts";
import { Z } from "@/lib/layers.ts";
import { words } from "../../lang/lang.ts";

const FOCUS = "focus-ring-inset";

const SAY = words(
  { main: "Main", search: "Search", menu: "Menu", expand: "Expand sidebar", collapse: "Collapse sidebar", home: "claude-manager, Workspace", centralWaits: (n: number) => `${n} waiting for you` },
  { main: "Utama", search: "Cari", menu: "Menu", expand: "Lebarkan sidebar", collapse: "Ciutkan sidebar", home: "claude-manager, Workspace", centralWaits: (n) => `${fmtInt(n)} menunggu Anda` },
);

/** What waits for the owner from Central itself, on its menu entry; nothing at zero. */
function CentralBadge({ className }: { className: string }) {
  const n = centralWaiting(useManagerRows() ?? [], useNeeds().view?.items ?? []);
  if (!n) return null;
  return (
    <span aria-label={SAY().centralWaits(n)} data-central-waits="" className={cn("inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-tone-danger px-1 text-[10px] leading-none font-semibold text-white tabular-nums dark:text-background", className)}>
      {n > 99 ? "99+" : n}
    </span>
  );
}

function NavLink({ item, active, range, rail, tall, dense, hint, tick = 0, live, to }: { item: NavItem; active: boolean; range: Range; rail?: boolean; tall?: boolean; dense?: boolean; hint?: string; tick?: number; live?: NavLive; to?: string }) {
  const badge = rail ? "absolute top-1 right-1.5" : "ml-auto";
  const link = (
    <a
      href={item.path === "/workspace" ? (active ? location.hash : workspaceNavHref({ range: rangeParam(range) })) : hashHref(to ?? item.path, { range: rangeParam(range) })}
      aria-current={active ? "page" : undefined}
      aria-keyshortcuts={hint ? "Meta+, Control+," : undefined}
      className={cn(
        "relative flex w-full items-center gap-2.5 text-[13px]", tall ? "min-h-11" : dense && !rail ? "h-8 rounded-md" : "h-9", rail ? "justify-center" : "px-3", FOCUS,
        active ? "bg-foreground/10 font-semibold text-foreground" : "text-muted-foreground hover:bg-surface-hover hover:text-foreground",
      )}
    >
      <item.icon aria-hidden className="size-4 shrink-0" />
      <span className={rail ? "sr-only" : "truncate"}>{item.label}</span>
      {hint && !rail && <kbd aria-hidden className={cn("ml-auto max-lg:hidden font-sans text-[11px]", active ? "text-muted-foreground" : "text-fg-subtle")}>{hint}</kbd>}
      {live && <NavLiveBadge live={live} rail={rail} className={rail ? "absolute right-1.5 bottom-1.5" : "ml-auto"} />}
      {item.badge === "needs" &&<NeedsBadge className={badge} />}
      {item.badge === "reminders" && <DueBadge tick={tick} className={badge} />}
      {item.path === "/central" && <CentralBadge className={badge} />}
    </a>
  );
  // Rail: the label is sr-only, so show it in a tooltip on hover and keyboard focus.
  return rail ? <Tooltip side="right" className="w-full" content={`${item.label}${live ? `, ${navLiveText(live)}` : ""}${hint ? ` (${hint})` : ""}`}>{link}</Tooltip> : link;
}

/** Refresh tick of the nav counts: changes when the server saw new data. */
export const navTick = (meta: SyncMeta | undefined): number => Date.parse(meta?.changed_at ?? "") || 0;

/** Main navigation: a heading and a list of links per group. `rail` hides labels (sr-only), `tall` makes 44px rows for the drawer. */
export function NavGroups({ path, range, rail, tall, tick }: { path: string; range: Range; rail?: boolean; tall?: boolean; tick?: number }) {
  const id = useId();
  const active = activeNav(path);
  const live = useNavLive(tick ?? 0);
  const presence = useNavPresence(tick ?? 0);
  const groups = NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((item) => itemShown(item, presence, path)) })).filter((g) => g.items.length > 0);
  return (
    <ScrollFade axis="y" className="relative min-h-0 flex-1 overscroll-contain">
    <nav aria-label={SAY().main} className="py-2">
      {groups.map((g, i) => (
        <div key={g.id} className={cn(i > 0 && (rail ? "mt-2 border-t pt-2" : "mt-3"))}>
          <h2 id={`${id}-${g.id}`} className={rail ? "sr-only" : "px-3 pb-1 text-[11px] font-medium tracking-wide text-fg-subtle uppercase"}>{g.label}</h2>
          <ul aria-labelledby={`${id}-${g.id}`} className="flex flex-col">
            {g.items.map((item) => (
              <li key={item.path}><NavLink item={item} active={item.path === active} range={range} rail={rail} tall={tall} tick={tick} live={live[item.path]} to={shownTabs(item, presence, path)[0]?.path} /></li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
    </ScrollFade>
  );
}

/** The pinned Settings link with its ⌘, / Ctrl+, hint, for the sidebar and drawer footers (32px rows; 44px with `tall`). */
export const SettingsLink = ({ path, range, rail, tall }: { path: string; range: Range; rail?: boolean; tall?: boolean }) =>
  <NavLink item={SETTINGS_NAV} active={activeNav(path) === SETTINGS_NAV.path} range={range} rail={rail} tall={tall} dense={!tall} hint={isMac() ? "⌘," : "Ctrl+,"} />;

/** The way to everything else: opens the palette (⌘K). Icon only in the rail, where the label is a tooltip; 44px rows in the drawer. */
export function SearchRow({ onSearch, rail, tall }: { onSearch: () => void; rail?: boolean; tall?: boolean }) {
  const t = SAY();
  const button = (
    <button type="button" aria-label={t.search} aria-keyshortcuts="Control+K Meta+K" onClick={onSearch}
      className={cn("flex w-full items-center gap-2.5 rounded-md border text-[13px] text-muted-foreground hover:bg-surface-hover hover:text-foreground", tall ? "min-h-11" : "h-8", rail ? "justify-center" : "px-2.5", FOCUS)}>
      <UI_ICON.search aria-hidden className="size-4 shrink-0" />
      {!rail && <span className="truncate">{t.search}</span>}
      {!rail && <kbd aria-hidden className="ml-auto font-sans text-[11px] text-fg-subtle">{isMac() ? "⌘K" : "Ctrl K"}</kbd>}
    </button>
  );
  return <div className={cn("shrink-0 pt-2", rail ? "px-2" : "px-3")}>{rail ? <Tooltip side="right" className="w-full" content={`${t.search} (${isMac() ? "⌘K" : "Ctrl K"})`}>{button}</Tooltip> : button}</div>;
}

interface Props { path: string; range: Range; rail: boolean; canToggle: boolean; onToggle: () => void; meta: SyncMeta | undefined; onSearch: () => void }

/** Collapse / expand, at the top beside the logo (⌘\ or Ctrl+\ does the same). */
function CollapseButton({ rail, onToggle }: { rail: boolean; onToggle: () => void }) {
  const Icon = rail ? SHELL_ICON.expand : SHELL_ICON.collapse;
  const label = rail ? SAY().expand : SAY().collapse;
  return (
    <Tooltip side={rail ? "right" : "bottom"} content={`${label} (${isMac() ? "⌘\\" : "Ctrl+\\"})`}>
      <button
        type="button" aria-label={label} aria-expanded={!rail} aria-keyshortcuts="Meta+\ Control+\" onClick={onToggle}
        className={cn("inline-flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-surface-hover hover:text-foreground", FOCUS)}
      >
        <Icon aria-hidden className="size-4" />
      </button>
    </Tooltip>
  );
}

/** Desktop sidebar (lg and up): 56px rail or 240px expanded, sticky to the viewport height. Collapsed, the top holds the logo (Workspace) over the expand button. */
export function Sidebar({ path, range, rail, canToggle, onToggle, meta, onSearch }: Props) {
  const wide = useWide();
  return (
    <aside className={cn(`sticky top-0 ${Z.nav} hidden h-[calc(100dvh-var(--status-bar))] shrink-0 flex-col border-r bg-background lg:flex`, rail ? "w-14" : "w-60")} aria-label={SAY().menu}>
      <div className={cn("flex shrink-0 items-center border-b", rail ? "flex-col justify-center gap-1 py-2" : "h-12 pr-2")}>
        <a href={workspaceNavHref({ range: rangeParam(range) })} aria-label={rail ? SAY().home : undefined}
          className={cn("flex min-w-0 flex-1 items-center gap-2 px-5", rail && "size-9 flex-none justify-center rounded-md px-0 hover:bg-surface-hover", !rail && "h-full", FOCUS)}>
          <RobotFace size={20} title="claude-manager" className="shrink-0" />
          <span className={cn("truncate font-mono text-[13px] font-semibold", rail && "sr-only")}>claude-manager</span>
        </a>
        {canToggle && <CollapseButton rail={rail} onToggle={onToggle} />}
      </div>
      <SearchRow onSearch={onSearch} rail={rail} />
      <NavGroups path={path} range={range} rail={rail} tick={navTick(meta)} />
      <SidebarFooter rail={rail} slim={wide} meta={meta}><SettingsLink path={path} range={range} rail={rail} /></SidebarFooter>
    </aside>
  );
}
