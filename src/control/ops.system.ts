import { CliError } from "../cli.error.ts";
import { AGENT_SAFE_KEYS, EDITABLE_KEYS } from "../claude/settings.keys.ts";
import type { HooksView } from "../server/claude.settings.api.ts";
import type { SettingsView } from "../server/claude.types.ts";
import type { ProcRow, UsageView } from "../server/machine.types.ts";
import { appsText } from "./ops.text.ts";
import type { ApiResult, EtagSource, Field, Op, OpRun, Values } from "./control.types.ts";

// Operations of the Claude page (settings, CLAUDE.md, skills, plugins, MCP, hooks) and the Machine page.

const C = "/api/claude";
const X = "/api/machine";
const text = (name: string, o: Partial<Field> = {}): Field => ({ name, type: "text", ...o });
const PROJECT = text("project", { query: true, hint: "dir" });
const SCOPE = text("scope", { required: true, values: ["user", "project", "local"] });
const q = (v: Values, extra: Record<string, string> = {}) => {
  const p = new URLSearchParams({ ...extra, ...(v.project ? { project: String(v.project) } : {}) });
  return p.size ? `?${p}` : "";
};
/** The etag of the settings file the write lands in; `scope` picks it. */
const scopeEtag = (scope: (v: Values) => string): EtagSource => ({
  path: (v) => `${C}/settings${q(v)}`,
  pick: (b, v) => (b as unknown as SettingsView).writableEtags?.[scope(v) as "user"],
});
const BY_SCOPE = scopeEtag((v) => String(v.scope));
const fileOf = (v: Values) => `${C}/file${q(v, { id: String(v.id) })}`;
const FILE_ETAG: EtagSource = { path: fileOf, pick: (b) => b.etag as string | undefined };
const noProject = ({ project: _p, ...rest }: Values) => rest;
const FILE_FIELDS: Field[] = [text("id", { required: true, hint: "file id" }), { name: "text", type: "file", required: true }, PROJECT];

/** A setting's typed value from its text; the API validates it again. */
function settingValue(key: unknown, raw: unknown): unknown {
  if (raw === null || typeof raw !== "string") return raw;
  const kind = EDITABLE_KEYS[String(key)]?.type;
  if (kind === "bool" && (raw === "true" || raw === "false")) return raw === "true";
  return kind === "int" && /^-?\d+$/.test(raw) ? Number(raw) : raw;
}

