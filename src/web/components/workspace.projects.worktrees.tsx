import { useState } from "react";
import { words } from "../../lang/lang.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { whyFailed } from "@/lib/workspace.files.ts";
import type { ProjectNode } from "@/lib/workspace.sidebar.model.ts";
import { checkWorktree, cleanProjects, isLinkedWorktree, removeWorktree, type WorktreeState } from "@/lib/workspace.worktree.ts";

const SAY = words(
  {
    checkFailed: (why: string) => `Could not check: ${why}`,
    removed: (name: string) => `Removed the worktree “${name}”. Its branch is kept.`,
    notRemoved: (name: string, why: string) => `Could not remove “${name}”: ${why}`,
    none: "No finished worktrees to remove.",
    cleanFailed: (why: string) => `Could not remove the finished worktrees: ${why}`,
    cleanTitle: "Remove finished worktrees?", cleanConfirm: "Remove worktrees",
    cleanBody: "This deletes the folders of worktrees whose work is merged and that nobody uses, in every project. Their branches stay.",
    oneTitle: (name: string) => `Remove the worktree “${name}”?`, oneConfirm: "Remove worktree",
    oneBody: (path: string) => `This deletes its folder (${path}) with git worktree remove. It has no uncommitted files and its commits are merged. The branch stays.`,
  },
  {
    checkFailed: (why) => `Tidak bisa diperiksa: ${why}`,
    removed: (name) => `Worktree “${name}” sudah dihapus. Branch-nya tetap ada.`,
    notRemoved: (name, why) => `“${name}” tidak bisa dihapus: ${why}`,
    none: "Tidak ada worktree yang sudah selesai untuk dihapus.",
    cleanFailed: (why) => `Worktree yang sudah selesai tidak bisa dihapus: ${why}`,
    cleanTitle: "Hapus worktree yang sudah selesai?", cleanConfirm: "Hapus worktree",
    cleanBody: "Folder worktree yang sudah di-merge dan tidak dipakai akan dihapus di semua proyek. Branch-nya tetap ada.",
    oneTitle: (name) => `Hapus worktree “${name}”?`, oneConfirm: "Hapus worktree",
    oneBody: (path) => `Folder ${path} akan dihapus dengan git worktree remove. Tidak ada file yang belum di-commit dan commit-nya sudah di-merge. Branch-nya tetap ada.`,
  },
);

/**
 * Removing worktrees from the projects pane: one, from its menu, or all finished ones. Both ask first. `say`: the outcome, as one line in the
 * status area below the tree, no popup. `onRemoved`: the worktree is gone from disk.
 */
export function useWorktrees({ say, onRemoved }: { say: (text: string) => void; onRemoved: (id: string) => void }) {
  const [state, setState] = useState<WorktreeState | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const [removing, setRemoving] = useState<ProjectNode | null>(null);
  const [askClean, setAskClean] = useState(false);
  /** Opening a worktree's menu asks the server once whether it can be removed; the item says why not until it answers. */
  const check = (node: ProjectNode) => {
    if (!isLinkedWorktree(node)) return;
    const id = node.root.id;
    setState({ id, check: "checking" });
    const done = (check: WorktreeState["check"]) => setState((w) => (w?.id === id ? { id, check } : w));
    checkWorktree(id).then(done, (e: unknown) => done({ removable: false, reason: SAY().checkFailed(whyFailed(e)) }));
  };
  const remove = (node: ProjectNode) => {
    const id = node.root.id;
    const name = node.git?.branch ?? node.root.name;
    removeWorktree(id).then(
      () => { onRemoved(id); say(SAY().removed(name)); },
      (e: unknown) => say(SAY().notRemoved(name, whyFailed(e))),
    );
  };
  const clean = () => {
    if (cleaning) return;
    setCleaning(true);
    cleanProjects().then((r) => say(r.summary ? `${r.summary}.` : SAY().none), (e: unknown) => say(SAY().cleanFailed(whyFailed(e)))).finally(() => setCleaning(false));
  };
  const t = SAY();
  const dialogs = (
    <>
      <ConfirmDialog open={askClean} destructive title={t.cleanTitle} confirmLabel={t.cleanConfirm} body={t.cleanBody}
        onCancel={() => setAskClean(false)} onConfirm={() => { setAskClean(false); clean(); }} />
      <ConfirmDialog open={removing !== null} destructive title={t.oneTitle(removing?.git?.branch ?? removing?.root.name ?? "")} confirmLabel={t.oneConfirm}
        body={t.oneBody(removing?.root.path_display ?? "")}
        onCancel={() => setRemoving(null)} onConfirm={() => { const n = removing; setRemoving(null); if (n) remove(n); }} />
    </>
  );
  return { state, cleaning, check, askRemove: setRemoving, askClean: () => setAskClean(true), dialogs };
}
