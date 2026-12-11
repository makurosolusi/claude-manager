import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { X } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { ChangesTab } from "@/components/workspace.changes.tsx";
import { EditorPane, NoFileOpen } from "@/components/workspace.editor.tsx";
import { IconButton, PanelToast } from "@/components/workspace.panel.ui.tsx";
import { EditorTabs, fileTabId } from "@/components/workspace.tabs.tsx";
import { FileTree } from "@/components/workspace.tree.tsx";
import { ShellTab } from "@/components/workspace.shell.tsx";
import { useDirtyGuard } from "@/lib/use.dirty.guard.ts";
import type { ChangesState } from "@/lib/workspace.changes.ts";
import { baseName } from "@/lib/workspace.files.ts";
import { isUnder, renamedPath, withoutTabs, withTab, type PanelController, type PanelTab } from "@/lib/workspace.panel.ts";
import { pathProblem, type Mention } from "@/lib/workspace.mention.ts";
import { useWide } from "@/lib/workspace.use.ts";
import { useManagersSocket } from "@/lib/use.managers.ts";
import { useShells } from "@/lib/workspace.shells.ts";

/** DOM ids shared with the header toggle in the frame. */
export const PANEL_ID = "workspace-panel";
export const PANEL_TOGGLE_ID = "workspace-panel-toggle";
const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
const TABS: { id: PanelTab; label: string }[] = [{ id: "files", label: "Files" }, { id: "editor", label: "Editor" }, { id: "changes", label: "Changes" }, { id: "terminal", label: "Terminal" }];
// "preview" is a PanelTab but not listed here: it stays hidden until the preview pane exists (phase 2).
/** Above this the Changes badge reads "99+". */
const BADGE_MAX = 99;

interface Props { ctl: PanelController; rootId: string; changes: ChangesState; onMention: (path: string) => void; /** A selection's "Mention in chat": chips in the composer. */ onMentionItems: (items: Mention[]) => void }

/** Files / Editor / Changes beside the chat from 1024 px, a full-screen sheet below. It is built on first open and then only hidden,
 *  and every open file keeps its own editor, so unsaved edits survive closing the panel and switching files. */
