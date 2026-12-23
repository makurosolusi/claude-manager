import { splitPromptFile } from "../agents/agent.import.ts";
import { CliError } from "../cli.error.ts";
import { CAPABILITIES } from "../policy/policy.presets.ts";
import { FAMILIES, SESSION_GROUPS, SESSION_SORTS, SESSION_STATUSES } from "../server/dashboard.types.ts";
import { agentsListText, statusLineText } from "./ops.text.ts";
import type { EtagSource, Field, Op, Values } from "./control.types.ts";

// Operations on agents, tiers, budget, projects, sessions, usage, devices, service and privacy.

const text = (name: string, o: Partial<Field> = {}): Field => ({ name, type: "text", ...o });
const PAGE: Field[] = [{ name: "page", type: "int" }, { name: "pageSize", type: "int" }];
const RANGE: Field[] = [text("since", { hint: "7d|24h|date" }), { name: "project", type: "list", hint: "dir" }];
const bodyEtag = (path: string): EtagSource => ({ path: () => path, pick: (b) => b.etag as string | undefined });
const AGENTS_ETAG = bodyEtag("/api/agents");
export const agentPath = (v: Values) => `/api/agents/${encodeURIComponent(String(v.name))}`;

const AGENT_FIELDS: Field[] = [
  text("description"), text("tier", { values: ["think", "work", "basic"] }), text("pin", { hint: "model" }),
  { name: "tools", type: "list", nullable: true, hint: "A,B|none" }, { name: "prompt", type: "file" },
  { name: "skills", type: "list", nullable: true, hint: "a,b|none" },
];
/** The flat flags as an AgentInput / AgentPatch; `tier`, `pin` and `default` are one model choice. */
function agentBody(v: Values): Values {
  const { tier, pin, default: dflt, reset, ...flags } = v;
  // A --prompt file with front matter fills in what no flag gave (description, tools, skills, model); the prompt is its body.
  const file = typeof flags.prompt === "string" ? splitPromptFile(flags.prompt) : undefined;
  const { model: fromFile, ...fileRest } = file ?? {};
  const rest = { ...fileRest, ...flags, ...(file ? { prompt: file.prompt } : {}) };
  const picked = [tier, pin, dflt === true ? true : undefined].filter((x) => x !== undefined);
  if (picked.length > 1) throw new CliError("give one of --tier, --pin and --default");
  const model = tier !== undefined ? { tier } : pin !== undefined ? { pin } : dflt === true ? { default: true } : fromFile;
  const all = Array.isArray(reset) && reset.length === 1 && reset[0] === "all";
  return { ...rest, ...(model ? { model } : {}), ...(reset === undefined ? {} : { reset: all ? true : reset }) };
}

const AGENTS: Op[] = [
  { id: "agents.list", method: "GET", path: "/api/agents", text: agentsListText, summary: "Every agent: model, tools, usage, where it is installed" },
  { id: "agents.show", method: "GET", path: "/api/agents/:name", summary: "One agent with its prompt and defaults" },
  { id: "agents.create", method: "POST", path: "/api/agents", summary: "Create an agent (tools none = all except Agent; it joins only the --divisions given). --prompt takes an agent .md: its front matter gives description, tools, skills and model unless a flag is given; --skills preloads skills", etag: AGENTS_ETAG,
    fields: [text("name", { required: true, hint: "name" }), ...AGENT_FIELDS, { name: "divisions", type: "list", hint: "id,..." }],
    body: (v) => { const b = agentBody(v); return { tools: null, ...b, model: b.model ?? { tier: "work" } }; } },
  { id: "agents.edit", method: "PATCH", path: "/api/agents/:name", summary: "Change an agent; --reset all|field,... goes back to the default first; --skills none clears the preloaded skills", etag: AGENTS_ETAG,
    before: agentPath, body: agentBody,
    fields: [...AGENT_FIELDS, { name: "default", type: "bool" }, { name: "disallowed_tools", type: "list", nullable: true, hint: "A,B|none" }, text("color", { hint: "color" }), { name: "reset", type: "list", hint: "all|field,..." }] },
  { id: "agents.enable", method: "PATCH", path: "/api/agents/:name", summary: "Turn a disabled preset on", etag: AGENTS_ETAG, body: () => ({ enabled: true }) },
  { id: "agents.disable", method: "PATCH", path: "/api/agents/:name", summary: "Turn a preset off (its file is removed, the role is kept)", etag: AGENTS_ETAG, before: agentPath, body: () => ({ enabled: false }) },
  { id: "agents.delete", method: "DELETE", path: "/api/agents/:name", summary: "Delete a custom agent, or disable a preset", etag: AGENTS_ETAG, destructive: true, before: agentPath },
  { id: "agents.use", method: "GET", path: "/api/agent-use", summary: "Which sessions used which agent, newest first (200 at most)", fields: [text("since", { hint: "7d|24h|date" })] },
  { id: "roles.usage", method: "GET", path: "/api/roles", summary: "Usage per role and model", fields: [...RANGE, ...PAGE] },
  { id: "tiers.list", method: "GET", path: "/api/tiers", summary: "Tiers with model, price and 30-day usage" },
  { id: "tiers.set", method: "PUT", path: "/api/tiers/:tier", summary: "Change the model behind a tier (think, work, basic)", etag: bodyEtag("/api/tiers"),
    before: () => "/api/tiers", fields: [text("model", { required: true, hint: "model-id" })] },
  { id: "tiers.refresh", method: "POST", path: "/api/tiers/refresh", summary: "Fetch the live model lists now (at most once a minute)", body: () => ({}) },
];

