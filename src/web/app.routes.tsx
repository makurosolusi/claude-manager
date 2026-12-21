import type { ReactNode } from "react";
import type { Route } from "@/lib/hash.route.ts";
import type { PageProps } from "@/lib/page.props.ts";
import { NotFoundPage } from "@/pages/not-found.page.tsx";
import { ActivityRedirect, LogsPage } from "@/pages/logs.page.tsx";
import { AnalyticsPage } from "@/pages/analytics.page.tsx";
import { workspaceNavHref } from "@/lib/workspace.restore.ts";
import { MemoryPage } from "@/pages/memory.page.tsx";
import { JobDetailPage } from "@/pages/job-detail.page.tsx";
import { JobsPage } from "@/pages/jobs.page.tsx";
import { RemindersPage } from "@/pages/reminders.page.tsx";
import { ProjectsPage } from "@/pages/projects.page.tsx";
import { SessionsPage } from "@/pages/sessions.page.tsx";
import { SessionDetailPage } from "@/pages/session-detail.page.tsx";
import { AgentsPage } from "@/pages/agents.page.tsx";
import { AgentDetailPage } from "@/pages/agent-detail.page.tsx";
import { MarketPage } from "@/pages/market.page.tsx";
import { FacesPage, FacesRedirect } from "@/pages/faces.page.tsx";
import { DivisionsPage } from "@/pages/divisions.page.tsx";
import { DivisionDetailPage } from "@/pages/division-detail.page.tsx";
import { RolesPage } from "@/pages/roles.page.tsx";
import { LivePage } from "@/pages/live.page.tsx";
import { WorkOverviewPage } from "@/components/work.overview.page.tsx";
import { NeedsYouPage } from "@/pages/managers.needs.page.tsx";
import { BrainPage } from "@/pages/brain.page.tsx";
import { MachinePage } from "@/pages/machine.page.tsx";
import { RemotesPage } from "@/pages/remotes.page.tsx";
import { ContactsPage } from "@/pages/contacts.page.tsx";
import { InboxPage } from "@/pages/inbox.page.tsx";
import { FeedbackPage } from "@/pages/feedback.page.tsx";
import { MessagesPage } from "@/pages/messages.page.tsx";
import { TelegramPage } from "@/pages/telegram.page.tsx";
import { ManagersPage } from "@/pages/managers.page.tsx";
import { ManagerSessionPage } from "@/pages/manager.session.page.tsx";
import { BrowserPage } from "@/pages/browser.page.tsx";
import { WorkspacePage } from "@/pages/workspace.page.tsx";
import { NotesPage } from "@/pages/notes.page.tsx";
import { WhatsnewPage } from "@/pages/whatsnew.page.tsx";
import SettingsPage from "@/pages/settings.page.tsx";
import { isSettingsSection } from "@/lib/settings.registry.ts";
import { settingsRedirect, SettingsRedirect, SETTINGS_PATH } from "@/lib/settings.routes.ts";

/** Everything a page gets from the shell except the URL params, which come from the route. */
export type PageCtx = Omit<PageProps, "params">;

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
  const moved = settingsRedirect(path, params);

  let page;
  if (sessionId) page = <SessionDetailPage id={decodeURIComponent(sessionId)} since={since} range={range} dataVersion={dataVersion} params={params} tiers={tiers} roles={roles} />;
  else if (path === "/browser") page = <BrowserPage />;
  else if (path === "/workspace") page = <WorkspacePage params={params} />;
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
  else if (path === "/contacts") page = <ContactsPage dataVersion={dataVersion} />;
  else if (path === "/inbox") page = <InboxPage dataVersion={dataVersion} params={params} />;
  else if (path === "/feedback") page = <FeedbackPage />;
  else if (path === "/messages") page = <MessagesPage dataVersion={dataVersion} />;
  else if (path === "/telegram") page = <TelegramPage />;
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
