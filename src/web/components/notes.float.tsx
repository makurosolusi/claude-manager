import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ExternalLink, NotebookPen, PanelRight, PictureInPicture2, Plus, X } from "lucide-react";
import { GLOBAL_PROJECT } from "../../notes/notes.types.ts";
import { FloatNote } from "@/components/notes.float.note.tsx";
import { NotesList } from "@/components/notes.list.tsx";
import { Button } from "@/components/ui/button.tsx";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { cn } from "@/lib/cn.ts";
import { hashHref, parseHash } from "@/lib/hash.route.ts";
import { Z } from "@/lib/layers.ts";
import { inOwnKeys, isNotesShortcut, noteHeading, NOTES_PANEL_EVENT, notesShortcutLabel, type PanelRequest } from "@/lib/notes.float.ts";
import { escClosesTasks, OVERLAY_OPEN } from "@/lib/tasks.route.ts";
import { usePanelPlacement } from "@/lib/notes.float.use.ts";
import { createNote } from "@/lib/notes.client.ts";
import { useNotesList } from "@/lib/notes.list.use.ts";
import type { Scope } from "@/lib/notes.view.ts";
import { useNow } from "@/lib/now.ts";
import { whyFailed } from "@/lib/workspace.files.ts";
import { useFloatPeers } from "@/lib/workspace.floats.use.ts";
import { TriggerBadge } from "@/components/workspace.float.shell.tsx";

export const NOTES_SHORTCUT = notesShortcutLabel(typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform));
const ALL: Scope = { kind: "all" };
/** Fields whose Esc is theirs when typed outside the panel. */
const TYPING = "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox']";
const overlayOpen = (): boolean => !!document.querySelector("dialog[open]") || (CSS.supports?.("selector(:popover-open)") === true && !!document.querySelector(OVERLAY_OPEN));
const GRIP = "cursor-grab touch-none select-none data-[active]:cursor-grabbing";
/** The trigger's name: the badge in words. */
export const notesLabel = (changed: number): string => (changed ? `Notes, ${changed} changed` : "Notes");

/** Header button plus the floating Notes panel: ⌘⇧N or the button toggles it, a saved clipping can open it on a note. `badge`: notes changed since Notes was last opened. */
export function NotesFloat({ badge = 0 }: { badge?: number }) {
  const [open, setOpen] = useState(false);
  useFloatPeers("notes", open, setOpen);
  const [noteId, setNoteId] = useState<string | null>(null);
  const toggle = useCallback(() => setOpen((o) => !o), []);
  const close = useCallback(() => { setOpen(false); document.getElementById("notes-float-toggle")?.focus(); }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (isNotesShortcut(e) && !inOwnKeys(e.target)) { e.preventDefault(); toggle(); } };
    const ask = (e: Event) => {
      const req = (e as CustomEvent<PanelRequest>).detail;
      req.handled = true;
      if (req.id) { setNoteId(req.id); setOpen(true); } else toggle();
    };
    document.addEventListener("keydown", key);
    window.addEventListener(NOTES_PANEL_EVENT, ask);
    return () => { document.removeEventListener("keydown", key); window.removeEventListener(NOTES_PANEL_EVENT, ask); };
  }, [toggle]);
  return (
    <>
      <IconButton id="notes-float-toggle" label={notesLabel(badge)} kbd={NOTES_SHORTCUT} pressed={open} aria-expanded={open} aria-controls="notes-float" onClick={toggle} className="relative max-sm:hidden">
        <NotebookPen aria-hidden className="size-4" /><TriggerBadge count={badge} />
      </IconButton>
      {open && createPortal(<Panel noteId={noteId} setNoteId={setNoteId} close={close} />, document.body)}
    </>
  );
}