const MONEY: Op[] = [
  { id: "budget.show", method: "GET", path: "/api/budget", summary: "Budget state, limits, routing and plan guard" },
  { id: "budget.set", method: "PUT", path: "/api/smart", summary: "Change routing, plan guard or the budget limits", etag: bodyEtag("/api/budget"), before: () => "/api/budget",
    fields: [text("routing", { values: ["auto", "saver", "off"], nullable: true }), { name: "planGuard", type: "bool", nullable: true, hint: "true|false|none" }, { name: "enabled", type: "bool", nullable: true, hint: "true|false|none" },
      { name: "dailyUsd", type: "number", nullable: true, hint: "usd|none" },{ name: "weeklyUsd", type: "number", nullable: true, hint: "usd|none" },
      { name: "goOnAfterAdd", type: "bool", hint: "true|false (owner only)" }, { name: "goOnNewDay", type: "bool", hint: "true|false (owner only)" }],
    body: ({ routing, planGuard, goOnAfterAdd, goOnNewDay, ...budget }) => {
      const goOn = { ...(goOnAfterAdd === undefined ? {} : { afterAdd: goOnAfterAdd }), ...(goOnNewDay === undefined ? {} : { newDay: goOnNewDay }) };
      return { ...(routing === undefined ? {} : { routing }), ...(planGuard === undefined ? {} : { planGuard }), ...(Object.keys(goOn).length ? { goOn } : {}), ...(Object.keys(budget).length ? { budget } : {}) };
    } },
  { id: "budget.add", method: "POST", path: "/api/budget/override", summary: "Raise today's limit by $5 (until midnight)", destructive: true, before: () => "/api/budget", body: () => ({ confirm: true }) },
  { id: "usage.overview", method: "GET", path: "/api/overview", summary: "The Overview page: totals, previous window, by day, model and role", fields: RANGE },
  { id: "usage.teams", method: "GET", path: "/api/usage/teams", summary: "Spend per team (division) with each team's top agents", fields: RANGE },
  { id: "usage.meta", method: "GET", path: "/api/meta", summary: "Tiers and roles of this install" },
];

const HIDDEN_ETAG = bodyEtag("/api/projects/hidden");
const PROJECTS: Op[] = [
  { id: "projects.list", method: "GET", path: "/api/projects", summary: "Usage per project", fields: [...RANGE, text("hidden", { values: ["exclude", "only", "include"] }), ...PAGE] },
  { id: "projects.hidden", method: "GET", path: "/api/projects/hidden", summary: "Projects hidden from the list" },
  { id: "projects.hide", method: "PUT", path: "/api/projects/hidden", summary: "Hide or show projects", etag: HIDDEN_ETAG,
    fields: [{ name: "add", type: "list", hint: "dir,..." }, { name: "remove", type: "list", hint: "dir,..." }] },
];

const session = (v: Values) => `/api/sessions/${encodeURIComponent(String(v.id))}`;
const FILTERS: Field[] = [...RANGE, text("q", { hint: "text" }), { name: "family", type: "list", values: FAMILIES }, { name: "role", type: "list", hint: "role" },
  { name: "status", type: "list", values: SESSION_STATUSES }, text("archived", { values: ["exclude", "only", "include"] })];
const SESSIONS: Op[] = [
  { id: "sessions.list", method: "GET", path: "/api/sessions", summary: "Sessions with usage", fields: [...FILTERS, text("sort", { values: SESSION_SORTS }), text("dir", { values: ["asc", "desc"], hint: "asc|desc" }), ...PAGE] },
  { id: "sessions.groups", method: "GET", path: "/api/sessions/groups", summary: "Sessions grouped", fields: [text("by", { required: true, values: SESSION_GROUPS }), ...FILTERS] },
  { id: "sessions.summary", method: "GET", path: "/api/sessions/summary", summary: "Sessions totals vs the previous window, the biggest session and per-day totals", fields: [...FILTERS, text("tz", { hint: "minutes east of UTC" })] },
  { id: "sessions.show", method: "GET", path: "/api/sessions/:id", summary: "One session: agents, models, tools, context" },
  { id: "sessions.requests", method: "GET", path: "/api/sessions/:id/requests", summary: "A session's requests", fields: PAGE },
  { id: "sessions.request-groups", method: "GET", path: "/api/sessions/:id/requests/groups", summary: "A session's requests grouped", fields: [text("by", { required: true, values: ["agent", "family", "stop"] })] },
  { id: "sessions.timeline", method: "GET", path: "/api/sessions/:id/timeline", summary: "A session's prompts in order", fields: PAGE },
  { id: "sessions.live", method: "GET", path: "/api/live", summary: "Sessions active in the last minutes" },
  { id: "sessions.archive", method: "PUT", path: "/api/sessions/archive", summary: "Hide sessions (reversible), or bring them back", fields: [{ name: "archive", type: "list", hint: "id,..." }, { name: "unarchive", type: "list", hint: "id,..." }] },
  { id: "sessions.forget", method: "POST", path: "/api/sessions/forget", summary: "Delete archived sessions from the database for good (transcripts stay)", destructive: true,
    fields: [{ name: "ids", type: "list", required: true, hint: "id,..." }], before: (v) => session({ id: (v.ids as string[])[0] }), body: (v) => ({ ...v, confirm: true }) },
];

