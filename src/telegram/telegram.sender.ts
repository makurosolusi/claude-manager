import { cleanPart } from "../control/peer.identity.ts";

// The one prefix of every Telegram message a manager triggers: "<machine> · <project>" ("office · panel-termux"), so the
// owner knows what it is about when one machine runs several projects.

/** Shown when a message carries neither a project nor a cwd. */
export const PROJECT_UNKNOWN = "(project unknown)";
const SEP = " · ";

/** Who a message is about: the machine, and the project (a folder name or a path) or, failing that, the manager's cwd. */
export interface SenderInfo { machine: string; project?: string | null; cwd?: string | null }

const folderOf = (path: string | null | undefined): string => cleanPart(typeof path === "string" ? path.split(/[\\/]/).filter(Boolean).at(-1) : "");

/** The project folder of `s`: its project, else the folder of its cwd; "" when both are missing. */
export const senderProject = (s: Pick<SenderInfo, "project" | "cwd">): string => folderOf(s.project) || folderOf(s.cwd);

/** "<machine> · <project>"; with no project and no cwd "<machine> · (project unknown)", and a bug line to `log` (default stderr). */
export function senderPrefix(s: SenderInfo, log: (line: string) => void = (l) => void process.stderr.write(`${l}\n`)): string {
  const machine = cleanPart(s.machine) || "unknown-machine";
  const project = senderProject(s);
  if (project) return `${machine}${SEP}${project}`;
  log(`bug: a Telegram message from machine ${machine} has no project and no cwd to name it; the sender's report lacks both`);
  return `${machine}${SEP}${PROJECT_UNKNOWN}`;
}
