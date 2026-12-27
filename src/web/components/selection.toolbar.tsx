import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { FilePlus2, ListPlus, MessageCircleQuestion, Quote } from "lucide-react";
import { onScreen } from "@/components/keep.tsx";
import { Toast, type ToastAction } from "@/components/toaster.tsx";
import { openNotesPanel } from "@/lib/notes.float.ts";
import { Button } from "@/components/ui/button.tsx";
import { focusComposer } from "@/components/workspace.composer.tsx";
import { setReply } from "@/lib/chat.reply.ts";
import { setFocusPick } from "@/lib/companion.focus.ts";
import { whyOf } from "@/lib/managers.client.ts";
import { createNote, getNote, listNotes, saveNote } from "@/lib/notes.client.ts";
import { askMessage, CHAT_QUOTE_INTRO, clipSourceLine, clippingBody, CLIPPINGS_TITLE, copySelection, quoteInsert, QUOTE_EVENT, readCopyOnSelect, taskDraft } from "@/lib/selection.actions.ts";
import { SELECT_TOOLBAR_ATTR, useSelection, type PageSelection } from "@/lib/selection.use.ts";
import { createTask, whyFailed } from "@/lib/tasks.client.ts";
import { sendWorkspaceMessage } from "@/lib/workspace.client.ts";
import { Z } from "@/lib/layers.ts";
import { DEFAULT_PRIORITY, TASK_TITLE_MAX } from "../../tasks/tasks.types.ts";

const GLOBAL_PROJECT = "_global";
const TOAST_MS = 1800;
const GAP_PX = 8;
const BAR_MIN_TOP_PX = 56;
const BTN = "h-8 gap-1 px-2 text-xs max-sm:min-h-11";
const FIELD = "h-8 w-full rounded-md border bg-background px-2 text-sm outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/40 max-sm:min-h-11";
type Mode = "ask" | "task" | null;
type Say = { tone: "success" | "danger" | "info"; text: string; action?: ToastAction };

interface Props {
  /** The open chat (a manager id) and project folder, from the page's route; Ask needs a chat, Make task a project. */
  chat?: string;
  root?: string;
}

/** Asks the open chat's composer to take the quote (Workspace page), after `intro` when given; true when a composer is there to take it. */
export const toComposer = (text: string, intro?: string): boolean => {
  const has = onScreen(document.getElementById("workspace-composer"));
  if (has) window.dispatchEvent(new CustomEvent<string>(QUOTE_EVENT, { detail: quoteInsert(text, intro) }));
  return has;
};

/** A selection inside one message becomes a reply to that part of it; false, with nothing set, for any other. */
export function replyToPart(chat: string, text: string, ends: readonly (Node | null)[]): boolean {
  const [row, other] = ends.map((n) => (n && ("closest" in n ? (n as Element) : n.parentElement))?.closest("li[data-reply]"));
  if (!row || row !== other) return false;
  setReply(chat, { id: row.getAttribute("data-reply")!, mine: row.hasAttribute("data-mine"), at: row.getAttribute("data-at"), text, part: text });
  setFocusPick(null); // or what he points at would say it a second time
  return true;
}

/** Appends the quote to the project's Clippings note, creating it first; resolves with that note's id. */
async function saveClipping(text: string, project: string, source: string): Promise<string> {
  const line = clipSourceLine(source, project, new Date(), GLOBAL_PROJECT);
  const page = await listNotes({ project, q: CLIPPINGS_TITLE, limit: 20 });
  const found = page.items.find((n) => n.title === CLIPPINGS_TITLE);
  if (!found) return (await createNote({ project, title: CLIPPINGS_TITLE, body: clippingBody(text, undefined, line) })).note.id;
  const cur = await getNote(found.id);
  await saveNote(found.id, { body: clippingBody(text, cur.note.body, line) }, cur.etag);
  return found.id;
}

