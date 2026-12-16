import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { cleanPart } from "../control/peer.identity.ts";
import { loadState } from "../host/host.state.ts";
import { projectPart } from "../host/manager.label.ts";
import type { ManagerRecord } from "../host/manager.record.ts";

// The one header of every Telegram message a manager triggers: line 1 "<machine> · <project>" ("office · panel-termux"), so
// the owner knows what it is about when one machine runs several projects; line 2 the manager's identity ("<name> · id
// <8> · <machine> · v<version> · <branch>"). Every field comes from the host registry or the runtime, never from model text.

/** Shown when a message carries neither a project nor a cwd. */
export const PROJECT_UNKNOWN = "(project unknown)";
const SEP = " · ";
const ID_SHORT = 8;
type Log = (line: string) => void;
const stderrLog: Log = (l) => void process.stderr.write(`${l}\n`);

/**
 * Who a message is about: the machine, and the project (a folder name or a path) or, failing that, the manager's cwd.
 * `managerId` is looked up in this host's registry for what the message lacks; `remote` (a relay of another machine's
 * report) skips that lookup, `host` marks a host-level alert (no manager).
 */
export interface SenderInfo { machine: string; project?: string | null; cwd?: string | null; managerId?: string | null; remote?: boolean; host?: boolean }

const folderOf = (path: string | null | undefined): string => cleanPart(typeof path === "string" ? path.split(/[\\/]/).filter(Boolean).at(-1) : "");

/** The project folder of `s`: its project, else the folder of its cwd; "" when both are missing. */
export const senderProject = (s: Pick<SenderInfo, "project" | "cwd">): string => folderOf(s.project) || folderOf(s.cwd);

/** The registry record of the sender manager on this host; null for a remote relay, an unknown id or an unreadable state (a bug line to `log`). */
function recordOf(s: SenderInfo, log: Log): ManagerRecord | null {
  if (!s.managerId || s.remote) return null;
  try {
    return loadState().managers.find((m) => !!m && m.id === s.managerId) ?? null;
  } catch (err) {
    log(`bug: host state unreadable, so a Telegram message names no manager (${(err as Error).message})`);
    return null;
  }
}

/** The project of `s`, using the registry record's cwd when the message itself names none. */
const projectWith = (s: SenderInfo, rec: ManagerRecord | null): string => senderProject(s) || folderOf(rec?.cwd);

/** The project of a sender as its message will name it (the batching key); "" when unknown. */
export const senderProjectOf = (s: SenderInfo, log: Log = stderrLog): string => projectWith(s, recordOf(s, log));

/** The branch checked out in `cwd`, read from `.git/HEAD` (no process spawned); "" when there is none or it can't be read. */
function branchOf(cwd: string | null | undefined): string {
  if (!cwd) return "";
  try {
    for (let dir = resolve(cwd); ; dir = dirname(dir)) {
      const git = join(dir, ".git");
      if (existsSync(git)) {
        const gitDir = statSync(git).isDirectory() ? git : resolve(dir, readFileSync(git, "utf8").replace(/^gitdir:\s*/, "").trim());
        return /^ref: refs\/heads\/(.+)$/m.exec(readFileSync(join(gitDir, "HEAD"), "utf8"))?.[1]?.trim() ?? "";
      }
      if (dirname(dir) === dir) return "";
    }
  } catch {
    return ""; // a missing or odd repo only costs the branch part of the line
  }
}

const oneLine = (s: string): string => s.replace(/[`*\r\n]+/g, " ").replace(/\s+/g, " ").trim();

/** Line 2: "<name> · id <8> · <machine> · v<version> · <branch>"; a field that is not known is left out; a host alert is "host · v<version>". */
function identityLine(s: SenderInfo, rec: ManagerRecord | null, machine: string): string {
  const version = `v${pkg.version}`;
  if (s.host) return `host${SEP}${version}`;
  const id = s.managerId ? `id ${s.managerId.slice(0, ID_SHORT)}` : "";
  const parts = s.remote
    ? [machine && `node ${machine}`, id]
    : [rec ? rec.name?.trim() || (rec.cwd ? projectPart(rec.cwd) : "") : "", id, machine, version, branchOf(rec?.cwd ?? s.cwd)];
  return parts.map((p) => oneLine(p || "")).filter(Boolean).join(SEP);
}

/** The two header lines of a message: `prefix` (line 1, "<machine> · <project>"; "(project unknown)" plus a bug line to `log` when nothing names the project) and `identity` (line 2, may be ""). */
export function senderHeader(s: SenderInfo, log: Log = stderrLog): { prefix: string; identity: string } {
  const rec = recordOf(s, log);
  const machine = cleanPart(s.machine) || "unknown-machine";
  const project = projectWith(s, rec);
  const identity = identityLine(s, rec, machine);
  if (project) return { prefix: `${machine}${SEP}${project}`, identity };
  log(`bug: a Telegram message from machine ${machine} has no project and no cwd to name it; the sender's report lacks both`);
  return { prefix: `${machine}${SEP}${PROJECT_UNKNOWN}`, identity };
}

/** Line 1 of `senderHeader`: "<machine> · <project>". */
export const senderPrefix = (s: SenderInfo, log: Log = stderrLog): string => senderHeader(s, log).prefix;