const CLAUDE: Op[] = [
  { id: "claude.projects", method: "GET", path: `${C}/projects`, summary: "Projects the Claude page knows (the value --project takes)" },
  { id: "claude.settings", method: "GET", path: `${C}/settings`, summary: "Effective Claude Code settings and where each comes from (secrets masked, env names only)", fields: [PROJECT] },
  { id: "claude.set", method: "PATCH", path: `${C}/settings`, summary: `Set a Claude Code setting (none removes it): ${[...AGENT_SAFE_KEYS].join(", ")} (other settings are the owner's, from the dashboard)`, etag: BY_SCOPE, before: (v) => `${C}/settings${q(v)}`,
    fields: [text("key", { required: true, hint: "key" }), text("value", { required: true, nullable: true, hint: "value|none" }), SCOPE, PROJECT], body: (v) => ({ ...noProject(v), value: settingValue(v.key, v.value) }) },
  { id: "claude.env-unset", method: "PATCH", path: `${C}/settings/env`, summary: "Remove an environment variable from a settings file (values are set by the owner only)", destructive: true, etag: BY_SCOPE, before: (v) => `${C}/settings${q(v)}`,
    fields: [text("name", { required: true, hint: "NAME" }), SCOPE, PROJECT], body: (v) => ({ ...noProject(v), value: null }) },
  { id: "claude.hooks", method: "GET", path: `${C}/hooks`, summary: "Hooks, with the event, group and index hook-delete takes", fields: [PROJECT] },
  { id: "claude.hook-delete", method: "DELETE", path: `${C}/hooks`, summary: "Remove one hook (never claude-manager's own)", destructive: true, before: (v) => `${C}/hooks${q(v)}`,
    etag: { path: (v) => `${C}/hooks${q(v)}`, pick: (b, v) => (b as unknown as HooksView).etags[v.scope as "user"] },
    fields: [SCOPE, text("event", { required: true, hint: "event" }), { name: "group", type: "int", required: true }, { name: "index", type: "int", required: true }, PROJECT], body: (v) => ({ ...noProject(v), confirm: true }) },
  { id: "claude.memory", method: "GET", path: `${C}/memory`, summary: "CLAUDE.md files, rules, imports and auto memory, with their ids", fields: [PROJECT] },
  { id: "claude.file", method: "GET", path: `${C}/file`, summary: "Text of one listed file (CLAUDE.md, skill, command or rule)", fields: [text("id", { required: true, hint: "file id" }), PROJECT] },
  { id: "claude.memory-write", method: "PUT", path: `${C}/memory`, summary: "Replace a CLAUDE.md file's text", destructive: true, etag: FILE_ETAG, before: fileOf, fields: FILE_FIELDS, body: noProject },
  { id: "claude.file-write", method: "PUT", path: `${C}/file`, summary: "Replace a skill, command or rule's text", destructive: true, etag: FILE_ETAG, before: fileOf, fields: FILE_FIELDS, body: noProject },
  { id: "claude.skills", method: "GET", path: `${C}/skills`, summary: "Skills, and whether each is on", fields: [PROJECT] },
  { id: "claude.skill-toggle", method: "PUT", path: `${C}/skills/override`, summary: "Turn a skill on or off (none = no override)", etag: BY_SCOPE, fields: [text("name", { required: true, hint: "name" }), text("value", { required: true, nullable: true, values: ["on", "off"] }), SCOPE, PROJECT], body: noProject },
  { id: "claude.new", method: "POST", path: `${C}/skills/new`, summary: "Create a skill or command from the template", fields: [text("kind", { required: true, values: ["skill", "command"] }), text("name", { required: true, hint: "name" }), text("scope", { required: true, values: ["user", "project"] }), PROJECT], body: noProject },
  { id: "claude.commands", method: "GET", path: `${C}/commands`, summary: "Slash commands", fields: [PROJECT] },
  { id: "claude.plugins", method: "GET", path: `${C}/plugins`, summary: "Installed and available plugins" },
  { id: "claude.plugin", method: "POST", path: `${C}/plugins/action`, summary: "Install, update, enable, disable or uninstall a plugin", destructive: true, before: () => `${C}/plugins`,
    fields: [text("action", { required: true, values: ["install", "update", "enable", "disable", "uninstall"] }), text("id", { required: true, hint: "plugin@marketplace" }), text("scope", { required: true, values: ["user", "project", "local"] }), text("projectPath", { hint: "dir" }), PROJECT], body: (v) => ({ ...noProject(v), confirm: true }) },
  { id: "claude.plugins-refresh", method: "POST", path: `${C}/plugins/refresh`, summary: "Read the plugin list again", body: () => ({}) },
  { id: "claude.marketplace-update", method: "POST", path: `${C}/plugins/marketplace`, summary: "Update a plugin marketplace", fields: [text("name", { required: true, hint: "name" })], body: (v) => ({ ...v, action: "update" }) },
  { id: "claude.mcp", method: "GET", path: `${C}/mcp`, summary: "MCP servers (secrets masked)", fields: [PROJECT] },
  { id: "claude.mcp-toggle", method: "PUT", path: `${C}/mcp/project-server`, summary: "Approve or reject a server of the project's .mcp.json", destructive: true, before: (v) => `${C}/mcp${q(v)}`, etag: scopeEtag(() => "local"),
    fields: [text("name", { required: true, hint: "name" }), { name: "enabled", type: "bool", required: true }, { ...PROJECT, required: true }], body: noProject },
];

const ok = (r: ApiResult) => r.status >= 200 && r.status < 300;

