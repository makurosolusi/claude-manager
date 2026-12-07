import { useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import { focusInitial } from "@/lib/dialog.focus.ts";
import { LIMITS } from "@/lib/workspace.sidebar.ops.ts";
import type { ProjectNode } from "@/lib/workspace.sidebar.model.ts";

// The two dialogs of a project row's menu: Rename… (a display name; the folder keeps its name) and the confirm of Remove from Workspace….

/** Remove from Workspace… confirm: says plainly that nothing on disk is touched. */
export function RemoveProjectDialog({ node, onCancel, onConfirm }: { node: ProjectNode | null; onCancel: () => void; onConfirm: (n: ProjectNode) => void }) {
  return (
    <ConfirmDialog open={node !== null} destructive title={`Remove “${node?.root.name ?? ""}” from the Workspace?`} confirmLabel="Remove from Workspace"
      body={`This only hides the project from the Workspace. Its folder (${node?.root.path_display ?? ""}) and every file in it stay on your disk, and nothing is deleted. Open the folder again, or use Removed projects in the filter menu, to bring it back.`}
      onCancel={onCancel} onConfirm={() => node && onConfirm(node)} />
  );
}

/** Rename… dialog; an empty name resets to the folder name. */
export function RenameProjectDialog({ node, current, onCancel, onSave }: { node: ProjectNode | null; current: string; onCancel: () => void; onSave: (id: string, name: string) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (node && !d.open) { setText(current); d.showModal(); focusInitial(d, input.current); input.current?.select(); } else if (!node && d.open) d.close();
  }, [node]); // `current` is read once, when the dialog opens
  return (
    <dialog ref={ref} aria-label="Rename project" onCancel={(e) => { e.preventDefault(); onCancel(); }}
      className="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-lg border border-border bg-card p-5 text-card-foreground shadow-lg backdrop:bg-black/50">
      <form onSubmit={(e) => { e.preventDefault(); if (node) onSave(node.root.id, text); }}>
        <h2 className="text-base font-semibold">Rename project</h2>
        <p className="mt-1 text-sm text-muted-foreground">Sets the name shown here. The folder on disk keeps its name; leave it empty to go back to that name.</p>
        <input ref={input} aria-label="Project name" value={text} maxLength={LIMITS.name} onChange={(e) => setText(e.target.value)}
          className="mt-3 h-9 w-full rounded-md border bg-background px-2 text-sm outline-hidden focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50" />
        <div className="mt-4 flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
          <Button type="submit">Save</Button>
        </div>
      </form>
    </dialog>
  );
}