/** Floating actions over a text selection in a chat or a document (copied at once when that setting is on): Quote, Ask about this, Make task, Save to Notes. */
export function SelectionToolbar({ chat, root }: Props) {
  const [mode, setMode] = useState<Mode>(null);
  const { selection, hide } = useSelection(mode !== null);
  const [say, setSay] = useState<Say | null>(null);
  const closeSay = useCallback(() => setSay(null), []);
  const last = useRef("");
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const text = selection?.text ?? "";
  useEffect(() => { if (!selection) setMode(null); }, [selection]);
  useEffect(() => {
    if (!text || text === last.current || !readCopyOnSelect()) return;
    last.current = text;
    void copySelection(text, navigator.clipboard).then((r) => setSay(r.ok ? { tone: "success", text: "Copied" } : { tone: "info", text: r.note }));
  }, [text]);
  const done = (s: Say) => { setSay(s); hide(); getSelection()?.removeAllRanges(); };
  const fail = (what: string) => (e: unknown) => setSay({ tone: "danger", text: `${what}: ${whyOf(e)}` });
  const intro = selection?.source === "chat" ? CHAT_QUOTE_INTRO : undefined;
  const quote = () => {
    const s = getSelection();
    if (chat && selection?.source === "chat" && s && replyToPart(chat, text, [s.anchorNode, s.focusNode])) {
      focusComposer();
      hide();
      s.removeAllRanges();
    } else if (toComposer(text, intro)) hide();
    else setSay({ tone: "info", text: "Open a chat to quote into it." });
  };
  const project = root ?? GLOBAL_PROJECT;
  const note = () => {
    if (saving.current) return; // its reads may wait for a lost line: every further press would write the quote again
    saving.current = true;
    setBusy(true);
    void saveClipping(text, project, selection?.source ?? "")
      .then((id) => done({ tone: "success", text: `Saved to ${CLIPPINGS_TITLE}`, action: { label: "Open", onClick: () => openNotesPanel(id) } }), fail("Could not save to Notes"))
      .finally(() => { saving.current = false; setBusy(false); });
  };
  return (
    <>
      {selection && <Bar selection={selection}>
        {mode === null && <>
          {onScreen(document.getElementById("workspace-composer")) && <Button type="button" size="sm" variant="ghost" className={BTN} onClick={quote}><Quote aria-hidden className="size-3.5" />Quote</Button>}
          {chat && <Button type="button" size="sm" variant="ghost" className={BTN} onClick={() => setMode("ask")}><MessageCircleQuestion aria-hidden className="size-3.5" />Ask about this</Button>}
          {root && <Button type="button" size="sm" variant="ghost" className={BTN} onClick={() => setMode("task")}><ListPlus aria-hidden className="size-3.5" />Make task</Button>}
          <Button type="button" size="sm" variant="ghost" className={BTN} busy={busy && "write"} onClick={note}><FilePlus2 aria-hidden className="size-3.5" />{busy ? "Saving…" : "Save to Notes"}</Button>
        </>}
        {mode === "ask" && chat && <AskForm text={text} onSend={(p) => sendWorkspaceMessage(chat, askMessage(text, p, intro)).then(() => done({ tone: "success", text: "Sent to the manager" }), fail("Could not send"))} />}
        {mode === "task" && root && <TaskForm text={text} onCreate={(title, body) => createTask({ title, body, priority: DEFAULT_PRIORITY, cwd: root }).then((r) => done({ tone: "success", text: `Task #${r.task.id} created` }), (e: unknown) => { setSay({ tone: "danger", text: whyFailed(e) }); })} />}
      </Bar>}
      {say && <Toast tone={say.tone} autoDismissMs={say.action ? undefined : TOAST_MS} action={say.action} onClose={closeSay}>{say.text}</Toast>}
    </>
  );
}

/** The bar itself: fixed just above the selection (below it when there is no room), centred and kept on screen. */
function Bar({ selection, children }: { selection: PageSelection; children: ReactNode }) {
  const above = selection.rect.top > BAR_MIN_TOP_PX;
  const left = Math.min(Math.max(selection.rect.left + selection.rect.width / 2, 160), Math.max(160, innerWidth - 160));
  return (
    <div {...{ [SELECT_TOOLBAR_ATTR]: "" }} role="toolbar" aria-label="Selection actions" style={{ top: above ? selection.rect.top - GAP_PX : selection.rect.bottom + GAP_PX, left }}
      className={`fixed ${Z.overlay} flex max-w-[calc(100vw-1rem)] -translate-x-1/2 flex-wrap items-center gap-0.5 rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg ${above ? "-translate-y-full" : ""}`}>
      {children}
    </div>
  );
}

/** Short prompt under the quote; Enter sends. */
function AskForm({ text, onSend }: { text: string; onSend: (prompt: string) => void }) {
  const [prompt, setPrompt] = useState("");
  const submit = (e: FormEvent) => { e.preventDefault(); onSend(prompt); };
  return (
    <form onSubmit={submit} className="flex w-72 max-w-full items-center gap-1" aria-label={`Ask about ${text.length} selected characters`}>
      <input autoFocus value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Ask about this (optional)" aria-label="Question" className={FIELD} />
      <Button type="submit" size="sm" className={BTN}>Send</Button>
    </form>
  );
}

/** The task the selection would become, prefilled; nothing is created until Create. */
function TaskForm({ text, onCreate }: { text: string; onCreate: (title: string, body: string) => void }) {
  const draft = taskDraft(text);
  const [title, setTitle] = useState(draft.title);
  const submit = (e: FormEvent) => { e.preventDefault(); if (title.trim()) onCreate(title.trim(), draft.body); };
  return (
    <form onSubmit={submit} className="flex w-80 max-w-full items-center gap-1" aria-label="New task from the selection">
      <input autoFocus value={title} maxLength={TASK_TITLE_MAX} onChange={(e) => setTitle(e.target.value)} aria-label="Task title" className={FIELD} />
      <Button type="submit" size="sm" className={BTN} disabled={!title.trim()}>Create</Button>
    </form>
  );
}
