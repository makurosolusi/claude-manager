import type { Database } from "bun:sqlite";
import { resolve } from "node:path";
import { CliError } from "../cli.error.ts";
import { loadState } from "../host/host.state.ts";
import { projectKeyOf } from "../host/pins.ts";
import { MANAGER_TABS } from "../web/lib/manager.tabs.ts";
import { localApi } from "./control.call.ts";
import { sessionId } from "./usage.report.ts";
import { DESKTOP_NAME } from "../desktop/desktop.name.ts";

// Deep links into the dashboard. Pages, labels and tabs come from the web bundle's own route table (NAV_GROUPS, CLAUDE_TABS,
// SESSION_TABS), loaded on demand: it pulls in the icons, which no other command needs.

export interface LinkRow { page: string; path: string; what: string; sidebar: string; command: string; needs?: string; tabs?: readonly string[]; params?: readonly string[] }
interface Extra { what: string; command: string; page?: string; needs?: string; tabs?: readonly string[]; params?: readonly string[] }

const EXIT_USAGE = 2;
/** What a page shows and the command that does the same; a page of the route table missing here fails open.links.test.ts. */
export const PAGE_INFO: Readonly<Record<string, Extra>> = {
  "/": { page: "home", what: "Home: opens Workspace", command: "managers list" },
  "/logs": { what: "Activity: what happened, what managers decided, what you answered", command: "decisions list", tabs: ["all", "notices", "decisions", "answers", "reminders"] },
  "/inbox": { what: "Inbox: every conversation with friends, your managers and Telegram; what needs you comes first, answer it there", command: "peers list" },
  "/reminders": { what: "Schedule, Reminders: add, edit, snooze, finish, delete, and every change", command: "remind list" },
  "/contacts": { what: "Inbox, People: friends, your devices and this computer; invite, join, accept, write to, rename, block", command: "peers list" },
  "/telegram": { what: "Inbox, Telegram: the linked chat, what was sent to it and what came back", command: "telegram send" },
  "/messages": { what: "Inbox, Needs you: friends' requests that wait for your yes or no, and messages without an answer", command: "peers review" },
  "/remotes": { what: "Devices, Remotes: other machines with their dashboard one click away over a managed ssh tunnel, online status, reports to read and ack, add and remove", command: "remotes list" },
  "/nodes": { what: "Nodes: other machines that run managers, online status, reports to read and ack, attended or unattended, add and remove", command: "nodes list" },
  "/jobs": { what: "Schedule, Jobs: agents on a schedule or in a loop, caps, run history, pause and resume", command: "jobs list" },
  "/jobs/:id": { page: "job", what: "One job: when it runs, what it spent, every run", command: "jobs show", needs: "job id" },
  "/memory": { what: "Knowledge, Memory: every project with notes, and the global ones", command: "brain list" },
  "/notes": { what: "Knowledge, Notes: write and find markdown notes with templates, tags, pins, history and a trash", command: "app read notes.list" },
  "/memory/:key": { page: "memory-notes", what: "A project's notes and the global ones", command: "brain list", needs: "project folder", tabs: ["project", "global"] },
  "/analytics": { page: "overview", what: "Usage, Overview: totals, cost and activity", command: "usage" },
  "/projects": { what: "Usage, Projects: usage per project, hide and show", command: "app read projects.list" },
  "/sessions": { what: "Usage, Sessions: sessions with filters and archive", command: "app read sessions.list" },
  "/sessions/:id": { page: "session", what: "One session: requests, agents, prompts", command: "app read sessions.show", needs: "session id" },
  "/roles": { what: "Usage per role and model, tiers", command: "app read roles.usage" },
  "/workspace": { what: "Workspace: a claude.ai-like chat over Claude Code for any project", command: "managers list" },
  "/central": { what: "Central: the chat with your partner across all projects, what waits for you, the projects and the work handed out", command: "managers list" },
  "/tasks": { what: "Tasks: the tasks of all projects on one page, board or list", command: "tasks" },
  "/requests": { what: "My requests: what the owner asked for, in every project", command: "app read tasks.list" },
  "/browser": { what: "Browser: agents' browsers live, take over and hand back, profiles and logins", command: "browser list" },
  "/desktop": { what: `${DESKTOP_NAME}: agents use the mouse and keyboard of this Mac; watch, stop, answer and turn it on or off`, command: "desktop see" },
  "/managers": { what: "Team, Managers: start, stop, rename, message", command: "managers list" },
  "/managers/needs-you": { page: "needs-you", what: "Approvals and permission requests", command: "managers approvals" },
  "/managers/work": { page: "work", what: "Work overview: what every manager on every machine is doing now, its step, debt and closing card", command: "managers list" },
  "/managers/brain/:key": { page: "brain", what: "A project's notes and the global ones", command: "brain list", needs: "project folder", tabs: ["project", "global"] },
  "/managers/:id": { page: "manager", what: "One manager's chat, workers and health", command: "managers show", needs: "manager id or name", tabs: MANAGER_TABS },
  "/live": { what: "Sessions active right now", command: "app read sessions.live" },
  "/agents": { what: "Team, Agents: create, edit, enable, disable", command: "agents list", params: ["new=1"] },
  "/tools": { what: "Team, Tools: what every agent can use, what it can touch, who may use it and who did", command: "app read tools.list" },
  "/faces": { what: "Bot faces: the 33 faces an agent can wear; copy a face ref or use one for an agent", command: "agents list" },
  "/whatsnew": { what: "What's new: this build's release notes by version, with search, category chips, Try it links and Mark all as seen", command: "whatsnew" },
  "/divisions": { what: "Team, Divisions: teams of agents, each with its own manager and roster", command: "divisions" },
  "/divisions/:id": { page: "division", what: "One division: start its manager, its team, project defaults, settings", command: "divisions", needs: "division id" },
  "/market": { what: "Hire agents: browse agents from markets you trust, hire, update and fire them", command: "market list", tabs: ["browse", "installed"] },
  "/agents/:name": { page: "agent", what: "One agent and its form", command: "agents show", needs: "agent name", params: ["edit=1"] },
  "/settings": { page: "settings", what: "Settings, General: theme, privacy, prompt storage, empty sessions, version and updates", command: "config list" },
  "/settings/notifications": { page: "settings-notifications", what: "Settings, Notifications: Telegram, sounds, quiet hours, notification command", command: "config list" },
  "/settings/messages": { page: "settings-messages", what: "Settings, Messages: stop all, what is turned off and how to turn it on again, the audit log", command: "peers review" },
  "/settings/voice": { page:"settings-voice", what: "Settings, Voice: whether voice is ready on this computer, manager voice and language, spoken replies", command: "config list" },
  "/settings/shortcuts": { page: "settings-shortcuts", what: "Settings, Shortcuts: every key, how to change it or put it back, and whether the voice keys work in other apps", command: "config get shortcuts" },
  "/settings/managers": { page: "settings-managers", what: "Settings, Managers: autopilot, limits, timeouts, crash resume, brain", command: "config list" },
  "/settings/protection": { page: "protection", what: "Settings, Protection: permission presets (Auto, Manual, Plan, ...), protection on or off, cells set by hand, sleep mode", command: "protect", params: ["view=advanced", "sleep=report"] },
  "/settings/budget": { page: "budget", what: "Settings, Budget: spend limits, routing, model tiers", command: "budget" },
  "/settings/models": { page: "settings-models", what: "Settings, Models: the model behind each tier (newest or pinned), check for new models", command: "tier" },
  "/settings/claude-code": { page: "claude", what: "Settings, Claude Code: connection, location, status line, settings.json, CLAUDE.md, skills, commands, plugins, MCP, hooks", command: "claude settings" },
  "/settings/market": { page: "settings-market", what: "Settings, Market: the markets you trust", command: "market list" },
  "/feedback": { what: "Inbox, Feedback: the reports for the projects of this computer (needs a reader token)", command: "feedback inbox" },
  "/settings/feedback": { page: "settings-feedback", what: "Settings, Feedback: inbox, reports still waiting, reader token; server address under Advanced", command: "feedback status" },
  "/settings/system": { page: "settings-system", what: "Settings, System: the background service, dashboard address and port, allowed hosts and origins, terminal input", command: "service" },
  "/machine": { what: "Devices, Machine: processes, disk use, cleanup, trash", command: "machine system" },
};

