import type { Database } from "bun:sqlite";
import { maskText } from "../claude/secret.mask.ts";
import type { Config } from "../config/config.store.ts";
import { projectLabel } from "../host/session.name.ts";
import { isPrivate, privateList } from "../projects/projects.private.ts";
import { privatePath } from "../server/privacy.state.ts";
import { shareAsk } from "../toolbox/rules.share.ts";
import { isReviewed, isSentBack, liveVersion, sameActor, versionState } from "../toolbox/rules.state.ts";
import { readHistory } from "../toolbox/store.history.ts";
import { listTools, listVersions, refuseLink, toolboxDir } from "../toolbox/store.paths.ts";
import { loadVersion } from "../toolbox/store.read.ts";
import { checkCases, checkManifest } from "../toolbox/store.schema.ts";
import type { HistoryEvent, ManifestInput, ToolboxReach } from "../toolbox/store.types.ts";
import { historyProblem } from "../toolbox/toolbox.history.state.ts";
import { toolProject } from "../toolbox/toolbox.host.checks.ts";
import { readRuns, runsLog, type RunLine } from "../toolbox/toolbox.runs.ts";
import { type DiskVersion, readDiskVersion, warnOnce } from "./tools.toolbox.files.ts";
import { type Reach, TOOL_GROUPS, toolKey, type ToolboxDetail, type ToolboxProblem, type ToolboxFacts, type ToolboxReview, type ToolboxRun, type ToolboxVersion, type ToolRow } from "./tools.types.ts";

// The tools the agents made, as the audit page shows them. Every read here leaves the store as it is.

export const TEXT_MAX = 40_000;
/** All file texts of one reply together, and how many versions may carry files. */
const REPLY_TEXT_MAX = 600_000;
const VERSIONS_WITH_FILES = 10;
const RUNS_SHOWN = 20;
/** As the command line judges state: the host refuses a computer that cannot confine. */
const CAN_CONFINE = true;

const mask = (text: string) => maskText(text).text;

/**
 * The history names a project as "<folder>-<hash>". It is shown by folder name, and as "" when it is private or hidden,
 * or could be: an id no recorded session explains, while the owner keeps some projects private.
 */
export function projectNamer(db: Database, config: Config): (id: string) => string {
  const known = new Map<string, string>();
  const cwds = db.query<{ cwd: string }, []>("SELECT DISTINCT project_cwd AS cwd FROM sessions WHERE project_cwd IS NOT NULL").all();
  const listed = [...privateList(config), ...(config.hiddenProjects ?? [])];
  for (const cwd of [...cwds.map((r) => r.cwd), ...listed]) {
    try {
      const id = toolProject(cwd);
      // One private folder of a project (they share an id) hides its name.
      if (isPrivate(cwd, config)) known.set(id, "");
      else if (!known.has(id)) known.set(id, projectLabel(privatePath(id.replace(/-[0-9a-f]{8}$/, ""))));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") warnOnce(`tools: naming a project of the toolbox: ${(err as Error).message}`);
    }
  }
  return (id) => known.get(id) ?? (listed.length ? "" : id.replace(/-[0-9a-f]{8}$/, ""));
}

/** Every recorded run line; `failed` when the record cannot be read (a link is not followed). */
export function toolboxRunLines(): { lines: RunLine[]; failed: boolean } {
  try {
    refuseLink(toolboxDir());
    refuseLink(runsLog());
    const lines = readRuns().filter((l) => typeof l?.id === "string" && typeof l.at === "string");
    return { lines, failed: false };
  } catch (err) {
    warnOnce(`tools: reading the toolbox runs: ${(err as Error).message}`);
    return { lines: [], failed: true };
  }
}

export const runAgent = (l: RunLine): string => (l.agentId ? l.agentType || "helper" : "main");

interface Tool { id: string; events: HistoryEvent[]; versions: number[]; distrust?: ToolboxProblem }

function openTool(id: string): Tool {
  const tool: Tool = { id, events: [], versions: [] };
  try {
    const changed = historyProblem(id);
    const { events, broken } = readHistory(id);
    tool.events = events;
    tool.distrust = changed ? "changed" : broken.length ? "unreadable" : undefined;
    tool.versions = listVersions(id);
  } catch (err) {
    warnOnce(`tools: reading tool ${id}: ${(err as Error).message}`);
    tool.distrust = "unreadable";
  }
  // A version the history knows but whose folder is gone is still shown.
  tool.versions = [...new Set([...tool.versions, ...tool.events.map((e) => e.version)])].sort((a, b) => a - b);
  if (!tool.versions.length) tool.distrust ??= "unreadable";
  return tool;
}