const SYSTEM: Op[] = [
  { id: "devices.list", method: "GET", path: "/api/devices", summary: "Paired phones" },
  { id: "devices.revoke", method: "DELETE", path: "/api/devices/:id", summary: "Unpair one phone", destructive: true, before: () => "/api/devices" },
  { id: "service.show", method: "GET", path: "/api/service", summary: "Whether the dashboard runs as a service" },
  { id: "service.install", method: "POST", path: "/api/service/install", summary: "Run the dashboard at login", destructive: true, before: () => "/api/service", body: () => ({}) },
  { id: "service.uninstall", method: "POST", path: "/api/service/uninstall", summary: "Remove the service", destructive: true, before: () => "/api/service", body: () => ({}) },
  { id: "service.restart", method: "POST", path: "/api/service/restart", summary: "Restart the service", destructive: true, before: () => "/api/service", body: () => ({}) },
  { id: "privacy.show", method: "GET", path: "/api/privacy", summary: "Privacy mode of the running dashboard", live: true },
  { id: "privacy.set", method: "PUT", path: "/api/privacy", summary: "Turn privacy mode of the running dashboard on or off", live: true, fields: [{ name: "on", type: "bool", required: true }] },
  { id: "statusline.show", method: "GET", path: "/api/statusline", text: statusLineText, summary: "The status line in Claude Code: what is on, a preview, why it may not show", fields: [text("project", { hint: "dir" })] },
  { id: "statusline.use", method: "PUT", path: "/api/statusline", text: statusLineText, summary: "Show the standard or minimal status line, or turn it off", etag: bodyEtag("/api/statusline"), before: () => "/api/statusline",
    fields: [text("mode", { required: true, values: ["standard", "minimal", "off"] })] },
  { id: "decisions.list",method: "GET", path: "/api/decisions", summary: "Managers' decisions, newest first", fields: [text("project", { hint: "dir" }), text("manager", { hint: "id" }), text("decision", { hint: "d" }), { name: "limit", type: "int" }, text("before", { hint: "cursor" })] },
  { id: "decisions.projects", method: "GET", path: "/api/decisions/projects", summary: "Projects with recorded decisions" },
  { id: "audit.list", method: "GET", path: "/api/policy/audit", summary: "Hook decisions and managers' changes", fields: [text("since", { hint: "7d|24h|date" }), { name: "role", type: "list", hint: "role" }, { name: "decision", type: "list", hint: "d" }, text("q", { hint: "text" }), { name: "page", type: "int" }, { name: "size", type: "int" }] },
  { id: "policy.show", method: "GET", path: "/api/policy", summary: "The protection mode and the cells the owner set (change them: claude-manager protect, claude-manager policy set)" },
  { id: "policy.requests", method: "GET", path: "/api/policy/requests", summary: "Permission requests waiting for the owner" },
  { id: "policy.authority", method: "GET", path: "/api/authority", summary: "What a manager may grant, and the active grants" },
  { id: "policy.delegation", method: "PUT", path: "/api/authority/delegation", summary: "Change what managers may grant", etag: bodyEtag("/api/authority"), before: () => "/api/authority",
    fields: [{ name: "caps", type: "list", values: CAPABILITIES, hint: "cap,..." }, { name: "maxTtlMin", type: "int", hint: "min" }] },
  { id: "policy.revoke-all", method: "DELETE", path: "/api/authority/grants", summary: "End every temporary permission", destructive: true, before: () => "/api/authority", body: () => ({ confirm: true }) },
  { id: "sleep.status", method: "GET", path: "/api/policy/sleep", summary: "Whether the owner is asleep, until when, who started it and why (change it: claude-manager sleep)" },
  { id: "sleep.report", method: "GET", path: "/api/policy/sleep/report", summary: "Stored reports of the current or last sleep", fields: [text("since", { hint: "date" }), text("session", { hint: "session" })] },
];

export const CORE_OPS: readonly Op[] = [...AGENTS, ...MONEY, ...PROJECTS, ...SESSIONS, ...SYSTEM];
