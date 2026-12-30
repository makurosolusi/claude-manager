import type { ReactNode } from "react";
import { parseHash, type Route } from "@/lib/hash.route.ts";
import { lazyPage, preloadPages, type LazyPage } from "@/lib/lazy.page.tsx";
import type { PageProps } from "@/lib/page.props.ts";
import { NotFoundPage } from "@/pages/not-found.page.tsx";
import { workspaceNavHref } from "@/lib/workspace.restore.ts";
import { RequestsScreen, TasksView, WorkspacePage } from "@/pages/workspace.page.tsx";
import { requestsShown } from "@/components/requests.toggle.tsx";
import { tasksPlace } from "@/lib/tasks.route.ts";
import { isSettingsSection } from "@/lib/settings.sections.id.ts";
import { settingsRedirect, SettingsRedirect, SETTINGS_PATH } from "@/lib/settings.routes.ts";
import { inboxRedirect } from "@/lib/shell.routes.ts";

/** Everything a page gets from the shell except the URL params, which come from the route. */
export type PageCtx = Omit<PageProps, "params">;

// The Workspace is where "/" leads, so it comes with the first load; every other page is downloaded when needed (lazy.page.tsx).
const LogsPage = lazyPage("LogsPage", () => import("@/pages/logs.page.tsx").then((m) => m.LogsPage));
const ActivityRedirect = lazyPage("ActivityRedirect", () => import("@/pages/logs.page.tsx").then((m) => m.ActivityRedirect));
const AnalyticsPage = lazyPage("AnalyticsPage", () => import("@/pages/analytics.page.tsx").then((m) => m.AnalyticsPage));
const MemoryPage = lazyPage("MemoryPage", () => import("@/pages/memory.page.tsx").then((m) => m.MemoryPage));
const JobDetailPage = lazyPage("JobDetailPage", () => import("@/pages/job-detail.page.tsx").then((m) => m.JobDetailPage));
const JobsPage = lazyPage("JobsPage", () => import("@/pages/jobs.page.tsx").then((m) => m.JobsPage));
const RemindersPage = lazyPage("RemindersPage", () => import("@/pages/reminders.page.tsx").then((m) => m.RemindersPage));
const ProjectsPage = lazyPage("ProjectsPage", () => import("@/pages/projects.page.tsx").then((m) => m.ProjectsPage));
const SessionsPage = lazyPage("SessionsPage", () => import("@/pages/sessions.page.tsx").then((m) => m.SessionsPage));
const SessionDetailPage = lazyPage("SessionDetailPage", () => import("@/pages/session-detail.page.tsx").then((m) => m.SessionDetailPage));
const AgentsPage = lazyPage("AgentsPage", () => import("@/pages/agents.page.tsx").then((m) => m.AgentsPage));
const AgentDetailPage = lazyPage("AgentDetailPage", () => import("@/pages/agent-detail.page.tsx").then((m) => m.AgentDetailPage));
const MarketPage = lazyPage("MarketPage", () => import("@/pages/market.page.tsx").then((m) => m.MarketPage));
const FacesPage = lazyPage("FacesPage", () => import("@/pages/faces.page.tsx").then((m) => m.FacesPage));
const FacesRedirect = lazyPage("FacesRedirect", () => import("@/pages/faces.page.tsx").then((m) => m.FacesRedirect));
const DivisionsPage = lazyPage("DivisionsPage", () => import("@/pages/divisions.page.tsx").then((m) => m.DivisionsPage));
const DivisionDetailPage = lazyPage("DivisionDetailPage", () => import("@/pages/division-detail.page.tsx").then((m) => m.DivisionDetailPage));
const ToolsPage = lazyPage("ToolsPage", () => import("@/pages/tools.page.tsx").then((m) => m.ToolsPage));
const RolesPage = lazyPage("RolesPage", () => import("@/pages/roles.page.tsx").then((m) => m.RolesPage));
const LivePage = lazyPage("LivePage", () => import("@/pages/live.page.tsx").then((m) => m.LivePage));
const WorkOverviewPage = lazyPage("WorkOverviewPage", () => import("@/components/work.overview.page.tsx").then((m) => m.WorkOverviewPage));
const NeedsYouPage = lazyPage("NeedsYouPage", () => import("@/pages/managers.needs.page.tsx").then((m) => m.NeedsYouPage));
const BrainPage = lazyPage("BrainPage", () => import("@/pages/brain.page.tsx").then((m) => m.BrainPage));
const MachinePage = lazyPage("MachinePage", () => import("@/pages/machine.page.tsx").then((m) => m.MachinePage));
const RemotesPage = lazyPage("RemotesPage", () => import("@/pages/remotes.page.tsx").then((m) => m.RemotesPage));
const InboxPage = lazyPage("InboxPage", () => import("@/pages/inbox.page.tsx").then((m) => m.InboxPage));
const ManagersPage = lazyPage("ManagersPage", () => import("@/pages/managers.page.tsx").then((m) => m.ManagersPage));
const ManagerSessionPage = lazyPage("ManagerSessionPage", () => import("@/pages/manager.session.page.tsx").then((m) => m.ManagerSessionPage));
const BrowserPage = lazyPage("BrowserPage", () => import("@/pages/browser.page.tsx").then((m) => m.BrowserPage));
const DesktopPage = lazyPage("DesktopPage", () => import("@/pages/desktop.page.tsx").then((m) => m.DesktopPage));
const CentralPage = lazyPage("CentralPage", () => import("@/pages/central.page.tsx").then((m) => m.CentralPage));
const TasksPage = lazyPage("TasksPage", () => import("@/pages/tasks.page.tsx").then((m) => m.TasksPage));
const RequestsPage = lazyPage("RequestsPage", () => import("@/pages/requests.page.tsx").then((m) => m.RequestsPage));
const NotesPage = lazyPage("NotesPage", () => import("@/pages/notes.page.tsx").then((m) => m.NotesPage));
const WhatsnewPage = lazyPage("WhatsnewPage", () => import("@/pages/whatsnew.page.tsx").then((m) => m.WhatsnewPage));
const SettingsPage = lazyPage("SettingsPage", () => import("@/pages/settings.page.tsx").then((m) => m.default));