/** Why this version would not run, judged by the store itself; undefined when it would load. */
function problemOf(tool: Tool, version: number, disk: DiskVersion): ToolboxProblem | undefined {
  if (tool.distrust) return tool.distrust;
  if (disk.odd) return "changed";
  try {
    loadVersion(tool.id, version);
    return undefined;
  } catch (err) {
    warnOnce(`tools: ${tool.id} v${version}: ${(err as Error).message}`);
    const code = (err as NodeJS.ErrnoException).code;
    return code && code !== "ENOENT" ? "unreadable" : "changed";
  }
}

function parsed<T>(disk: DiskVersion, path: string, check: (value: T) => void): T | undefined {
  const file = disk.files.find((f) => f.path === path);
  if (!file?.whole) return undefined;
  try {
    const value = JSON.parse(file.bytes.toString("utf8")) as T;
    check(value);
    return value;
  } catch (err) {
    warnOnce(`tools: a toolbox ${path} is not usable: ${(err as Error).message}`);
    return undefined;
  }
}

const created = (tool: Tool, version: number) => tool.events.find((e) => e.event === "created" && e.version === version);

/** The verdict the store's rules count on a version's own content; undefined when none counts. */
function reviewOf(tool: Tool, version: number): ToolboxReview | undefined {
  const made = created(tool, version);
  if (!made) return undefined;
  const back = isSentBack(tool.events, version);
  if (!back && !isReviewed(tool.events, version)) return undefined;
  const verdict = tool.events.findLast((e) => e.event === "reviewed" && e.version === version && e.sha256 === made.sha256
    && (back ? e.ok === false && e.by.agentId !== made.by.agentId : e.ok !== false && !!e.by.agentId && !sameActor(e.by, made.by)));
  return verdict && { ok: !back, who: verdict.by.agentType, at: verdict.at, why: mask(verdict.why) };
}

const reachWords = (r: ToolboxReach): Reach[] => [
  ...(r.project === "read" ? ["reads" as const] : r.project === "change" ? ["changes" as const] : []),
  ...(r.network ? ["sends" as const] : []),
];

/** What he is asked about, or said no to. The words are those of that very version, and a version that would not run is not offered. */
function shareOf(tool: Tool): ToolboxFacts["share"] {
  const ask = shareAsk(tool.events, CAN_CONFINE);
  if (!ask) return undefined;
  const disk = readDiskVersion(tool.id, ask.version);
  const manifest = !problemOf(tool, ask.version, disk) && parsed<ManifestInput>(disk, "tool.json", checkManifest);
  if (!manifest) return undefined;
  const purpose = { en: mask(manifest.purpose.en), id: mask(manifest.purpose.id) };
  return { version: ask.version, sha256: ask.sha256, may: ask.reach, purpose, answered: ask.answered };
}

function toolRow(id: string, project: (id: string) => string, seen: ReadonlySet<string> | null): ToolRow {
  const tool = openTool(id);
  const version = tool.versions.at(-1) ?? null;
  const disk = version === null ? { files: [], odd: true, more: false } : readDiskVersion(id, version);
  let problem = version === null ? tool.distrust : problemOf(tool, version, disk);
  const live = problem ? null : liveVersion(tool.events, CAN_CONFINE);
  if (live !== null && live !== version) problem = problemOf(tool, live, readDiskVersion(id, live));
  const manifest = parsed<ManifestInput>(disk, "tool.json", checkManifest);
  if (!manifest) problem ??= "unreadable";
  const reach = problem || !manifest ? null : manifest.reach;
  const state = problem || version === null ? null : versionState(tool.events, version, CAN_CONFINE);
  const share = problem || state === "archived" ? undefined : shareOf(tool);
  return {
    name: id,
    origin: "toolbox",
    group: manifest && TOOL_GROUPS.includes(manifest.group) ? manifest.group : "other",
    does: manifest ? { en: mask(manifest.purpose.en), id: mask(manifest.purpose.id) } : null,
    reach: reach && reachWords(reach),
    roles: (manifest?.usedBy ?? []).map((name) => ({ name: mask(name), access: "yes" as const })),
    ...(manifest ? { inputs: manifest.args.map((a) => mask(a.name)) } : {}),
    isNew: seen !== null && !seen.has(toolKey({ name: id, origin: "toolbox" })),
    toolbox: {
      state,
      version,
      live: problem ? null : live,
      madeBy: (version !== null && created(tool, version)?.by.agentType) || "",
      bornIn: project(tool.events.find((e) => e.event === "created")?.project ?? ""),
      may: reach && { project: reach.project, hosts: reach.hosts, secrets: reach.secrets },
      ...(problem ? { problem } : {}),
      ...(share ? { share } : {}),
    },
  };
}

