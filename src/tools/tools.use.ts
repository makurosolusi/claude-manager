import type { Database } from "bun:sqlite";
import type { Config } from "../config/config.store.ts";
import { firstCallAt, recentRows, usageRows } from "../db/tools.repository.ts";
import { projectLabel } from "../host/session.name.ts";
import { isPrivate } from "../projects/projects.private.ts";
import { privatePath } from "../server/privacy.state.ts";
import { projectNamer } from "./tools.project.ts";
import { runAgent, toolboxRunLines } from "./tools.toolbox.ts";
import { toolKey, type ToolCall, type ToolUse, type ToolUseReply } from "./tools.types.ts";

export const RECENT_LIMIT = 20;
const RECENT_DAYS = 30;
const DAY_MS = 86_400_000;

/** The project as the page may name it: "" for an unknown, private or hidden one. */
function labeller(config: Config): (cwd: string | null) => string {
  const known = new Map<string, string>();
  return (cwd) => {
    if (!cwd) return "";
    let label = known.get(cwd);
    if (label === undefined) known.set(cwd, (label = isPrivate(cwd, config) ? "" : projectLabel(privatePath(cwd))));
    return label;
  };
}

const bump = (map: Map<string, number>, name: string, n: number) => map.set(name, (map.get(name) ?? 0) + n);
const ranked = (map: Map<string, number>) => [...map].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));

export function toolUse(db: Database, config: Config, now = new Date()): ToolUseReply {
  const label = labeller(config);
  const tools = new Map<string, Omit<ToolUse, "byAgent" | "byProject"> & { agents: Map<string, number>; projects: Map<string, number> }>();
  const count = (r: { name: string; agent: string; project: string; n: number; recent: number; lastAt: string }) => {
    let t = tools.get(r.name);
    if (!t) tools.set(r.name, (t = { name: r.name, total: 0, last30: 0, lastAt: r.lastAt, agents: new Map(), projects: new Map() }));
    t.total += r.n;
    t.last30 += r.recent;
    if (r.lastAt > t.lastAt) t.lastAt = r.lastAt;
    bump(t.agents, r.agent, r.n);
    if (r.project) bump(t.projects, r.project, r.n);
  };
  const since = new Date(now.getTime() - RECENT_DAYS * DAY_MS).toISOString();
  for (const r of usageRows(db, since)) count({ ...r, project: label(r.cwd) });
  // A toolbox run reaches the recorded calls only as a shell call, so its own record counts it, under its own key.
  const runs = toolboxRunLines().lines.filter((l) => l.phase === "start");
  const project = runs.length ? projectNamer(db, config) : () => "";
  for (const l of runs) {
    count({ name: toolKey({ name: l.id, origin: "toolbox" }), agent: runAgent(l), project: project(l.project ?? ""), n: 1, recent: Number(l.at >= since), lastAt: l.at });
  }
  return {
    since: firstCallAt(db),
    tools: [...tools.values()].map(({ agents, projects, ...t }) => ({ ...t, byAgent: ranked(agents), byProject: ranked(projects) })),
  };
}

/** The last calls of one tool, newest first. A private or hidden project's call is listed without saying where it ran. */
export function toolCalls(db: Database, config: Config, name: string): ToolCall[] {
  const label = labeller(config);
  return recentRows(db, name, RECENT_LIMIT).map((r) => {
    const project = label(r.cwd);
    return { at: r.at, agent: r.agent, project, session: r.cwd && !project ? "" : r.session };
  });
}