/** Preview, then (not on a dry run) run that plan: plans live in this process, so both happen in one call. */
async function cleanup(v: Values, { api, dryRun }: OpRun): Promise<ApiResult> {
  const preview = await api("POST", `${X}/cleanup/preview`, { item: v.item, ...(v.olderThanDays === undefined ? {} : { olderThanDays: v.olderThanDays }) });
  if (!ok(preview) || dryRun) return preview;
  const run = await api("POST", `${X}/cleanup/run`, { planId: (preview.body as { planId: string }).planId, confirm: true });
  return ok(run) ? { ...run, body: { preview: preview.body, result: run.body } } : run;
}

/** The scan's `startedAt` goes with the pid, so a reused pid is refused as on the page. */
async function kill(v: Values, { api, dryRun }: OpRun): Promise<ApiResult> {
  const listed = await api("GET", `${X}/processes`);
  if (!ok(listed)) return listed;
  const { procs } = listed.body as { procs: ProcRow[] };
  const targets = (v.pids as string[]).map((raw) => {
    const row = procs.find((p) => String(p.pid) === raw);
    if (!row) throw new CliError(`process ${raw} is not in the list; see: claude-manager machine processes`, 1, "not_found");
    return row;
  });
  if (dryRun) return { status: 200, body: { targets } };
  return api("POST", `${X}/kill`, { confirm: true, targets: targets.map(({ pid, startedAt }) => ({ pid, startedAt })) });
}

const SCAN_POLL_MS = 250;
/** A scan lives in this process, so wait for it (its own watchdog ends it). */
async function scan(_v: Values, { api, dryRun }: OpRun): Promise<ApiResult> {
  if (dryRun) return api("GET", `${X}/usage`);
  let r = await api("POST", `${X}/scan`, {});
  while (ok(r) && (r.body as UsageView).status === "scanning") {
    await Bun.sleep(SCAN_POLL_MS);
    r = await api("GET", `${X}/usage`);
  }
  return r;
}

const MACHINE: Op[] = [
  { id: "machine.system", method: "GET", path: `${X}/system`, summary: "CPU, memory, swap and disks" },
  { id: "windows.list", method: "GET", path: "/api/windows", summary: "When no dashboard window was connected (the owner's voice, video and recording stop then)", fields: [text("since", { hint: "7d|24h|date" })] },
  { id: "machine.processes", method: "GET", path: `${X}/processes`, summary: "Claude and claude-manager processes" },
  { id: "machine.apps", method: "GET", path: `${X}/apps`, text: appsText, summary: "Apps using the memory and which idle ones could be closed (read-only)" },
  { id: "machine.history", method: "GET", path: `${X}/history`, summary: "Load over the last 24 h and the last automatic tidy-up" },
  { id: "machine.usage", method: "GET", path: `${X}/usage`, summary: "Disk use at the last scan (cold: starts one)" },
  { id: "machine.scan", method: "POST", path: `${X}/scan`, summary: "Measure disk use now", run: scan },
  { id: "machine.trash", method: "GET", path: `${X}/trash`, summary: "Cleanup batches that can be restored" },
  { id: "machine.cleanup", method: "POST", path: `${X}/cleanup/run`, summary: "Move old files of one area to the trash; --dry-run previews", destructive: true, run: cleanup,
    fields: [text("item", { required: true, values: ["transcripts", "file-history", "shell-snapshots", "debug-logs", "legacy-dirs", "plans", "paste-cache", "session-env", "plugin-orphans", "vault-forgotten", "cm-leftovers"] }), { name: "olderThanDays", type: "int", hint: "days" }] },
  { id: "machine.restore", method: "POST", path: `${X}/trash/restore`, summary: "Put a trash batch back", fields: [text("batch", { required: true, hint: "batch" })] },
  { id: "machine.empty", method: "DELETE", path: `${X}/trash`, summary: "Delete a trash batch (or all) for good", destructive: true, before: () => `${X}/trash`, fields: [text("batch", { required: true, hint: "batch|all" })], body: (v) => ({ ...v, confirm: true }) },
  { id: "machine.kill", method: "POST", path: `${X}/kill`, summary: "Stop leftover processes", destructive: true, run: kill, fields: [{ name: "pids", type: "list", required: true, hint: "pid,..." }] },
];

export const SYSTEM_OPS: readonly Op[] = [...CLAUDE, ...MACHINE];