/** Folder names that are tool ids; none when there is no toolbox. */
function toolIds(): string[] {
  try {
    return listTools();
  } catch (err) {
    warnOnce(`tools: listing the toolbox: ${(err as Error).message}`);
    return [];
  }
}

export function toolboxRows(db: Database, config: Config, seen: ReadonlySet<string> | null): ToolRow[] {
  const ids = toolIds();
  if (!ids.length) return [];
  const project = projectNamer(db, config);
  return ids.map((id) => toolRow(id, project, seen));
}

function versionView(tool: Tool, version: number, budget: { text: number; versions: number }): ToolboxVersion {
  const disk = readDiskVersion(tool.id, version);
  const problem = problemOf(tool, version, disk);
  const made = created(tool, version);
  const review = reviewOf(tool, version);
  let more = disk.more;
  const files: ToolboxVersion["files"] = [];
  if (budget.versions-- > 0) {
    for (const { path, bytes, whole } of disk.files) {
      // Masked whole before it is cut, so no half of a secret slips past the mask.
      const text = mask(bytes.toString("utf8"));
      const shown = text.slice(0, Math.max(0, Math.min(TEXT_MAX, budget.text)));
      budget.text -= shown.length;
      files.push({ path, text: shown, cut: !whole || shown.length < text.length });
    }
  } else more = disk.files.length > 0;
  return {
    version,
    at: made?.at ?? "",
    madeBy: made?.by.agentType ?? "",
    why: mask(made?.why ?? ""),
    state: problem ? null : versionState(tool.events, version, CAN_CONFINE),
    ...(review ? { review } : {}),
    ...(problem ? { problem } : {}),
    files,
    more,
    cases: (parsed<ToolboxVersion["cases"]>(disk, "cases.json", checkCases) ?? []).map((c) => ({
      args: c.args.map(mask), ...(c.stdin === undefined ? {} : { stdin: mask(c.stdin) }), exit: c.exit, stdout: c.stdout.map(mask),
    })),
  };
}

function runViews(lines: RunLine[], id: string, project: (id: string) => string): ToolboxRun[] {
  const own = lines.filter((l) => l.id === id);
  const ends = new Map(own.filter((l) => l.phase === "end").map((l) => [l.runId, l]));
  return own.filter((l) => l.phase === "start").slice(-RUNS_SHOWN).reverse().map((start) => {
    const end = ends.get(start.runId);
    return {
      at: start.at, agent: runAgent(start), project: project(start.project ?? ""), version: start.version, test: start.verb === "test",
      ...(end?.ok === undefined ? {} : { ok: end.ok }), ...(end?.exitCode === undefined ? {} : { exitCode: end.exitCode }),
      ...(end?.ms === undefined ? {} : { ms: end.ms }), ...(end?.timedOut ? { timedOut: true } : {}), ...(end?.refused ? { refused: mask(end.refused) } : {}),
      ...(end?.ran ? { ran: true } : {}), ...(end?.interrupted ? { interrupted: true } : {}), ...(end?.survivors ? { survivors: end.survivors } : {}),
    };
  });
}

/** Null when there is no such tool. `id` must already match `ID_RE`. */
export function toolboxDetail(db: Database, config: Config, id: string): ToolboxDetail | null {
  if (!toolIds().includes(id)) return null;
  const tool = openTool(id);
  const project = projectNamer(db, config);
  const budget = { text: REPLY_TEXT_MAX, versions: VERSIONS_WITH_FILES };
  const { lines, failed } = toolboxRunLines();
  return {
    id,
    versions: [...tool.versions].reverse().map((v) => versionView(tool, v, budget)),
    history: [...tool.events].reverse().map((e) => ({
      at: e.at, version: e.version, event: e.event, ...(e.ok === undefined ? {} : { ok: e.ok }), who: e.by.agentType, project: project(e.project), why: mask(e.why),
    })),
    runs: runViews(lines, id, project),
    runsFailed: failed,
  };
}
