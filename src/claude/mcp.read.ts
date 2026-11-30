import { stat } from "node:fs/promises";
import { join } from "node:path";
import { claudeStateFile } from "../app.paths.ts";
import type { ClaudeProject, McpServer } from "../server/claude.types.ts";
import { enabledPluginRoots, readJsonObject } from "./md.plugins.ts";
import { tildify } from "./path.display.ts";
import { maskDeep, maskText } from "./secret.mask.ts";
import { type ReadOpts, readSources } from "./settings.read.ts";
import { MAX_SETTINGS_BYTES } from "./settings.write.ts";
import { FileTooLargeError, readTextCapped } from "./text.file.ts";

// MCP servers as configured (PLAN/17 §5), never connected to. ~/.claude.json is read only for `mcpServers` and
// `projects[root|cwd].{mcpServers,disabledMcpServers,enabledMcpServers}`; nothing else from it leaves this module.

/** Cap for ~/.claude.json, which Claude Code keeps growing. */
export const MAX_STATE_BYTES = 32 * 1024 * 1024;
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : []);

interface ProjectEntry { mcpServers: Obj; disabled: string[]; enabled: string[] }
interface StateSubset { user: Obj; projects: Map<string, ProjectEntry>; warnings: string[] }
let cache: { key: string; subset: StateSubset } | null = null;
const MIB = 1024 * 1024;

/**
 * A JSON object file read for the MCP view. A missing file is {} with no warning; a file that is too large, unreadable,
 * broken or not an object is {} WITH a warning, so the tab never shows "none configured" for a file it could not read.
 */
async function readObjectWarn(path: string, name: string, maxBytes: number): Promise<{ obj: Obj; warnings: string[] }> {
  const skip = (why: string) => ({ obj: {} as Obj, warnings: [`${name} ${why}; its MCP servers are not shown`] });
  try {
    const text = await readTextCapped(path, maxBytes);
    if (text === undefined) return { obj: {}, warnings: [] };
    const parsed: unknown = JSON.parse(text);
    return isObj(parsed) ? { obj: parsed, warnings: [] } : skip("is not a JSON object");
  } catch (err) {
    if (err instanceof FileTooLargeError) return skip(`is ${Math.ceil(err.bytes / MIB)} MiB, over the ${err.maxBytes / MIB} MiB limit`);
    return skip(`could not be read (${maskText((err as Error).message).text})`); // a parse error can quote the file
  }
}

function subsetOf(raw: Obj, warnings: string[]): StateSubset {
  const projects = new Map<string, ProjectEntry>();
  for (const [path, p] of Object.entries(isObj(raw.projects) ? raw.projects : {})) {
    if (!isObj(p)) continue;
    projects.set(path, { mcpServers: isObj(p.mcpServers) ? p.mcpServers : {}, disabled: strings(p.disabledMcpServers), enabled: strings(p.enabledMcpServers) });
  }
  return { user: isObj(raw.mcpServers) ? raw.mcpServers : {}, projects, warnings };
}

/** The allowed subset of ~/.claude.json; re-parsed only when mtime or size changed. */
async function readState(): Promise<StateSubset> {
  const path = claudeStateFile();
  let key: string;
  try {
    const s = await stat(path);
    key = `${path}:${s.mtimeMs}:${s.size}`;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { user: {}, projects: new Map(), warnings: [] };
    throw new Error(`stat ${path}: ${(err as Error).message}`, { cause: err });
  }
  if (cache?.key === key) return cache.subset;
  const read = await readObjectWarn(path, "~/.claude.json", MAX_STATE_BYTES);
  const subset = subsetOf(read.obj, read.warnings);
  // ponytail: Claude Code rewrites ~/.claude.json often; a read that lands mid-rewrite shows the parse warning once and
  // isn't cached, so the next GET re-parses. Retry inside one request if that warning shows up in practice.
  if (!read.warnings.length) cache = { key, subset };
  return subset;
}

type Transport = McpServer["transport"];
const TRANSPORTS: readonly string[] = ["stdio", "http", "sse", "ws"];