function Panel({ noteId, setNoteId, close }: { noteId: string | null; setNoteId: (id: string | null) => void; close: () => void }) {
  const { pref, sheet, active, begin, toggleDock, dockW } = usePanelPlacement();
  const now = useNow();
  const [query, setQuery] = useState("");
  const [version, setVersion] = useState(0);
  const [tag, setTag] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const list = useNotesList(ALL, query, tag, false, version);
  const box = useRef<HTMLElement>(null);
  const [title, setTitle] = useState<string | null>(null);
  useEffect(() => { box.current?.focus(); }, []);
  // Esc closes the panel wherever focus is (it falls to <body> when the list or note view swaps out the focused button): on the
  // document, not the panel. Not when a dialog or menu is above it, nor for a field outside the panel (the composer keeps its Esc).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const t = e.target instanceof Element ? e.target : null;
      const typingOutside = !!t && !box.current?.contains(t) && !!t.closest(TYPING);
      if (escClosesTasks(e, overlayOpen(), typingOutside)) close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [close]);
  const back = () => { setNoteId(null); setTitle(null); setVersion((v) => v + 1); };
  const create = async () => {
    setCreating(true); setProblem(null);
    try {
      const root = parseHash(location.hash).params.get("root") ?? GLOBAL_PROJECT;
      setNoteId((await createNote({ project: root })).note.id);
    } catch (e) { setProblem(whyFailed(e)); } finally { setCreating(false); }
  };
  const { rect, docked } = pref;
  const style = sheet ? undefined : docked ? { width: dockW } : { left: rect.x, top: rect.y, width: rect.w, height: rect.h };
  const place = sheet ? "inset-x-0 bottom-0 top-12 rounded-t-xl" : docked ? "top-12 right-0 bottom-0 border-l" : "rounded-xl";
  return (
    <section ref={box} id="notes-float" role="dialog" aria-label="Notes" tabIndex={-1} style={style} data-night-surface=""
      className={cn(`fixed ${Z.overlay} flex flex-col overflow-hidden border bg-popover text-popover-foreground shadow-2xl outline-hidden`, place, active && "select-none")}>
      <header onPointerDown={(e) => !sheet && !docked && begin(e, "move")} data-active={active === "move" ? "" : undefined}
        className={cn("flex h-11 flex-none items-center gap-1 border-b bg-muted/40 px-2", !sheet && !docked && GRIP)}>
        {noteId && <IconButton label="All notes" onClick={back}><ArrowLeft aria-hidden className="size-4" /></IconButton>}
        <h2 className="min-w-0 flex-1 truncate px-1 text-sm font-medium">{noteId ? noteHeading(title) : "Notes"}</h2>
        <a href={hashHref("/notes", noteId ? { id: noteId } : {})} className="focus-ring inline-flex h-8 items-center gap-1 rounded-md px-2 text-meta text-muted-foreground hover:bg-accent hover:text-foreground max-sm:min-h-touch"><ExternalLink aria-hidden className="size-3.5" />Open full page</a>
        {!sheet && <IconButton label={docked ? "Float" : "Dock right"} pressed={docked} onClick={toggleDock}>{docked ? <PictureInPicture2 aria-hidden className="size-4" /> : <PanelRight aria-hidden className="size-4" />}</IconButton>}
        <IconButton label="Close" kbd="Esc" onClick={close}><X aria-hidden className="size-4" /></IconButton>
      </header>
      {noteId
        ? <FloatNote key={noteId} id={noteId} onTitle={setTitle} />
        : (
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
            <Button size="sm" onClick={() => void create()} disabled={creating} className="w-full"><Plus aria-hidden />{creating ? "Creating…" : "New note"}</Button>
            {problem && <p role="alert" className="text-sm text-tone-danger-fg">{problem}</p>}
            <NotesList items={list.items} total={list.total} loading={list.loading} error={list.error} selectedId={null} query={query} tag={tag} now={now} onQuery={setQuery} onTag={setTag}
              onOpen={setNoteId} empty={query || tag ? "No notes match." : "No notes yet. Start one with New note."} />
          </div>
        )}
      {!sheet && !docked && <div role="separator" aria-label="Resize Notes" onPointerDown={(e) => begin(e, "resize")} className="absolute right-0 bottom-0 size-5 cursor-nwse-resize touch-none after:absolute after:right-1 after:bottom-1 after:size-2.5 after:rounded-br-sm after:border-r-2 after:border-b-2 after:border-muted-foreground/60" />}
      {!sheet && docked && <div role="separator" aria-orientation="vertical" aria-label="Resize Notes" onPointerDown={(e) => begin(e, "resize")} className="absolute inset-y-0 left-0 w-1.5 cursor-ew-resize touch-none hover:bg-primary/30" />}
    </section>
  );
}
