import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useState } from "react";
import { AgentFileHost } from "@/components/agentfile.dialog.tsx";
import { CommandPalette } from "@/components/command.palette.tsx";
import { costNote } from "@/components/cost.cell.tsx";
import { FeedbackBanner } from "@/components/feedback.banner.tsx";
import { Keep } from "@/components/keep.tsx";
import { OfflineNotice } from "@/components/install.app.tsx";
import { SleepAmbience } from "@/components/sleep.ambience.tsx";
import { ShowOffers } from "@/components/show.toast.tsx";
import { CompanionLayer } from "@/components/companion.layer.tsx";
import { lazyPage } from "@/lib/lazy.page.tsx";
import { SpeechControls, SpeechLine } from "@/components/speech.controls.tsx";
import { Drawer, SHELL_MENU_EVENT } from "@/components/shell.drawer.tsx";
import { SectionTabs } from "@/components/shell.section.tabs.tsx";
import { navTick, Sidebar } from "@/components/shell.sidebar.tsx";
import { StatusBar } from "@/components/shell.status.bar.tsx";
import { useWide } from "@/lib/workspace.use.ts";
import { Topbar } from "@/components/shell.topbar.tsx";
import { SelectionToolbar } from "@/components/selection.toolbar.tsx";
import { ViewAge } from "@/components/view.age.tsx";
import { WhatsnewToast } from "@/components/whatsnew.toast.tsx";
import { bindNote } from "@/lib/app.bind.ts";
import { useApi } from "@/lib/api.client.ts";
import { restoreScroll } from "@/lib/scroll.keep.ts";
import { useSocketLine } from "@/lib/line.ts";
import { useManagersSocket } from "@/lib/use.managers.ts";
import { useViewClear } from "@/lib/view.clear.use.ts";
import { setDivisionOrder } from "@/lib/division.persona.ts";
import type { DivisionsResponse } from "../server/divisions.types.ts";
import { isChatPath, useHashRoute } from "@/lib/hash.route.ts";
import { useLang } from "@/lib/lang.use.ts";
import { words } from "../lang/lang.ts";

// All float above the page and show nothing until something happens: downloaded right after first paint (lazy.page.tsx).
const PeerNotices = lazyPage("PeerNotices", () => import("@/components/peer.notice.tsx").then((m) => m.PeerNotices), { quiet: true });
const SkipNotice = lazyPage("SkipNotice", () => import("@/components/skip.notice.tsx").then((m) => m.SkipNotice), { quiet: true });
const DriveLayer = lazyPage("DriveLayer", () => import("@/components/drive.layer.tsx").then((m) => m.DriveLayer), { quiet: true });
const RecordingPill = lazyPage("RecordingPill", () => import("@/components/recording.pill.tsx").then((m) => m.RecordingPill), { quiet: true });
const UpdateDialog = lazyPage("UpdateDialog", () => import("@/components/update.dialog.tsx").then((m) => m.UpdateDialog), { quiet: true });

const SKIP_SAY = words({ skip: "Skip to content" }, { skip: "Lompat ke isi" });
import { DOCK_VAR } from "@/lib/notes.float.use.ts";
import { parseRange, sinceFor } from "@/lib/range.ts";
import { PALETTE_INIT, paletteReducer } from "@/lib/palette.state.ts";
import { settingsHref } from "@/lib/settings.routes.ts";
import { INBOX_PATH, shellShortcut, showsCost } from "@/lib/shell.routes.ts";
import { useSidebar } from "@/lib/sidebar.prefs.ts";
import { readLastRoot } from "@/lib/workspace.restore.ts";
import { isWorkingShortcut, openWorkingMenu } from "@/lib/presence.menu.ts";
import { loadShortcuts } from "@/lib/shortcuts.keys.ts";
import { useAppBadge } from "@/lib/app.badge.ts";
import { useSoundRing } from "@/lib/sound.ring.ts";
import { useTabStatus } from "@/lib/tab.status.use.ts";
import { useVoiceSeen } from "@/lib/use.voice.seen.ts";
import { useVoiceClips } from "@/lib/voice.browser.ts";
import { startWake } from "@/lib/wake.app.ts";
import { WakeNotice } from "@/components/wake.notice.tsx";
import { ReplyNotice } from "@/components/reply.notice.tsx";
import { useSyncMeta, withPollError } from "@/lib/sync.meta.ts";
import { renderPage } from "./app.routes.tsx";
import { isRequestsTimeline } from "@/lib/tasks.route.ts";
import { cn } from "@/lib/cn.ts";
import { filtersOf } from "@/lib/tasks.view.ts";
import { Z } from "@/lib/layers.ts";

