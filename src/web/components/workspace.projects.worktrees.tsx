import { useState } from "react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { whyFailed } from "@/lib/workspace.files.ts";
import type { ProjectNode } from "@/lib/workspace.sidebar.model.ts";
import { checkWorktree, cleanProjects, isLinkedWorktree, removeWorktree, type WorktreeState } from "@/lib/workspace.worktree.ts";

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
    checkWorktree(id).then(done, (e: unknown) => done({ removable: false, reason: `Could not check: ${whyFailed(e)}` }));
  };
  const remove = (node: ProjectNode) => {
    const id = node.root.id;
    const name = node.git?.branch ?? node.root.name;
    removeWorktree(id).then(
      () => { onRemoved(id); say(`Removed the worktree “${name}”. Its branch is kept.`); },
      (e: unknown) => say(`Could not remove “${name}”: ${whyFailed(e)}`),
    );
  };
  const clean = () => {
    if (cleaning) return;
    setCleaning(true);
    cleanProjects().then((r) => say(r.summary ? `${r.summary}.` : "No finished worktrees to remove."), (e: unknown) => say(`Could not remove the finished worktrees: ${whyFailed(e)}`)).finally(() => setCleaning(false));
  };
  const dialogs = (
    <>
      <ConfirmDialog open={askClean} destructive title="Remove finished worktrees?" confirmLabel="Remove worktrees"
        body="This deletes the folders of worktrees whose work is merged and that nobody uses, in every project. Their branches stay."
        onCancel={() => setAskClean(false)} onConfirm={() => { setAskClean(false); clean(); }} />
      <ConfirmDialog open={removing !== null} destructive title={`Remove the worktree “${removing?.git?.branch ?? removing?.root.name ?? ""}”?`} confirmLabel="Remove worktree"
        body={`This deletes its folder (${removing?.root.path_display ?? ""}) with git worktree remove. It has no uncommitted files and its commits are merged. The branch stays.`}
        onCancel={() => setRemoving(null)} onConfirm={() => { const n = removing; setRemoving(null); if (n) remove(n); }} />
    </>
  );
  return { state, cleaning, check, askRemove: setRemoving, askClean: () => setAskClean(true), dialogs };
}
