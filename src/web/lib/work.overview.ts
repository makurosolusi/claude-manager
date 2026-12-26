// The all-managers overview: this machine's managers and every remote's, merged into one table (pure).
import type { BoardSummary } from "../../board/board.types.ts";
import { nameUrl } from "../../nodes/remotes.label.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { callNameOf } from "./manager.callname.ts";
import { unnamedManager } from "./plain.names.ts";
import { hashHref } from "./hash.route.ts";
import { ownerOf } from "./workspace.sidebar.model.ts";
import type { WorkspaceRoot } from "./workspace.client.ts";

/** A value that is not there (an old node, an unreachable one, a host too old to send a board); the page words it. */
export const NO_BOARD = "";

/** A remote machine and the managers its status reported; `managers` undefined = an older node or no answer. */
export interface RemoteBoards {
  name: string; alias: string; label: string | null; port: number | null; tunnelOn: boolean;
  managers: { id: string; name: string | null; board?: BoardSummary }[] | undefined;
}

/** One overview row; `project` is the folder's name, empty for a remote (its status does not say). */
export interface OverviewRow {
  key: string; machine: string; remote: boolean; managerId: string | null; name: string; project: string;
  board: BoardSummary | null;
  /** Where the row opens its chat with the board panel; null for a remote without a live named tunnel. */
  href: string | null;
}

export const LOCAL_MACHINE = "This machine";

/** The owner's name for the manager, else its call name, never a bare id. */
const nameOf = (m: Pick<ManagerRow, "name" | "agent" | "callName">) => m.name?.trim() || callNameOf(m);
const projectOf = (cwd: string) => cwd.split(/[\\/]/).filter(Boolean).pop() ?? "";
/** The chat with its board open; `root` is the project folder the workspace opens it in (omitted: the last-used one). */
const chatHash = (id: string, root?: string) => hashHref("/workspace", { root, chat: id, board: "1" });

/** "3/8", or `NO_BOARD` when the manager has no steps. */
export const progressOf = (b: BoardSummary | null): string => (b && b.total > 0 ? `${b.done}/${b.total}` : NO_BOARD);

/** Stalled rows first, then the rest in the order given; local rows before remote ones. */
export function mergeOverview(local: readonly ManagerRow[], remotes: readonly RemoteBoards[], roots: readonly WorkspaceRoot[] = []): OverviewRow[] {
  const rows: OverviewRow[] = local.map((m) => ({
    key: `local:${m.id}`, machine: LOCAL_MACHINE, remote: false, managerId: m.id, name: nameOf(m), project: projectOf(m.cwd), board: m.board ?? null, href: chatHash(m.id, ownerOf(m.cwd, roots)?.id),
  }));
  for (const r of remotes) {
    const machine = r.alias || r.name;
    const base = r.label && r.port && r.tunnelOn ? nameUrl(r.label, r.port) : null;
    if (!r.managers) { rows.push({ key: `remote:${r.name}`, machine, remote: true, managerId: null, name: NO_BOARD, project: "", board: null, href: null }); continue; }
    for (const m of r.managers) rows.push({ key: `remote:${r.name}:${m.id}`, machine, remote: true, managerId: m.id, name: m.name || unnamedManager(), project: "", board: m.board ?? null, href: base && `${base}${chatHash(m.id)}` });
  }
  return stalledFirst(rows);
}

export const stalledFirst = (rows: readonly OverviewRow[]): OverviewRow[] => [...rows.filter((r) => r.board?.stalled), ...rows.filter((r) => !r.board?.stalled)];