/** `#/policy/activity` and `#/policy/decisions` were Protection tabs; they live in Logs now. */
/** `#/bots` was the Bot faces gallery before it moved to `#/faces`. */
const OLD_BOTS_PATH = /^\/bots$/;
const OLD_POLICY_LOGS = /^\/policy\/(activity|decisions)$/;
const policyLogsParams = (path: string, params: URLSearchParams) => {
  const p = new URLSearchParams(params);
  if (path.endsWith("/decisions")) p.set("tab", "decisions");
  return p;
};

/** The page for a route; unknown paths get a not-found note. */
export function renderPage({ path, params }: Route, ctx: PageCtx): ReactNode {
  const { since, range, dataVersion, tiers, roles } = ctx;
  const sessionId = path.match(/^\/sessions\/(.+)$/)?.[1];
  const agentName = path.match(/^\/agents\/(.+)$/)?.[1];
  const brainKey = path.match(/^\/managers\/brain\/(.+)$/)?.[1];
  const jobId = path.match(/^\/jobs\/(.+)$/)?.[1];
  const memoryKey = path.match(/^\/memory\/(.+)$/)?.[1];
  const managerId = path.match(/^\/managers\/(.+)$/)?.[1];
  const divisionId = path.match(/^\/divisions\/(.+)$/)?.[1];
  const section = path === SETTINGS_PATH ? "general" : path.match(/^\/settings\/([^/]+)$/)?.[1];
  const moved = settingsRedirect(path, params) ?? inboxRedirect(path, params);

  let page;
  if (sessionId) page = <SessionDetailPage id={decodeURIComponent(sessionId)} since={since} range={range} dataVersion={dataVersion} params={params} tiers={tiers} roles={roles} />;
  else if (path === "/browser") page = <BrowserPage />;
  else if (path === "/desktop") page = <DesktopPage />;
  else if (path === "/workspace") page = <WorkspacePage params={params} />;
  else if (path === "/central") page = <CentralPage params={params} />;
  else if (path === "/tasks") page = <TasksPage params={params} />;
  else if (path === "/requests") page = <RequestsPage />;
  else if (path === "/notes") page = <NotesPage params={params} />;
  else if (path === "/projects") page = <ProjectsPage since={since} range={range} dataVersion={dataVersion} params={params} tiers={tiers} roles={roles} />;
  else if (path === "/sessions") page = <SessionsPage since={since} range={range} dataVersion={dataVersion} params={params} tiers={tiers} roles={roles} />;
  else if (agentName) page = <AgentDetailPage name={decodeURIComponent(agentName)} since={since} range={range} dataVersion={dataVersion} params={params} tiers={tiers} roles={roles} />;
  else if (path === "/agents") page = <AgentsPage since={since} range={range} dataVersion={dataVersion} params={params} tiers={tiers} roles={roles} />;
  // The Logs rule comes first: `#/policy/activity|decisions` must not land in Settings.
  else if (OLD_POLICY_LOGS.test(path)) page = <ActivityRedirect params={policyLogsParams(path, params)} />;
  else if (moved) page = <SettingsRedirect to={moved} />;
  else if (section && isSettingsSection(section)) page = <SettingsPage section={section} since={since} range={range} dataVersion={dataVersion} params={params} tiers={tiers} roles={roles} />;
  else if (divisionId) page = <DivisionDetailPage id={decodeURIComponent(divisionId)} dataVersion={dataVersion} />;
  else if (path === "/divisions") page = <DivisionsPage dataVersion={dataVersion} />;
  else if (path === "/tools") page = <ToolsPage dataVersion={dataVersion} params={params} />;
  else if (path === "/faces") page = <FacesPage dataVersion={dataVersion} />;
  else if (OLD_BOTS_PATH.test(path)) page = <FacesRedirect />;
  else if (path === "/market") page = <MarketPage dataVersion={dataVersion} params={params} />;
  else if (path === "/roles") page = <RolesPage since={since} range={range} dataVersion={dataVersion} params={params} tiers={tiers} roles={roles} />;
  else if (path === "/managers") page = <ManagersPage since={since} range={range} dataVersion={dataVersion} params={params} tiers={tiers} roles={roles} />;
  else if (path === "/managers/needs-you") page = <NeedsYouPage since={since} range={range} dataVersion={dataVersion} params={params} tiers={tiers} roles={roles} />;
  else if (path === "/managers/work") page = <WorkOverviewPage />;
  else if (brainKey) page = <BrainPage key={brainKey} brainKey={decodeURIComponent(brainKey)} params={params} />;
  else if (managerId) page = <ManagerSessionPage id={decodeURIComponent(managerId)} since={since} range={range} dataVersion={dataVersion} params={params} tiers={tiers} roles={roles} />;
  else if (path === "/live") page =<LivePage range={range} dataVersion={dataVersion} params={params} tiers={tiers} roles={roles} />;
  else if (path === "/machine") page = <MachinePage />;
  else if (path === "/remotes" || path === "/nodes") page = <RemotesPage dataVersion={dataVersion} />;
  else if (path === "/inbox") page = <InboxPage dataVersion={dataVersion} params={params} />;
  else if (path.startsWith("/activity")) page = <ActivityRedirect params={params} />;
  else if (path === "/logs") page = <LogsPage since={since} range={range} dataVersion={dataVersion} params={params} tiers={tiers} roles={roles} />;
  else if (path === "/whatsnew") page = <WhatsnewPage dataVersion={dataVersion} />;
  else if (path === "/reminders") page = <RemindersPage dataVersion={dataVersion} params={params} />;
  else if (jobId) page = <JobDetailPage id={decodeURIComponent(jobId)} dataVersion={dataVersion} />;
  else if (path === "/jobs") page = <JobsPage dataVersion={dataVersion} />;
  else if (path === "/memory" || memoryKey) page = <MemoryPage dataVersion={dataVersion} selected={memoryKey ? decodeURIComponent(memoryKey) : null} params={params} />;
  else if (path === "/analytics") page = <AnalyticsPage since={since} range={range} dataVersion={dataVersion} params={params} tiers={tiers} roles={roles} />;
  else if (path === "/") page = <SettingsRedirect to={workspaceNavHref()} />;
  else page = <NotFoundPage path={path} />;
  return page;
}

/** The lazy page a `#/...` address shows, so a link can fetch it ahead of the click; undefined for one already loaded with the app. */
function pageAt(hash: string): LazyPage<never> | undefined {
  const el = renderPage(parseHash(hash), { since: "", range: "30d", dataVersion: 0 }) as { type: unknown };
  const type = el.type as Partial<LazyPage<never>>;
  return type.preload ? (type as LazyPage<never>) : undefined;
}

/** Loads the code of everything a `#/...` address shows, so its first draw is the whole page. */
export async function preloadAt(hash: string): Promise<void> {
  const { path, params } = parseHash(hash);
  const views = path !== "/workspace" ? [] : [tasksPlace(params) !== "off" && TasksView, requestsShown(params) && RequestsScreen];
  await Promise.all([pageAt(hash), ...views].map((page) => page && page.preload()));
}

// Only in the dashboard's own page: a test that imports the routes has no #root and downloads nothing.
if (typeof document !== "undefined" && document.getElementById?.("root")) preloadPages(pageAt);