/** Settings › Feedback shows the queue itself, so the feedback banner stays off there. */
const FEEDBACK_SETTINGS_PATH = "/settings/feedback";
/** Chat pages (Workspace, Central) held while another page shows; 0 keeps none. */
const KEPT_CHAT_PAGES = 2;
/** Tells the app window's "not running" line about a lost line: reads wait for the line, so none of them fails any more. */
const NO_ANSWER = new TypeError("the dashboard does not answer");
/** Pages with the shell around them that speak Indonesian; the others are still English there. */
const IN_ID: ReadonlySet<string> = new Set(["/tasks", "/requests", "/managers"]);

/**
 * What a timeline page adds to the shell: it keeps the header and footer but, from `sm` up, is as high as the window, so the
 * chart takes what is left and is the one thing that scrolls. On a window too low for that the page scrolls again.
 */
export function tallClasses(path: string, params: URLSearchParams) {
  const tall = path === "/requests" ? isRequestsTimeline(params) : path === "/tasks" && filtersOf(params).mode === "timeline";
  return {
    column: tall && "sm:h-[calc(100dvh-var(--status-bar))] sm:min-h-[40rem]",
    main: tall && "sm:min-h-0 sm:flex-1 sm:[&>*:not(:last-child)]:shrink-0",
    footer: tall && "sm:shrink-0",
  };
}

/**
 * The foot of a page: the cost note on cost pages, and the address it was opened on. A wide window has the status bar right
 * below, whose system popover carries the address, so there the footer holds the cost note alone, or is not there at all.
 */
export function PageFooter({ wide, cost, className }: { wide: boolean; cost: boolean; className?: string }) {
  if (wide && !cost) return null;
  return (
    <footer className={cn(!wide && "border-t", className)}>
      <div className="mx-auto flex w-full max-w-[1280px] flex-wrap justify-between gap-x-6 gap-y-1 px-4 py-4 text-xs text-fg-subtle sm:px-6">
        {cost ? <span>{costNote()}</span> : <span />}
        {!wide && <span>{bindNote(location.hostname, location.port)}</span>}
      </div>
    </footer>
  );
}