export function WorkspacePanel({ ctl, rootId, changes, onMention, onMentionItems }: Props) {
  const wide = useWide();
  const [built, setBuilt] = useState(ctl.open);
  const [files, setFiles] = useState<string[]>([]);
  const [dirtyMap, setDirtyMap] = useState<Record<string, boolean>>({});
  const [closing, setClosing] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const dirty = Object.values(dirtyMap).some(Boolean);
  const guard = useDirtyGuard(dirty);
  const { open, setOpen, tab, setTab, file, setFile } = ctl;
  const socket = useManagersSocket();
  const shells = useShells(socket, rootId, built, open && tab === "terminal");
  const unseenShell = Object.keys(shells.state.activity).length > 0;
  const onToast = useCallback((t: string) => setToast(t), []);
  const hideToast = useCallback(() => setToast(null), []);
  const setDirtyFor = useCallback((p: string, d: boolean) => setDirtyMap((m) => (!!m[p] === d ? m : { ...m, [p]: d })), []);

  useEffect(() => { if (open) setBuilt(true); }, [open]);
  useEffect(() => { if (file) setFiles((f) => withTab(f, file)); }, [file]);
  // Saves, creates, deletes and uploads close their entry without a socket event, so opening the tab reads the list again.
  const reloadChanges = changes.reload;
  useEffect(() => { if (open && tab === "changes") reloadChanges(); }, [open, tab]);
  const close = () => { setOpen(false); document.getElementById(PANEL_TOGGLE_ID)?.focus(); };
  useEffect(() => {
    if (!open) return;
    if (!wide) tabs.current?.querySelector<HTMLElement>("[aria-selected=true]")?.focus();
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape" && !wide && !e.defaultPrevented && !(e.target as HTMLElement | null)?.closest?.("dialog,.monaco-editor,[popover]")) close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, wide]);

  /** Opens a file in its own Editor tab (or shows the tab it already has). */
  const openFile = (path: string) => { setFile(path); setTab("editor"); };
  const mention = (path: string) => {
    const why = pathProblem(path);
    if (why) { onToast(`This path can't be mentioned: ${why}.`); return; }
    onMention(path);
    if (!wide) setOpen(false);
  };
  const mentionItems = (items: Mention[]) => { onMentionItems(items); if (!wide) setOpen(false); };
  /** Drops the tabs at or under `path` without asking (closed with ×, or the file was deleted). */
  const dropTabs = (path: string) => {
    const next = withoutTabs(files, file, path);
    setFiles(next.files);
    setDirtyMap((m) => Object.fromEntries(Object.entries(m).filter(([p]) => !isUnder(p, path))));
    if (next.active !== file) setFile(next.active);
  };
  const askClose = (path: string) => (dirtyMap[path] ? setClosing(path) : dropTabs(path));
  const onRenamed = (from: string, to: string) => {
    setFiles((f) => f.map((p) => renamedPath(p, from, to)));
    setDirtyMap((m) => Object.fromEntries(Object.entries(m).map(([p, d]) => [renamedPath(p, from, to), d])));
    if (file && isUnder(file, from)) setFile(renamedPath(file, from, to));
  };

  const onTabKey = (e: KeyboardEvent) => {
    const i = TABS.findIndex((t) => t.id === tab);
    const next = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? TABS.length - 1 : null;
    if (next === null) return;
    e.preventDefault();
    const t = TABS[(next + TABS.length) % TABS.length]!;
    setTab(t.id);
    requestAnimationFrame(() => document.getElementById(`${PANEL_ID}-tab-${t.id}`)?.focus());
  };

  const count = changes.entries.length;
  // From 1024 px the panel fills the box PanelSplit sizes (width, border, drag handle); below, it is its own full-screen sheet.
  const shell = wide ? "relative min-w-0 flex-1" : "fixed inset-0 z-40 bg-background";
  return (
    <aside id={PANEL_ID} aria-label="Files and changes" hidden={!open} className={`flex min-h-0 flex-col bg-background pt-[env(safe-area-inset-top)] ${shell}`}>
      <div className="flex h-11 flex-none items-center gap-2 border-b px-2 max-sm:h-14">
        <div ref={tabs} role="tablist" aria-label="Panel" onKeyDown={onTabKey} className="flex min-w-0 flex-1 gap-0.5 rounded-lg bg-muted p-0.5">
          {TABS.map((t) => (
            <button key={t.id} id={`${PANEL_ID}-tab-${t.id}`} type="button" role="tab" aria-selected={tab === t.id} aria-controls={`${PANEL_ID}-pane-${t.id}`} tabIndex={tab === t.id ? 0 : -1} onClick={() => setTab(t.id)}
              className={`inline-flex h-7 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md px-2 text-[13px] transition-colors motion-reduce:transition-none max-sm:min-h-11 ${FOCUS} ${tab === t.id ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground"}`}>
              {t.label}
              {t.id === "editor" && files.length > 0 && <span className="text-xs text-muted-foreground tabular-nums">{files.length}</span>}
              {t.id === "editor" && dirty && <><span aria-hidden className="size-1.5 rounded-full bg-tone-warning-fg" /><span className="sr-only">(unsaved changes)</span></>}
              {t.id === "terminal" && unseenShell && <><span aria-hidden data-marker="activity" className="size-1.5 rounded-full bg-primary" /><span className="sr-only">(new output)</span></>}
              {t.id === "changes" && count > 0 && <span className="rounded-full bg-primary/15 px-1.5 text-[11px] leading-4 font-medium text-foreground tabular-nums">{count > BADGE_MAX ? `${BADGE_MAX}+` : count}<span className="sr-only"> entries</span></span>}
            </button>
          ))}
        </div>
        <IconButton label="Close panel" onClick={close}><X aria-hidden /></IconButton>
      </div>
      {built && TABS.map((t) => (
        <div key={t.id} id={`${PANEL_ID}-pane-${t.id}`} role="tabpanel" aria-labelledby={`${PANEL_ID}-tab-${t.id}`} hidden={tab !== t.id} className="flex min-h-0 flex-1 flex-col [&[hidden]]:hidden">
          {t.id === "files" && <FileTree root={rootId} current={file} onOpenFile={openFile} onMention={mention} onMentionItems={mentionItems} onRenamed={onRenamed} onDeleted={dropTabs} onToast={onToast} />}
          {t.id === "editor" && (
            <>
              <EditorTabs idBase={PANEL_ID} files={files} active={file} dirty={dirtyMap} onSelect={setFile} onClose={askClose} />
              {files.length === 0 && <NoFileOpen />}
              {files.map((p, i) => (
                <div key={p} id={`${fileTabId(PANEL_ID, i)}-pane`} role="tabpanel" aria-labelledby={fileTabId(PANEL_ID, i)} hidden={p !== file} className="flex min-h-0 flex-1 flex-col [&[hidden]]:hidden">
                  <EditorPane root={rootId} path={p} active={open && tab === "editor" && p === file} onDirty={(d) => setDirtyFor(p, d)} onMention={mention} onToast={onToast} />
                </div>
              ))}
            </>
          )}
          {t.id === "terminal" && <ShellTab socket={socket} shells={shells} />}
          {t.id === "changes" && <ChangesTab root={rootId} state={changes} focusEntry={ctl.entry} onToast={onToast} />}
        </div>
      ))}
      <PanelToast text={toast} onClose={hideToast} />
      <ConfirmDialog
        open={closing !== null}
        destructive
        title={`Close "${closing ? baseName(closing) : ""}" without saving?`}
        body="Your edits to this file will be lost."
        confirmLabel="Close without saving"
        cancelLabel="Keep editing"
        onConfirm={() => { const p = closing; setClosing(null); if (p) dropTabs(p); }}
        onCancel={() => setClosing(null)}
      />
      <ConfirmDialog open={guard.pending !== null} destructive title="Leave without saving?" body="You have unsaved edits in the Editor tab. They will be lost." confirmLabel="Discard edits" cancelLabel="Keep editing" onConfirm={guard.confirmDiscard} onCancel={guard.keepEditing} />
    </aside>
  );
}
