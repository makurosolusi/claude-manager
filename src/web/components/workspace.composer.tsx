import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowUp, AtSign, Paperclip, Plus, Square } from "lucide-react";
import { closeMenu, MENU_ITEM } from "@/components/workspace.header.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { ScreenshotButton } from "@/components/screenshot.button.tsx";
import { MicButton } from "@/components/mic.button.tsx";
import { ConversationButton } from "@/components/conversation.button.tsx";
import { appendTranscript, typedOf } from "@/lib/mic.record.ts";
import { AttachmentChips } from "@/components/workspace.attach.chips.tsx";
import { PointingChip } from "@/components/pointing.chip.tsx";
import { MentionChips, MentionDropZone, useMentionDrop, useMentions } from "@/components/workspace.mention.chips.tsx";
import { SlashMenu, slashOptionId } from "@/components/workspace.slash.tsx";
import { FeedbackMenu, fbOptionId } from "@/components/workspace.feedback.menu.tsx";
import { getInbox, type InboxRow } from "@/lib/feedback.client.ts";
import { fbQuery, filterFb, withFb } from "@/lib/workspace.feedback.pick.ts";
import { ManagerMenu } from "@/components/workspace.mention.menu.tsx";
import { atMenu, atQuery, useMentionPeers, useOwnLabel, withChoice, type ManagerChoice } from "@/lib/workspace.mention.manager.ts";
import { useNavPresenceValue } from "@/lib/use.nav.presence.ts";
import { MESSAGE_MAX } from "@/components/manager.chat.composer.tsx";
import { stagedImage, textWithFiles, type useAttachments } from "@/lib/workspace.attach.ts";
import type { DraftImage } from "@/lib/chat.draft.ts";
import { usePictureMarks } from "@/lib/picture.marks.use.ts";
import { filterSlash, slashItems, slashQuery, slashStep, type SlashItem } from "@/lib/workspace.slash.ts";
import type { ChatMeta } from "@/lib/workspace.meta.ts";
import { withMentions, type Mention } from "@/lib/workspace.mention.ts";
import { Z } from "@/lib/layers.ts";
import { initialDraftText, useChatDraft } from "@/lib/chat.draft.use.ts";
import { onFreeEscape } from "@/lib/escape.ts";

/** From the Files panel: `text` goes in at the cursor (one `@path` mention), `items` become chips (a selection); `n` changes on every one. */
export type ComposerInsert = { n: number } & ({ text: string } | { items: Mention[] });

/** DOM id of the message box: focus returns here after an answer, a pick or a Stop. */
export const COMPOSER_ID = "workspace-composer";
export const focusComposer = (): void => document.getElementById(COMPOSER_ID)?.focus();

/** Why Send is off while an attachment failed: sending without it would silently drop the file. */
const FAILED_UPLOAD_NOTICE = "A file did not upload. Remove it to send your message without it.";
const ICON = "inline-flex size-8 items-center justify-center text-muted-foreground outline-hidden hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11";
const SEND = "inline-flex size-8 items-center justify-center rounded-lg outline-hidden transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 motion-reduce:transition-none max-sm:size-11";
/** Tallest the box grows before it scrolls, in px. */
const MAX_HEIGHT_PX = 200;
const isTouch = () => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes("Files");

/** Page-wide drag and drop of files: `over` is true while files are dragged anywhere over the window. */
function useDropFiles(onFiles: (files: File[]) => void): boolean {
  const [over, setOver] = useState(false);
  const cb = useRef(onFiles);
  cb.current = onFiles;
  useEffect(() => {
    let depth = 0;
    const enter = (e: DragEvent) => { if (hasFiles(e)) { depth++; setOver(true); } };
    const leave = (e: DragEvent) => { if (hasFiles(e) && --depth <= 0) { depth = 0; setOver(false); } };
    const dragover = (e: DragEvent) => { if (hasFiles(e)) e.preventDefault(); };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      cb.current([...(e.dataTransfer?.files ?? [])]);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", dragover);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", dragover);
      window.removeEventListener("drop", drop);
    };
  }, []);
  return over;
}

/** How long the report list of the `#fb` menu is kept before it is read again. */
const FB_CACHE_MS = 60_000;
let fbCache: { at: number; rows: InboxRow[] } | null = null;