/** Dashboard shell: sidebar (drawer on phones), sticky top bar (breadcrumb, presence, range, status), page switch, footer (the cost note only on cost pages). The page scrolls on the window. */
export function App() {
  useTabStatus();
  useAppBadge();
  useEffect(loadShortcuts, []);
  useEffect(startWake, []);
  const route = useHashRoute();
  const { path, params } = route;
  const { meta, error, dataVersion } = useSyncMeta();
  const lang = useLang(); // the one subscriber: its redraw reaches every component that is not a memo
  const range = parseRange(params.get("range"));
  // dataVersion moves the window forward when new data lands, so "last 24h" stays current.
  const since = useMemo(() => sinceFor(range), [range, dataVersion]);
  const { tiers, roles } = meta ?? {};
  const sidebar = useSidebar();
  const wide = useWide();
  const [menu, setMenu] = useState(false);
  const [palette, dispatchPalette] = useReducer(paletteReducer, PALETTE_INIT);
  useVoiceSeen();
  useSoundRing();
  const voice = useVoiceClips();
  const closeMenu = useCallback(() => setMenu(false), []);
  const openPalette = useCallback(() => dispatchPalette({ type: "open" }), []);
  // The Workspace has no top bar on phones; its rail's Menu button asks the shell for the drawer.
  useEffect(() => {
    const open = () => setMenu(true);
    addEventListener(SHELL_MENU_EVENT, open);
    return () => removeEventListener(SHELL_MENU_EVENT, open);
  }, []);
  const shownMeta = withPollError(meta, error);
  // Division managers' nicknames and faces depend on which divisions exist; set the order before any page renders a manager.
  const divisions = useApi<DivisionsResponse>("/api/divisions", {}, dataVersion).data?.items;
  if (divisions) setDivisionOrder(divisions.filter((d) => !d.implicit).map((d) => d.id));
  // A chat page (Workspace, Central) is an app of its own: icon-only sidebar, no top bar or footer, and it owns the whole height.
  const full = isChatPath(path);
  // The Inbox keeps the shell but fills the rest of the window: its panes scroll, the page does not, so no footer either.
  const fill = path === INBOX_PATH;
  const tall = tallClasses(path, params);
  const page = renderPage(route, { since, range, dataVersion, tiers, roles });
  const canToggle = sidebar.canToggle && !full;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const hit = shellShortcut(e, e.target as HTMLElement | null);
      if (hit === "settings") { e.preventDefault(); location.hash = settingsHref(); }
      else if (hit === "sidebar" && canToggle) { e.preventDefault(); sidebar.toggle(); }
      // The one ⌥⇧W listener: it opens whichever working menu the page shows (top bar, or the Workspace header).
      else if (isWorkingShortcut(e) && openWorkingMenu(document)) e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [canToggle, sidebar.toggle]);

  const socket = useManagersSocket();
  const { lost } = useSocketLine(socket);
  useViewClear(socket, !!meta?.privacy);
  useLayoutEffect(restoreScroll, []); // after a reload, before the first paint

  return (
    <div className="flex min-h-dvh pb-(--status-bar)">
      <ViewAge error={error} />
      <a href="#main" className={`sr-only ${Z.overlay} rounded-md bg-background px-3 py-2 text-sm focus:not-sr-only focus:fixed focus:left-4 focus:top-2 focus:outline-2 focus:outline-solid focus:outline-ring`}>{SKIP_SAY().skip}</a>
      <Sidebar path={path} range={range} rail={sidebar.rail || full} canToggle={canToggle} onToggle={sidebar.toggle} meta={shownMeta} onSearch={openPalette} />
      <Drawer open={menu} onClose={closeMenu} path={path} range={range} meta={shownMeta} onSearch={openPalette} />
      {/* A docked Chat panel takes its width from the page; the Workspace frame makes that room itself. */}
      <div className={full || fill ? "flex h-[calc(100dvh-var(--status-bar))] min-w-0 flex-1 flex-col" : cn("flex min-w-0 flex-1 flex-col", tall.column)} style={full ? undefined : { paddingRight: `var(${DOCK_VAR}, 0px)` }}>
        {!full && <Topbar route={route} range={range} meta={shownMeta} dataVersion={dataVersion} menuOpen={menu} onMenu={() => setMenu(true)} onSearch={openPalette} />}
        <main id="main" tabIndex={-1} lang={lang === "id" && !full && !IN_ID.has(path) ? "en" : undefined} className={full || fill ? "flex min-h-0 w-full flex-1 flex-col outline-hidden" : cn("mx-auto flex w-full max-w-[1280px] flex-col gap-3 px-4 py-3 outline-hidden sm:gap-6 sm:px-6 sm:py-6", tall.main)}>
          {/* The chat page is hidden, not removed, when another page shows. First, as `tallClasses` styles the last child. */}
          <Keep id={full ? path : null} max={KEPT_CHAT_PAGES}>{full ? page : null}</Keep>
          {!full && path !== FEEDBACK_SETTINGS_PATH && <FeedbackBanner />}
          {!full && <SectionTabs path={path} range={range} tick={navTick(shownMeta)} />}
          {!full && page}
        </main>
        {!full && !fill && <PageFooter wide={wide} cost={showsCost(path, params)} className={cn("mt-auto", tall.footer)} />}
        {!wide && <SpeechLine narrow />}
      </div>
      <CommandPalette state={palette} dispatch={dispatchPalette} />
      <AgentFileHost />
      <WhatsnewToast dataVersion={dataVersion} />
      <OfflineNotice error={lost ? NO_ANSWER : error} />
      <SelectionToolbar chat={params.get("chat") ?? undefined} root={params.get("root") ?? readLastRoot()} />
      <SleepAmbience />
      <ShowOffers />
      <UpdateDialog />
      <PeerNotices />
      <SkipNotice tick={dataVersion} />
      <DriveLayer />
      <CompanionLayer route={route} />
      <RecordingPill />
      <SpeechControls />
      <WakeNotice />
      {wide && <StatusBar path={path} meta={shownMeta} />}
      {voice.toast && <ReplyNotice key={voice.toast.id} toast={voice.toast} route={route} onClose={voice.close} />}
    </div>
  );
}