/** Every page with what is there, where it is in the sidebar and the command that does the same. */
export async function linkMap(): Promise<LinkRow[]> {
  const [{ INBOX_PARTS, navPlace, NAV_PAGES, OFF_NAV_PAGES }, { CLAUDE_TABS }, { SESSION_TABS }, { SECTIONS }] = await Promise.all([
    import("../web/lib/shell.routes.ts"), import("../web/lib/claude.params.ts"), import("../web/lib/session.tabs.ts"), import("../web/lib/settings.registry.ts"),
  ]);
  const side = (path: string) => {
    if (INBOX_PARTS[path]) return `Inbox > ${path === "/contacts" ? "People" : path === "/messages" ? "Needs you" : INBOX_PARTS[path].label}`;
    const place = navPlace(path.replace(/:\w+/g, "x"));
    // A tabbed item reads "Team > Agents" (its section and tab); a lone item "Work > Workspace" (its group).
    if (place) return `${place.item.tabs ? place.item.label : place.group.label} > ${place.tab?.label ?? place.item.action?.label ?? place.item.label}`;
    const off = OFF_NAV_PAGES.find((p) => p.path === path);
    return off ? `Palette > ${off.label}` : path.startsWith("/settings") ? `Settings > ${SECTIONS.find((x) => x.id === (path.split("/")[2] ?? "general"))?.label ?? ""}` : "";
  };
  const tabs: Record<string, readonly string[]> = { "/settings/claude-code": CLAUDE_TABS.map((t) => t.id), "/sessions/:id": SESSION_TABS };
  const paths = [...new Set([...NAV_PAGES.map((p) => p.path), ...Object.keys(PAGE_INFO)])];
  return paths.map((path) => {
    const info: Extra = PAGE_INFO[path] ?? { what: "", command: "" };
    return {
      page: info.page ?? path.slice(1), path, what: info.what, sidebar: side(path), command: `claude-manager ${info.command}`.trim(),
      ...(info.needs ? { needs: info.needs } : {}), ...(info.tabs ?? tabs[path] ? { tabs: info.tabs ?? tabs[path] } : {}), ...(info.params ? { params: info.params } : {}),
    };
  });
}