/** The reports the `#fb` menu offers: read once when it opens (kept for a minute); a failed read leaves the list empty. */
function useFeedbackRows(open: boolean): { rows: InboxRow[]; loading: boolean } {
  const [state, setState] = useState<{ rows: InboxRow[]; loading: boolean }>({ rows: fbCache?.rows ?? [], loading: false });
  useEffect(() => {
    if (!open || (fbCache && Date.now() - fbCache.at < FB_CACHE_MS)) { if (open && fbCache) setState({ rows: fbCache.rows, loading: false }); return; }
    const ctrl = new AbortController();
    setState((s) => ({ ...s, loading: true }));
    getInbox("", ctrl.signal).then(
      (rows) => { fbCache = { at: Date.now(), rows }; setState({ rows, loading: false }); },
      () => { if (!ctrl.signal.aborted) setState({ rows: [], loading: false }); },
    );
    return () => ctrl.abort();
  }, [open]);
  return state;
}

interface Props {
  /** The manager of this chat: its feedback reports come first in the `#fb` menu. */
  managerId?: string;
  /** Sends the text (files already named in it) with the staged image ids. */
  /** `dictated`: the mic wrote into this message (it does not change spoken replies). */
  /** `landed`: call it if a send that resolved false gets through later, so the saved draft goes. */
  onSend: (text: string, images: DraftImage[], question?: boolean, dictated?: boolean, landed?: () => void) => void | Promise<boolean>;
  /** Where this box keeps its unsent text (`chatDraftKey`, `newChatDraftKey`): it survives leaving the page and reloads; cleared when `onSend` resolves true (or returns nothing). */
  draftKey?: string;
  /** A turn is running: Send goes to the manager at once, Stop and "Send now" appear, and Esc stops. */
  working: boolean;
  /** An approval or a question of this chat waits for the owner: Esc leaves it alone (only the Stop button ends the turn). */
  waiting?: boolean;
  onStop: () => void;
  /** Stops the running turn, then sends (Ctrl/Cmd+Enter or the "Send now" button, while `working`). */
  onSendNow?: (text: string, images: DraftImage[], question?: boolean, dictated?: boolean, landed?: () => void) => void | Promise<boolean>;
  /** Offers the "Question only" toggle: the message is a question, so the host does not file it as a task request. Off by default. */
  allowQuestion?: boolean;
  /** `/clear`. */
  onNewChat: () => void;
  meta: ChatMeta;
  attach: ReturnType<typeof useAttachments>;
  /** A starter picked elsewhere: replaces the text (`prefix`: goes in front of a draft instead); `n` changes on every pick. */
  fill?: ComposerFill;
  insert?: ComposerInsert;
  /** Chips row (agent, model, mode). */
  chips?: ReactNode;
  placeholder: string;
  /** Why sending is off (host down, read-only…); the box stays editable. */
  blockedReason?: string;
  /** A first message is on its way (the chat is starting): Send waits, without an alert. */
  starting?: boolean;
  /** Opens the project's files to mention one (the + menu offers it when set). */
  onBrowse?: () => void;
  /** Words on Send ("Send to team"); shown next to the arrow from 640 px. Default: an arrow labelled "Send message". */
  sendLabel?: string;
  /** Told the box's text on every change (the new-chat page carries it into the folder Open folder lands on). */
  onDraft?: (text: string) => void;
}

/** Text a fill takes over or goes in front of. */
export interface ComposerFill { text: string; n: number; prefix?: boolean; /** Put between a prefix and the draft it goes in front of. */ gap?: string }
/** The box after a fill: a starter replaces the text; a prefix ("Ask the coder agent to follow up…: ") keeps the draft after it. */
export const withFill = (cur: string, fill: Pick<ComposerFill, "text" | "prefix" | "gap">): string => (fill.prefix && cur.trim() ? `${fill.text}${fill.gap ?? ""}${cur.trimStart()}` : fill.text);

/** What a key does to a menu over the box: `count` options can be moved over and picked; an `open` menu without any only closes on Esc. */
export function menuKey(key: string, active: number, count: number, open: boolean): { do: "move" | "pick"; index: number } | { do: "close" } | null {
  if (count > 0) {
    const step = slashStep(key, active, count);
    if (step !== null) return { do: "move", index: step };
    if (key === "Enter" || key === "Tab") return { do: "pick", index: Math.min(active, count - 1) };
  }
  return open && key === "Escape" ? { do: "close" } : null;
}

/** What a free Esc does here. Stopping a turn also denies what it waits on, so while an approval or a question is open only the Stop button stops it. */
export const escapeDoes = (s: { list: boolean; working: boolean; waiting: boolean }): "close-list" | "stop" | null =>
  s.list ? "close-list" : s.working && !s.waiting ? "stop" : null;