function toServer(name: string, scope: McpServer["scope"], cfg: unknown): McpServer | null {
  if (!isObj(cfg)) return null;
  const typed = typeof cfg.type === "string" && TRANSPORTS.includes(cfg.type) ? (cfg.type as Transport) : null;
  const transport: Transport = typed ?? (typeof cfg.url === "string" ? "http" : "stdio");
  const raw = transport === "stdio" ? [cfg.command, ...strings(cfg.args)].filter((s) => typeof s === "string").join(" ") : String(cfg.url ?? "");
  const masked = maskDeep({ env: cfg.env ?? {}, headers: cfg.headers ?? {} }) as { env: Record<string, string>; headers: Record<string, string> };
  return { name, scope, transport, target: maskText(tildify(raw)).text, env: masked.env, headers: masked.headers, status: "configured", toggle: false };
}

function fromMap(scope: McpServer["scope"], map: Obj, prefix = ""): McpServer[] {
  return Object.entries(map).flatMap(([n, c]) => toServer(prefix + n, scope, c) ?? []);
}

/** Servers a plugin declares: `<installPath>/.mcp.json` (wrapped or flat) or `mcpServers` in its plugin.json. */
async function pluginServers(installPath: string, plugin: string): Promise<McpServer[]> {
  const mcp = await readJsonObject(join(installPath, ".mcp.json"));
  const manifest = await readJsonObject(join(installPath, ".claude-plugin", "plugin.json"));
  const map = isObj(mcp.mcpServers) ? mcp.mcpServers : isObj(manifest.mcpServers) ? manifest.mcpServers : mcp;
  return fromMap("plugin", map, `plugin:${plugin}:`);
}

async function projectMap(project: ClaudeProject): Promise<{ map: Obj; warnings: string[] }> {
  const { obj, warnings } = await readObjectWarn(join(project.root, ".mcp.json"), ".mcp.json", MAX_SETTINGS_BYTES);
  return { map: isObj(obj.mcpServers) ? obj.mcpServers : {}, warnings };
}

/** Servers in precedence order local > project > user > plugin; a name already taken makes the later row "shadowed". */
export async function readMcp(project: ClaudeProject | null, opts: ReadOpts = {}): Promise<{ servers: McpServer[]; warnings: string[] }> {
  const state = await readState();
  const files = (await readSources(project?.cwd ?? null, opts)).flatMap((s) => (s.parsed ? [s.parsed] : []));
  const settings = Object.assign({}, ...files) as Obj; // scalars: lowest first, so the highest scope wins
  const here = project ? [state.projects.get(project.root), state.projects.get(project.cwd)].filter((e): e is ProjectEntry => !!e) : [];
  const off = new Set(here.flatMap((e) => e.disabled));
  // The approval lists are arrays, which Claude Code concatenates across user, project, local and managed.
  const approved = new Set(files.flatMap((f) => strings(f.enabledMcpjsonServers)));
  const rejected = new Set(files.flatMap((f) => strings(f.disabledMcpjsonServers)));
  const local = fromMap("local", Object.assign({}, ...here.map((e) => e.mcpServers)));
  const proj = project ? await projectMap(project) : { map: {}, warnings: [] as string[] };
  const project_ = fromMap("project", proj.map);
  for (const s of project_) {
    s.toggle = true;
    s.status = rejected.has(s.name) ? "rejected" : approved.has(s.name) || settings.enableAllProjectMcpServers === true ? "configured" : "pending-approval";
  }
  const plugins = (await Promise.all((await enabledPluginRoots(project)).map((p) => pluginServers(p.installPath, p.name)))).flat();
  const taken = new Set<string>();
  const servers = [...local, ...project_, ...fromMap("user", state.user), ...plugins].map((s) => {
    if (taken.has(s.name)) return { ...s, status: "shadowed" as const, toggle: false };
    taken.add(s.name);
    return off.has(s.name) && s.status === "configured" ? { ...s, status: "disabled" as const } : s;
  });
  return { servers, warnings: [...state.warnings, ...proj.warnings] };
}

/** Names in the repo's `.mcp.json`, for validating a toggle. */
export async function projectServerNames(project: ClaudeProject): Promise<string[]> {
  return Object.keys((await projectMap(project)).map);
}
