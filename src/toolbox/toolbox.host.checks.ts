import { hostname } from "node:os";
import { basename, sep } from "node:path";
import { appDir } from "../app.paths.ts";
import { loadConfig } from "../config/config.store.ts";
import { projectRootOf } from "../host/pins.ts";
import { resolveRoles } from "../roles/roles.registry.ts";
import { realPath } from "../storage/path.real.ts";
import { projectOf } from "../supervise/token.state.ts";
import { accessOf, auditSnapshot } from "../tools/tools.access.ts";
import { declaredReach, isArchived, mayRun } from "./rules.state.ts";
import { readHistory } from "./store.history.ts";
import { loadVersion } from "./store.read.ts";
import type { Actor, HistoryEvent, LoadedVersion, ToolboxReach } from "./store.types.ts";
import { historyProblem, settleHistory } from "./toolbox.history.state.ts";
import { claimPermit, argvHash, type Permit, type PermitVerb } from "./toolbox.permit.ts";

// Everything the host judges before it does anything. A `Refused` carries the plain sentence the agent reads.

export class Refused extends Error {
  override name = "Refused";
}

/** Never taken from a command. */
export const OWNER_VERBS = ["approve", "share", "archive", "restore"];

const NO_PERMIT = "no permit for this command: run it again as one plain command of its own, with nothing before or after it. If it was one already, do this step with your ordinary tools and say in your report that `claude-manager tools` got no permit.";

/** A project's id in the history: its root folder's name and a hash, the same for every worktree of it. */
export function toolProject(cwd: string): string {
  const root = projectRootOf(projectOf(realPath(cwd)));
  return `${basename(root)}-${new Bun.CryptoHasher("sha256").update(root).digest("hex").slice(0, 8)}`;
}

export const deviceId = (): string => new Bun.CryptoHasher("sha256").update(hostname()).digest("hex").slice(0, 12);

/** Who did it, from the permit alone. No `agentId` is the main agent, whatever `agentType` says. */
export function actorOf(p: Permit): Actor {
  const device = deviceId();
  return p.agentId
    ? { agentType: p.agentType || "unknown", managerId: p.managerId, agentId: p.agentId, device }
    : { agentType: p.agentType || "manager", managerId: p.managerId, session: p.session, device };
}

/** Claims the one-use permit for exactly these words from this folder. */
export function claim(verb: PermitVerb, argv: unknown, cwd: unknown): { permit: Permit; words: string[] } {
  if (!Array.isArray(argv) || !argv.every((w): w is string => typeof w === "string") || typeof cwd !== "string" || !cwd) {
    throw new Refused("the command could not be read.");
  }
  if (OWNER_VERBS.includes(argv[0]!)) throw new Refused(`\`tools ${argv[0]}\` is not a command: only the owner decides that.`);
  if (argv[0] !== verb) throw new Refused("the command does not match what was asked.");
  const permit = claimPermit(argvHash(argv), cwd);
  if (!permit || permit.verb !== verb) throw new Refused(NO_PERMIT);
  return { permit, words: argv };
}

/** `run <id> [--version n] -- …` and `test <id> [--version n]`. The tool's own arguments start at the first `--`. */
function parseStart(words: string[]): { id: string; version?: number; args: string[] } {
  const dash = words.indexOf("--");
  const run = words[0] === "run";
  const head = words.slice(1, run && dash >= 0 ? dash : words.length);
  const [id = "", flag, n] = head;
  const shaped = (!run || dash > 0) && (head.length === 1 || (head.length === 3 && flag === "--version" && /^[1-9]\d{0,8}$/.test(n!)));
  if (!shaped) throw new Refused("the command is not in the form `tools run <id> [--version n] -- <args>` or `tools test <id> [--version n]`.");
  return { id, version: n === undefined ? undefined : Number(n), args: run ? words.slice(dash + 1) : [] };
}

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const sameReach = (a: ToolboxReach, b: ToolboxReach) =>
  a.project === b.project && a.network === b.network && sameList(a.hosts ?? [], b.hosts) && sameList(a.secrets ?? [], b.secrets);

/** Whether the stored version is what the hook judged: hash and reach of the permit, the files and the history agree. */
export function isStored(permit: Permit, loaded: LoadedVersion, events: HistoryEvent[]): boolean {
  const reach = declaredReach(events, loaded.manifest.version);
  return loaded.sha256 === permit.sha256 && sameReach(permit.reach!, reach) && sameReach(loaded.manifest.reach, reach);
}