/** claude.ai-style composer:auto-growing box, attachments, `/` menu, chips row, Send / Stop. */
export function WorkspaceComposer({ managerId, onSend, draftKey, working, waiting = false, onStop, onSendNow, onNewChat, meta, attach, fill, insert, chips, placeholder, blockedReason, starting = false, onBrowse, sendLabel, onDraft, allowQuestion = false }: Props) {
  const [question, setQuestion] = useState(false);
  const [text, setText] = useState(() => initialDraftText(draftKey));
  /** The mic wrote into the text now in the box; goes when the box is emptied (sent or wiped). */
  const [dictated, setDictated] = useState(false);
  /** Words the browser hears while the owner speaks: shown after the typed text, dimmed; the server's text takes their place. */
  const [live, setLive] = useState("");
  useEffect(() => { if (!text.trim()) setDictated(false); }, [text]);
  const draft = useChatDraft(draftKey, text, attach);
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(0);
  const ref = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const marks = usePictureMarks({ box: ref, text, setText, dictating: live !== "", attach });
  const listId = useId();  const over = useDropFiles(marks.add);
  const mentions = useMentions();
  const drag = useMentionDrop(mentions.add);

  const query = dismissed ? null : slashQuery(text);
  const matches = query === null ? [] : filterSlash(slashItems(meta), query);
  const fbq = useNavPresenceValue().feedback === true && !dismissed ? fbQuery(text) : null;
  const fb = useFeedbackRows(fbq !== null);
  const fbMatches = fbq === null ? [] : filterFb(fb.rows, fbq, managerId);
  const atq = dismissed || query !== null || fbq !== null ? null : atQuery(text);
  const peers = useMentionPeers(atq !== null, true);
  const ownLabel = useOwnLabel(atq !== null, managerId);
  // With nothing to pick the menu only says why, so `@Makefile` and an Enter after it still send.
  const at = atq === null || !peers ? null : atMenu(peers, ownLabel, atq);
  const atMatches = at?.items ?? [];
  const menu = query !== null || fbq !== null || atMatches.length > 0;
  const count = fbq !== null ? fbMatches.length : atMatches.length || matches.length;
  const optionId = (i: number) => (fbq !== null || atMatches.length ? fbOptionId : slashOptionId)(listId, i);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT_PX)}px`;
  }, [text, live]);
  useEffect(() => onDraft?.(text), [text]);
  useEffect(() => {
    if (!fill) return;
    setText((cur) => withFill(cur, fill));
    // After the frame: a popover that filled the box hands focus back to its trigger as it closes.
    requestAnimationFrame(() => { const el = ref.current; if (!el) return; el.focus(); el.setSelectionRange(el.value.length, el.value.length); });
  }, [fill?.n]);
  // A mention made before this composer existed (another chat's) is not inserted again.
  const inserted = useRef(insert?.n);
  useEffect(() => {
    const el = ref.current;
    if (!insert || !el || insert.n === inserted.current) return;
    inserted.current = insert.n;
    if ("items" in insert) { mentions.add(insert.items); requestAnimationFrame(() => el.focus()); return; }
    const at = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? at;
    // A space before the mention unless the cursor is at the start or already after whitespace.
    const lead = at > 0 && !/\s/.test(el.value[at - 1]!) ? " " : "";
    const next = `${el.value.slice(0, at)}${lead}${insert.text}${el.value.slice(end)}`;
    const caret = at + lead.length + insert.text.length;
    setText(next);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(caret, caret); });
  }, [insert?.n]);
  // An Esc nothing else on the page used (lib/escape.ts): closes this box's own list, else stops a running turn.
  const onEsc = useRef<() => boolean>(() => false);
  onEsc.current = () => {
    const does = escapeDoes({ list: menu || at !== null, working, waiting });
    if (does === "close-list") setDismissed(true);
    else if (does === "stop") { onStop(); focusComposer(); }
    return does === "close-list";
  };
  useEffect(() => onFreeEscape(() => onEsc.current()), []);

  const sent = withMentions(text, mentions.items);
  const tooLong = sent.length > MESSAGE_MAX;
  const canSend = !starting && !blockedReason && !attach.uploading && !attach.failed && !tooLong && (sent.trim() !== "" || attach.items.some((a) => a.status === "done"));
  const submit = (now = false) => {
    if (text.trim() === "/clear") { setText(""); onNewChat(); return; }
    if (!canSend) return;
    const done = attach.items.filter((a) => a.status === "done");
    const result = (now && onSendNow ? onSendNow : onSend)(textWithFiles(sent, done), done.filter((a) => a.image && a.id).map(stagedImage), allowQuestion && question, dictated, () => draft.sent());
    setQuestion(false);
    draft.hold();
    // The saved draft goes only once the send was accepted; a failed (or rejected) send keeps it for the next visit.
    void Promise.resolve(result).then((ok) => { if (ok !== false) draft.sent(); }, () => undefined);
    setText("");
    attach.clear();
    mentions.clear();
  };
  const pick = (it: SlashItem) => {
    if (it.name === "clear") { setText(""); onNewChat(); return; }
    setText(`/${it.name} `);
    setActive(0);
    ref.current?.focus();
  };
  const pickFb = (r: InboxRow) => {
    setText((cur) => withFb(cur, r));
    setActive(0);
    ref.current?.focus();
  };
  const pickManager = (c: ManagerChoice) => {
    setText((cur) => withChoice(cur, c));
    setActive(0);
    ref.current?.focus();
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    const act = menuKey(e.key, active, menu ? count : 0, menu || at !== null);
    if (act) {
      e.preventDefault();
      if (act.do === "close") setDismissed(true);
      else if (act.do === "move") setActive(act.index);
      else if (fbq !== null) pickFb(fbMatches[act.index]!);
      else if (atMatches.length) pickManager(atMatches[act.index]!);
      else pick(matches[act.index]!);
      return;
    }
    if (e.key !== "Enter" || e.shiftKey || isTouch()) return;
    e.preventDefault();
    submit(working && (e.metaKey || e.ctrlKey));
  };

  return (
    <div className="group/wrap relative">
      {over && (
        <div role="presentation" className={`fixed inset-0 ${Z.toast} flex items-center justify-center bg-background/80 backdrop-blur-sm`}>
          <p className="rounded-2xl border-2 border-dashed border-ring bg-card px-8 py-6 text-lg font-medium">Drop files to add to chat</p>
        </div>
      )}
      <MentionDropZone {...drag} />
      {query !== null && <SlashMenu listId={listId} items={matches} active={Math.min(active, Math.max(matches.length - 1, 0))} onPick={pick} onHover={setActive} />}
      {fbq !== null && <FeedbackMenu listId={listId} items={fbMatches} active={Math.min(active, Math.max(count - 1, 0))} loading={fb.loading} onPick={pickFb} onHover={setActive} />}
      {at && <ManagerMenu listId={listId} groups={at.groups} lines={at.lines} active={Math.min(active, count - 1)} onPick={pickManager} onHover={setActive} />}
      <div className={`group/composer flex flex-col rounded-2xl border bg-card shadow-sm transition-shadow focus-within:border-ring/60 focus-within:shadow-md motion-reduce:transition-none ${drag.over ? "border-ring ring-2 ring-ring/40" : ""}`}>
        <MentionChips items={mentions.items} onRemove={mentions.remove} onEmpty={focusComposer} />
        <AttachmentChips items={attach.items} onRemove={marks.remove} onInsert={marks.insert} />
        {managerId && <PointingChip onRemoved={focusComposer} />}
        <textarea
          id={COMPOSER_ID}
          ref={ref}
          rows={1}
          value={live ? appendTranscript(text, live) : text}
          role="combobox"
          aria-label={placeholder}
          aria-autocomplete="list"
          aria-expanded={menu}
          aria-controls={menu ? listId : undefined}
          aria-activedescendant={menu && count > 0 ? optionId(Math.min(active, count - 1)) : undefined}
          placeholder={placeholder}
          enterKeyHint="enter"
          onChange={(e) => { const t = typedOf(e.target.value, text, live); setText(t.text); if (!t.keepLive) setLive(""); setDismissed(false); setActive(0); }}
          onKeyDown={onKey}
          onPaste={marks.onPaste}
          onFocus={marks.onFocus}
          onCompositionStart={marks.onCompositionStart}
          onCompositionEnd={marks.onCompositionEnd}
          className={`max-h-[200px] min-h-11 w-full resize-none bg-transparent px-4 pt-3 pb-1 text-base outline-hidden placeholder:text-muted-foreground sm:text-sm ${live ? "text-muted-foreground" : ""}`}
        />
        <div className="flex flex-wrap items-center gap-1 px-2 pt-1 pb-2">
          <input ref={file} type="file" multiple hidden onChange={(e) => { marks.add([...(e.target.files ?? [])]); e.target.value = ""; }} />
          <Popover label="Add to message" trigger={(p) => (
            <Tooltip side="top" content="Add files">
              <button type="button" aria-haspopup="menu" aria-label="Add files" {...p} className={`${ICON} rounded-md aria-expanded:bg-accent`}><Plus aria-hidden className="size-4" /></button>
            </Tooltip>
          )}>
            <div role="menu" aria-label="Add to message" className="py-1">
              <button type="button" role="menuitem" className={MENU_ITEM} onClick={(e) => closeMenu(e, () => file.current?.click())}><Paperclip aria-hidden className="size-4 text-muted-foreground" />Upload files or images</button>
              {onBrowse && <button type="button" role="menuitem" className={MENU_ITEM} onClick={(e) => closeMenu(e, onBrowse)}><AtSign aria-hidden className="size-4 text-muted-foreground" />Mention a project file</button>}
            </div>
          </Popover>
          <ScreenshotButton onImage={(f) => marks.add([f])} className={`${ICON} rounded-md`} />
          {chips}
          {allowQuestion && (
            <Tooltip side="top" content="Only asking: this message is not filed as a task">
              <button type="button" aria-pressed={question} onClick={() => setQuestion((q) => !q)} className={`inline-flex h-8 items-center rounded-lg px-2.5 text-[13px] font-medium outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/50 max-sm:h-11 ${question ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-accent"}`}>Question only</button>
            </Tooltip>
          )}
          <div className="ml-auto flex items-center gap-1">
            {managerId && !blockedReason && <ConversationButton managerId={managerId} working={working} send={(t) => onSend(t, [], false, true)} onLive={setLive} />}
            <MicButton onLive={setLive} onText={(t) => { setText((cur) => appendTranscript(cur, t)); setDictated(true); requestAnimationFrame(() => { const el = ref.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }); }} />
            {working && canSend && onSendNow && (
              <Tooltip side="top" content="Stop this turn first, then send (Ctrl/Cmd+Enter)">
                <button type="button" onClick={() => submit(true)} className="inline-flex h-8 items-center rounded-lg px-2.5 text-[13px] font-medium text-muted-foreground outline-hidden hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 max-sm:h-11">Send now</button>
              </Tooltip>
            )}
            {working && (
              <Tooltip side="top" content={waiting ? "Stop" : "Stop (Esc)"}>
                <button type="button" aria-label="Stop" onClick={() => { onStop(); focusComposer(); }} className={`${SEND} bg-foreground text-background hover:bg-foreground/85`}>
                  <Square aria-hidden className="size-3 fill-current" />
                </button>
              </Tooltip>
            )}
            <button type="button" aria-label={sendLabel ?? "Send message"} disabled={!canSend} onClick={() => submit()} className={`${SEND} bg-primary text-primary-foreground hover:bg-primary/90 disabled:bg-muted disabled:text-muted-foreground disabled:hover:bg-muted ${sendLabel ? "gap-1.5 sm:w-auto sm:px-3" : ""}`}>
              {sendLabel && <span aria-hidden className="text-[13px] font-medium max-sm:hidden">{sendLabel}</span>}
              <ArrowUp aria-hidden className="size-4" />
            </button>
          </div>
        </div>
      </div>
      {!(attach.notice || mentions.notice || tooLong || blockedReason || attach.failed) && <p aria-hidden className="pointer-events-none absolute right-3 -bottom-5 hidden text-[11px] text-fg-subtle opacity-0 transition-opacity group-focus-within/wrap:opacity-100 motion-reduce:transition-none [@media(pointer:fine)]:block">
        <kbd className="font-sans">Enter</kbd> to send · {working && <><kbd className="font-sans">Ctrl Enter</kbd> sends now · </>}<kbd className="font-sans">Shift Enter</kbd> for a new line
      </p>}
      {(attach.notice || mentions.notice || tooLong || blockedReason || attach.failed) && (
        <p role="alert" className="mt-1.5 px-2 text-xs text-tone-danger-fg">{tooLong ? `Message is too long (max ${MESSAGE_MAX.toLocaleString()} characters).` : attach.notice ?? mentions.notice ?? blockedReason ?? FAILED_UPLOAD_NOTICE}</p>
      )}
    </div>
  );
}
