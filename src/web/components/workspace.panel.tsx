import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { X } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { ChangesTab } from "@/components/workspace.changes.tsx";
import { EditorPane } from "@/components/workspace.editor.tsx";
import { FileTree } from "@/components/workspace.tree.tsx";
import { useDirtyGuard } from "@/lib/use.dirty.guard.ts";
import type { ChangesState } from "@/lib/workspace.changes.ts";
import { baseName } from "@/lib/workspace.files.ts";
import type { PanelController, PanelTab } from "@/lib/workspace.panel.ts";
import { useWide } from "@/lib/workspace.use.ts";

/** DOM ids shared with the header toggle in the frame. */
export const PANEL_ID = "workspace-panel";
export const PANEL_TOGGLE_ID = "workspace-panel-toggle";
const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
const TABS: { id: PanelTab; label: string }[] = [{ id: "files", label: "Files" }, { id: "editor", label: "Editor" }, { id: "changes", label: "Changes" }];

interface Props { ctl: PanelController; rootId: string; changes: ChangesState; onMention: (path: string) => void }

/** Files / Editor / Changes beside the chat from 1024 px, a full-screen sheet below. It is built on first open and then only hidden, so unsaved edits survive closing it. */
export function WorkspacePanel({ ctl, rootId, changes, onMention }: Props) {
  const wide = useWide();
  const [built, setBuilt] = useState(ctl.open);
  const [dirty, setDirty] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  const tabs = useRef<HTMLDivElement>(null);
  const guard = useDirtyGuard(dirty);
  const onDirty = useCallback((d: boolean) => setDirty(d), []);
  const { open, setOpen, tab, setTab, file, setFile } = ctl;

  useEffect(() => { if (open) setBuilt(true); }, [open]);
  // Saves, creates, deletes and uploads close their entry without a socket event, so opening the tab reads the list again.
  const reloadChanges = changes.reload;
  useEffect(() => { if (open && tab === "changes") reloadChanges(); }, [open, tab]);
  const close = () => { setOpen(false); document.getElementById(PANEL_TOGGLE_ID)?.focus(); };
  useEffect(() => {
    if (!open) return;
    if (!wide) tabs.current?.querySelector<HTMLElement>("[aria-selected=true]")?.focus();
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape" && !wide && !e.defaultPrevented && !(e.target as HTMLElement | null)?.closest?.("dialog,.monaco-editor")) close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, wide]);

  /** Opens a file in the Editor tab; unsaved edits to another file are never dropped without asking. */
  const openFile = (path: string) => {
    if (dirtyRef.current && path !== file) { setAsking(path); return; }
    setFile(path);
    setTab("editor");
  };
  const mention = (path: string) => { onMention(path); if (!wide) setOpen(false); };

  const onTabKey = (e: KeyboardEvent) => {
    const i = TABS.findIndex((t) => t.id === tab);
    const next = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? TABS.length - 1 : null;
    if (next === null) return;
    e.preventDefault();
    const t = TABS[(next + TABS.length) % TABS.length]!;
    setTab(t.id);
    requestAnimationFrame(() => document.getElementById(`${PANEL_ID}-tab-${t.id}`)?.focus());
  };

  const shell = wide ? "w-[26rem] max-w-[45%] flex-none border-l" : "fixed inset-0 z-40 bg-background";
  return (
    <aside id={PANEL_ID} aria-label="Files and changes" hidden={!open} className={`flex min-h-0 flex-col bg-background pt-[env(safe-area-inset-top)] ${shell}`}>
      <div className="flex h-12 flex-none items-center gap-1 border-b px-2">
        <div ref={tabs} role="tablist" aria-label="Panel" onKeyDown={onTabKey} className="flex min-w-0 flex-1 gap-1">
          {TABS.map((t) => (
            <button key={t.id} id={`${PANEL_ID}-tab-${t.id}`} type="button" role="tab" aria-selected={tab === t.id} aria-controls={`${PANEL_ID}-pane-${t.id}`} tabIndex={tab === t.id ? 0 : -1} onClick={() => setTab(t.id)}
              className={`inline-flex h-9 min-w-0 items-center gap-1.5 rounded-lg px-3 text-sm max-sm:min-h-11 ${FOCUS} ${tab === t.id ? "bg-accent font-medium" : "text-muted-foreground hover:bg-accent/60"}`}>
              {t.label}
              {t.id === "editor" && dirty && <><span aria-hidden className="size-2 rounded-full bg-tone-warning-fg" /><span className="sr-only">(unsaved changes)</span></>}
            </button>
          ))}
        </div>
        <button type="button" aria-label="Close panel" onClick={close} className={`inline-flex size-9 flex-none items-center justify-center rounded-lg hover:bg-accent max-sm:size-11 ${FOCUS}`}><X aria-hidden className="size-4" /></button>
      </div>
      {built && TABS.map((t) => (
        <div key={t.id} id={`${PANEL_ID}-pane-${t.id}`} role="tabpanel" aria-labelledby={`${PANEL_ID}-tab-${t.id}`} hidden={tab !== t.id} className="flex min-h-0 flex-1 flex-col [&[hidden]]:hidden">
          {t.id === "files" && <FileTree root={rootId} current={file} onOpenFile={openFile} onMention={mention} onRenamed={(from, to) => file === from && setFile(to)} onDeleted={(p) => { if (file && (file === p || file.startsWith(`${p}/`))) { setFile(null); setDirty(false); } }} />}
          {t.id === "editor" && <EditorPane root={rootId} path={file} onDirty={onDirty} onMention={mention} />}
          {t.id === "changes" && <ChangesTab root={rootId} state={changes} focusEntry={ctl.entry} />}
        </div>
      ))}
      <ConfirmDialog
        open={asking !== null}
        destructive
        title={`Leave ${file ? `"${baseName(file)}"` : "this file"} without saving?`}
        body="Your edits to it will be lost."
        confirmLabel="Discard edits"
        cancelLabel="Keep editing"
        onConfirm={() => { const p = asking; setAsking(null); setDirty(false); dirtyRef.current = false; if (p) { setFile(p); setTab("editor"); } }}
        onCancel={() => { setAsking(null); setTab("editor"); }}
      />
      <ConfirmDialog open={guard.pending !== null} destructive title="Leave without saving?" body="You have unsaved edits in the Editor tab. They will be lost." confirmLabel="Discard edits" cancelLabel="Keep editing" onConfirm={guard.confirmDiscard} onCancel={guard.keepEditing} />
    </aside>
  );
}