/** The history must be the host's own and whole, and the tool in use unless `archivedToo`. */
export function checkHistory(id: string, { archivedToo = false } = {}) {
  settleHistory(id);
  const problem = historyProblem(id);
  if (problem) throw new Refused(problem);
  const { events, broken } = readHistory(id);
  if (broken.length) throw new Refused(`tool ${id} has a damaged history line (${broken.map((b) => b.line).join(", ")}), so it is not used.`);
  if (!archivedToo && isArchived(events)) throw new Refused(`tool ${id} is archived.`);
  return events;
}

/** They make and judge tools, so they may test one that uses the web, without seeing what it brought back. */
const BLIND_TESTERS = ["toolsmith", "reviewer"];

/**
 * A worker gets no more than its role: changing the project needs Edit or Write, the network needs WebFetch.
 * True when it may go on but must not see any output.
 */
async function checkRole(permit: Permit, reach: ToolboxReach): Promise<boolean> {
  if (!permit.agentId) return false;
  const change = permit.verb === "run" && reach.project === "change";
  if (!change && !reach.network) return false;
  const config = await loadConfig();
  const role = resolveRoles(config).find((r) => r.name === permit.agentType);
  if (!role) throw new Refused(`your role is not known, so it may not ${change ? "change files" : "use the web"} through a tool.`);
  const snap = auditSnapshot(config);
  const may = (tool: string) => accessOf(snap, role, tool) !== "no";
  if (change && !may("Edit") && !may("Write")) throw new Refused("your role may not change files.");
  if (!reach.network || may("WebFetch")) return false;
  if (permit.verb !== "test" || !BLIND_TESTERS.includes(role.name)) throw new Refused("your role may not use the web.");
  return true;
}

export interface Start {
  id: string;
  version: number;
  args: string[];
  loaded: LoadedVersion;
  reach: ToolboxReach;
  /** The caller's own working copy, given to the tool. */
  projectRoot: string;
  project: string;
  /** Nothing the tool writes, nor any text made from it, may reach the caller, a log or a record. */
  hidden: boolean;
}

/** The permit's version, checked against the call and the store. Never picks a version itself. */
export async function checkStart(permit: Permit, words: string[]): Promise<Start> {
  const { id, version: asked, args } = parseStart(words);
  const version = permit.version!;
  if (permit.id !== id || (asked !== undefined && asked !== version)) throw new Refused("the permit was given for another tool or version.");
  const events = checkHistory(id);
  let loaded: LoadedVersion;
  try {
    loaded = loadVersion(id, version);
  } catch (err) {
    throw new Refused(`${(err as Error).message}.`);
  }
  const reach = declaredReach(events, version);
  if (!isStored(permit, loaded, events)) {
    throw new Refused(`tool ${id} v${version} is not what was checked when the command was allowed.`);
  }
  if (reach.secrets.length) throw new Refused(`tool ${id} needs a secret, which tools cannot be given yet.`);
  const project = toolProject(permit.cwd);
  const checkMayRun = (now: HistoryEvent[]) => {
    // The runner itself refuses a computer that cannot confine.
    if (!mayRun(now, version, project, true)) throw new Refused(`tool ${id} v${version} was made in another project and is not shared with this one.`);
  };
  checkMayRun(events);
  const projectRoot = projectRootOf(realPath(permit.cwd));
  if (reach.project !== "none" && touchesAppDir(projectRoot)) {
    throw new Refused(`tool ${id} works on the project, so it cannot start inside claude-manager's own data folder, nor in a folder that holds it.`);
  }
  const hidden = await checkRole(permit, reach);
  checkMayRun(checkHistory(id)); // the owner may have archived it or stopped sharing it during the await
  return { id, version, args, loaded, reach, project, projectRoot, hidden };
}

/** Whether a resolved folder is, holds or lies inside the app's data folder. Case is ignored: macOS file systems do. */
function touchesAppDir(folder: string): boolean {
  const slashed = (path: string) => (path.endsWith(sep) ? path : path + sep).toLowerCase();
  const app = slashed(realPath(appDir()));
  const path = slashed(folder);
  return path.startsWith(app) || app.startsWith(path);
}
