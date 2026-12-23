import { words } from "../../lang/lang.ts";
import { apiJson } from "./workspace.files.ts";
import type { ProjectNode } from "./workspace.sidebar.model.ts";

// Client of /api/workspace/worktree: whether a linked worktree can be removed, and removing it.

const SAY = words({ checking: "Checking whether it is safe to remove…" }, { checking: "Mengecek apakah aman dibuang…" });

const URL_PATH = "/api/workspace/worktree";

export type WorktreeCheck = { removable: true } | { removable: false; reason: string };
/** The check of the worktree whose menu is open: "checking" until the server answers. */
export interface WorktreeState { id: string; check: WorktreeCheck | "checking" }

export const checkWorktree = (root: string): Promise<WorktreeCheck> => apiJson<WorktreeCheck>("GET", `${URL_PATH}?${new URLSearchParams({ root })}`);
export const removeWorktree = (root: string): Promise<{ removed: true }> => apiJson("POST", URL_PATH, { json: { root } });

/** A project row that is a linked worktree (not the main checkout). */
export const isLinkedWorktree = (n: ProjectNode): boolean => !!n.git && !n.git.main;

/** The reason "Remove worktree…" is off for `id`, or undefined when it is on. */
export function removeBlock(state: WorktreeState | null, id: string): string | undefined {
  if (state?.id !== id || state.check === "checking") return SAY().checking;
  return state.check.removable ? undefined : state.check.reason;
}

/** What `POST /api/workspace/projects/clean` answers: the cleanup result and its one-line summary ("" when nothing happened). */
export interface CleanOutcome { removed: string[]; pruned: number; summary: string }
/** "Clean up now": prunes dead worktree records and removes clean, merged, idle worktrees of the listed projects. */
export const cleanProjects = (): Promise<CleanOutcome> => apiJson<CleanOutcome>("POST", "/api/workspace/projects/clean", { json: {} });