/** Sidebar names open the page their item starts on; `activity` is the old name of Logs, `policy` of Protection. */
const ALIASES: Readonly<Record<string, string>> = {
  team: "managers", schedule: "reminders", knowledge: "notes", activity: "logs", usage: "overview", devices: "machine", hire: "market", policy: "protection", "hands-free": "desktop",
};

export interface LinkQuery { page?: string; id?: string; tab?: string; project?: string; param?: string }
const SYNTAX = "Run: claude-manager open --list";
const bad = (problem: string) => new CliError(`open: ${problem}. ${SYNTAX}`, EXIT_USAGE);
const unknown = (what: string, hint: string) => new CliError(`open: ${what}; see: claude-manager ${hint}`, 1, "not_found");

function managerId(given: string): string {
  const { managers } = loadState();
  const hit = managers.find((m) => m.id === given) ?? managers.find((m) => m.name?.toLowerCase() === given.toLowerCase());
  const starts = hit ? [hit] : managers.filter((m) => m.id.startsWith(given));
  if (starts.length !== 1) throw unknown(`${starts.length ? "more than one manager" : "no manager"} "${given}"`, "managers list");
  return starts[0]!.id;
}

async function segment(db: Database, page: string, id: string): Promise<string> {
  if (page === "session") return sessionId(db, id);
  if (page === "manager") return managerId(id);
  if (page === "brain" || page === "memory-notes") return projectKeyOf(resolve(id));
  const r = await localApi(db, "cli")("GET", `/api/agents/${encodeURIComponent(id)}`);
  if (r.status !== 200) throw unknown(`no agent "${id}"`, "agents list");
  return id;
}

/** The hash link of a page, its record, tab and filters, each checked to exist. */
export async function linkFor(db: Database, q: LinkQuery): Promise<string> {
  const rows = await linkMap();
  const singular: Record<string, string> = { sessions: "session", managers: "manager", agents: "agent", memory: "memory-notes" };
  const given = q.page === undefined ? "workspace" : q.page.replace(/^#?\//, "") || "home";
  const name = ALIASES[given] ?? given;
  // `open agents coder` reads as `open agent coder`.
  const row = rows.find((r) => r.page === (q.id !== undefined ? (singular[name] ?? name) : name)) ?? rows.find((r) => r.path.slice(1) === name);
  if (!row) throw bad(`no page "${q.page}"`);
  if (row.needs && q.id === undefined) throw bad(`${row.page} needs a ${row.needs}`);
  if (!row.needs && q.id !== undefined) throw bad(`${row.page} takes no "${q.id}"`);
  if (q.tab !== undefined && !row.tabs?.includes(q.tab)) throw bad(`${row.page} has ${row.tabs ? `the tabs ${row.tabs.join(", ")}` : "no tabs"}`);
  if (q.param !== undefined && !row.params?.includes(q.param)) throw bad(`${row.page} has ${row.params ? `--show ${row.params.join(" or ")}` : "no --show"}`);
  const [{ hashHref }, { INBOX_PARTS, inboxPartHref }] = await Promise.all([import("../web/lib/hash.route.ts"), import("../web/lib/shell.routes.ts")]);
  if (INBOX_PARTS[row.path]) return inboxPartHref(row.path);
  const seg = row.needs ? encodeURIComponent(await segment(db, row.page, q.id!)) : "";
  const [k, v] = q.param?.split("=") ?? [];
  return hashHref(row.path.replace(/:\w+$/, seg), {
    ...(q.tab !== undefined && q.tab !== row.tabs![0] ? { [row.path === "/logs" ? "source" : "tab"]: q.tab } : {}), ...(q.project ? { project: resolve(q.project) } : {}), ...(k ? { [k]: v } : {}),
  });
}
