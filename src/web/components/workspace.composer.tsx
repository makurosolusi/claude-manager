import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowUp, AtSign, FolderSearch, Hash, Paperclip, Plus, Square, SquareSlash } from "lucide-react";
import { ACCEPT_ALL_MIN, AcceptAllOf } from "@/components/needs.all.tsx";
import { Button } from "@/components/ui/button.tsx";
import { ComposerEntry } from "@/components/workspace.composer.menu.tsx";
import { closeMenu, MENU_ITEM } from "@/components/workspace.header.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { ScreenshotButton } from "@/components/screenshot.button.tsx";
import { VoiceButton } from "@/components/voice.button.tsx";
import { AskSwitch } from "@/components/workspace.ask.switch.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { appendTranscript, typedOf } from "@/lib/mic.record.ts";
import { AttachmentChips } from "@/components/workspace.attach.chips.tsx";
import { NotSentLine } from "@/components/workspace.queue.tsx";
import { PointingChip } from "@/components/pointing.chip.tsx";
import { MentionChips, MentionDropZone, useMentionDrop, useMentions } from "@/components/workspace.mention.chips.tsx";
import { SlashMenu, slashOptionId } from "@/components/workspace.slash.tsx";
import { fbOptionId, RefMenu } from "@/components/workspace.feedback.menu.tsx";
import { refQuery, useRefs, withRef, type Ref } from "@/lib/workspace.refs.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { getNeeds } from "@/lib/needs.store.ts";
import { acceptAll } from "@/lib/overview.suggest.ts";
import type { NeedsView } from "../../needs/needs.types.ts";
import { isYesToAll } from "../../tasks/questions.detect.ts";
import { onPictureAgain, pictureFile, type OldPicture } from "@/lib/picture.again.ts";
import { charsOver, textToFile, withTextFile } from "@/lib/workspace.attach.text.ts";
import { useFileRows, type FileChoice } from "@/lib/workspace.mention.files.ts";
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

/** Longest side question (QUESTION_MAX in server/side.question.api.ts). */
const ASIDE_MAX = 2000;
/** Why Send is off while an attachment failed: sending without it would silently drop the file. */
const FAILED_UPLOAD_NOTICE = "A file did not upload. Remove it to send your message without it.";
const ICON = "inline-flex size-8 items-center justify-center text-muted-foreground outline-hidden hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11";
const SEND = "inline-flex size-8 items-center justify-center rounded-lg outline-hidden transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 motion-reduce:transition-none max-sm:size-11";
const TEXT_ACT = "inline-flex h-8 items-center rounded-lg px-2.5 text-[13px] font-medium whitespace-nowrap text-muted-foreground outline-hidden hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 max-sm:h-11";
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

/** The three signs that open a list in the box, as the + menu names them. */
const SIGNS = [
  { sign: "@", icon: AtSign, name: "Managers and files", example: "@README.md" },
  { sign: "#", icon: Hash, name: "Tasks, notes, reports", example: "#T-12" },
  { sign: "/", icon: SquareSlash, name: "Commands and skills", example: "/clear" },
] as const;

/** `text` with `sign` typed at its end; "/" works only as the first thing in the box, so null when there is text already. */
export const withSign = (text: string, sign: string): string | null => (sign === "/" ? (text.trim() ? null : sign) : `${text}${text && !/\s$/.test(text) ? " " : ""}${sign}`);

/** His whole message is "ya semua" and at least two questions of `chat` have an answer to accept: the list shows first. Else it is an ordinary message. */
export const showsAcceptAll = (text: string, extras: boolean, view: NeedsView | null, chat: string | undefined): boolean =>
  !!chat && !extras && isYesToAll(text) && acceptAll(view, chat).answers.length >= ACCEPT_ALL_MIN;

interface Props {
  /** The manager of this chat: its feedback reports come first in the `#` menu. */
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
  /** Offers "Ask on the side" while a turn runs: a quick question that never reaches the chat. */
  onAside?: (question: string) => void;
  /** Offers the Ask / Do it switch: on Ask the message is a question, so the host does not file it as a task request. Every message starts on Do it. */
  allowQuestion?: boolean;
  /** `/clear`. */
  onNewChat: () => void;
  meta: ChatMeta;
  attach: ReturnType<typeof useAttachments>;
  /** A starter picked elsewhere: replaces the text (`prefix`: goes in front of a draft instead); `n` changes on every pick. */
  fill?: ComposerFill;
  insert?: ComposerInsert;
  /** The Options button (role, model, mode). */
  options?: ReactNode;
  placeholder: string;
  /** Why sending is off (host down, read-only…); the box stays editable. */
  blockedReason?: string;
  /** A first message is on its way (the chat is starting): Send waits, without an alert. */
  starting?: boolean;
  /** He pressed Send while Claude was off: the words in the box say so, and once `ready` one press sends them. `gone`: the box was emptied. */
  unsent?: { ready: boolean; gone: () => void };
  /** Opens the project's files to mention one (the + menu offers it when set). */
  onBrowse?: () => void;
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

/** claude.ai-style composer: auto-growing box, attachments, `/` menu, one row of controls (+, camera, Options, voice, Send / Stop). */
export function WorkspaceComposer({ managerId, onSend, draftKey, working, waiting = false, onStop, onSendNow, onNewChat, meta, attach, fill, insert, options, placeholder, blockedReason, starting = false, onBrowse, onDraft, allowQuestion = false, unsent, onAside }: Props) {
  const readOnly = useWriteMode() === false;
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
  const withReports = useNavPresenceValue().feedback === true;
  const refq = dismissed ? null : refQuery(text, withReports);
  const refs = useRefs(refq, attach.rootId, withReports, managerId);
  const atq = dismissed || query !== null || refq !== null ? null : atQuery(text);
  const [peersFailed, setPeersFailed] = useState(false);
  const peers = useMentionPeers(atq !== null, true, setPeersFailed);
  const ownLabel = useOwnLabel(atq !== null, managerId);
  const files = useFileRows(onBrowse && attach.rootId, atq);
  // With nothing to pick a menu only says why, so an Enter after `@Nobody` or `#nothing` still sends.
  const at = atq === null ? null : atMenu(peers, ownLabel, atq, Date.now(), files, peersFailed);
  const atMatches = at?.items ?? [];
  const count = refq !== null ? refs.items.length : at ? atMatches.length + files.items.length : matches.length;
  const menu = query !== null || refq !== null || count > 0;
  const optionId = (i: number) => (query === null ? fbOptionId : slashOptionId)(listId, i);
  /** He typed "ya semua": the answers it gives are shown, and nothing is sent yet. */
  const [accepting, setAccepting] = useState(false);
  const [againError, setAgainError] = useState<string | null>(null);
  const takePicture = useRef<(p: OldPicture) => void>(() => {});
  takePicture.current = (p) => {
    setAgainError(null);
    pictureFile(p).then((f) => marks.add([f]), (e: unknown) => setAgainError(couldnt("use that picture again", (e as Error).message)));
  };
  useEffect(() => (readOnly ? undefined : onPictureAgain((p) => takePicture.current(p))), [readOnly]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT_PX)}px`;
  }, [text, live]);
  useEffect(() => onDraft?.(text), [text]);
  // He wiped the box (or sent it): nothing is left that was not sent.
  const hadWords = useRef(text.trim() !== "" || attach.items.length > 0);
  useEffect(() => {
    const has = text.trim() !== "" || attach.items.length > 0;
    if (hadWords.current && !has) unsent?.gone();
    hadWords.current = has;
  }, [text, attach.items.length]);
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
    const does = escapeDoes({ list: accepting || menu || at !== null, working, waiting });
    if (does === "close-list") { setDismissed(true); if (accepting) { setAccepting(false); focusComposer(); } }
    else if (does === "stop") { onStop(); focusComposer(); }
    return does === "close-list";
  };
  useEffect(() => onFreeEscape(() => onEsc.current()), []);

  const sent = withMentions(text, mentions.items);
  const excess = charsOver(sent, MESSAGE_MAX);
  const tooLong = excess > 0;
  const [filing, setFiling] = useState<"no" | "busy" | { error: string }>("no");
  const root = readOnly ? undefined : attach.rootId;
  /** The text becomes a file of the project; until that is saved it stays in the box. */
  const makeFile = () => {
    const long = text.trimEnd();
    setFiling("busy");
    textToFile(long, root!).then(
      (mention) => { setText((cur) => withTextFile(cur, long, mention) ?? cur); setFiling("no"); focusComposer(); },
      (e: unknown) => setFiling({ error: couldnt("make it an attachment", (e as Error).message) }),
    );
  };
  const notice = tooLong ? [typeof filing === "object" ? filing.error : "", `This message is ${excess.toLocaleString("en")} ${excess === 1 ? "character" : "characters"} too long.`].filter(Boolean).join(" ")
    : attach.notice || mentions.notice || againError || blockedReason || (attach.failed ? FAILED_UPLOAD_NOTICE : null);
  const canSend = !starting && !blockedReason && !attach.uploading && !attach.failed && !tooLong && (sent.trim() !== "" || attach.items.some((a) => a.status === "done"));
  /** A side question is words only, and short: it reads the chat, not files. */
  const canAside = !!onAside && canSend && !attach.items.length && !text.trim().startsWith("/") && sent.trim() !== "" && sent.trim().length <= ASIDE_MAX;
  const submit = (now = false) => {
    if (text.trim() === "/clear") { setText(""); onNewChat(); return; }
    if (!canSend) return;
    if (showsAcceptAll(text, attach.items.length + mentions.items.length > 0, getNeeds().view, managerId)) { setAccepting(true); return; }
    setAccepting(false);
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
  const pickRef = (r: Ref) => {
    setText((cur) => withRef(cur, r));
    setActive(0);
    ref.current?.focus();
  };
  const pickAt = (c: ManagerChoice | FileChoice) => {
    setText((cur) => withChoice(cur, c));
    setActive(0);
    ref.current?.focus();
  };
  const typeSign = (sign: string) => {
    setText((cur) => withSign(cur, sign) ?? cur);
    setDismissed(false);
    setActive(0);
    requestAnimationFrame(() => { const el = ref.current; if (!el) return; el.focus(); el.setSelectionRange(el.value.length, el.value.length); });
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    const act = menuKey(e.key, active, menu ? count : 0, menu || at !== null);
    if (act) {
      e.preventDefault();
      if (act.do === "close") setDismissed(true);
      else if (act.do === "move") setActive(act.index);
      else if (refq !== null) pickRef(refs.items[act.index]!);
      else if (at) pickAt(atMatches[act.index] ?? files.items[act.index - atMatches.length]!);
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
      {refq !== null && <RefMenu listId={listId} query={refq} {...refs} active={Math.min(active, Math.max(count - 1, 0))} onPick={pickRef} onHover={setActive} />}
      {at && <ManagerMenu listId={listId} groups={at.groups} files={files.items} lines={at.lines} active={Math.min(active, count - 1)} onPick={pickAt} onPickFile={pickAt} onHover={setActive} />}
      {unsent && (text.trim() !== "" || attach.items.length > 0) && <div className="mb-2"><NotSentLine ready={unsent.ready && !readOnly} busy={!canSend} onSend={() => submit()} /></div>}
      <div className={`group/composer flex flex-col rounded-2xl border bg-card shadow-sm transition-shadow focus-within:border-ring/60 focus-within:shadow-md motion-reduce:transition-none ${drag.over ? "border-ring ring-2 ring-ring/40" : ""}`}>
        <MentionChips items={mentions.items} onRemove={mentions.remove} onEmpty={focusComposer} />
        <AttachmentChips items={attach.items} onRemove={marks.remove} onInsert={marks.insert} onDraw={attach.redraw} onUndoDraw={attach.undoDraw} />
        {managerId && <PointingChip onRemoved={focusComposer} />}
        {managerId && (
          <div className="flex flex-col gap-2 px-3 pt-3 empty:hidden">
            <AcceptAllOf chat={managerId} open={accepting} onClose={(done) => { setAccepting(false); if (done) setText(""); focusComposer(); }} />
          </div>
        )}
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
          onChange={(e) => { const t = typedOf(e.target.value, text, live); setText(t.text); if (!t.keepLive) setLive(""); setDismissed(false); setAccepting(false); setAgainError(null); setActive(0); }}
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
              {onBrowse && <button type="button" role="menuitem" className={MENU_ITEM} onClick={(e) => closeMenu(e, onBrowse)}><FolderSearch aria-hidden className="size-4 text-muted-foreground" />Mention a project file</button>}
              <div role="separator" className="my-1 h-px bg-border" />
              {SIGNS.map((s) => <ComposerEntry key={s.sign} icon={s.icon} name={s.name} state={s.example} disabled={withSign(text, s.sign) === null} onSelect={() => typeSign(s.sign)} />)}
            </div>
          </Popover>
          <ScreenshotButton onImage={(f) => marks.add([f])} className={`${ICON} rounded-md`} />
          {/* Narrow boxes: Options shares the first line with + and camera, the rest goes under it. */}
          <div className="flex min-w-0 flex-[1_1_7rem]">{options}</div>
          <div className="ml-auto flex flex-wrap items-center justify-end gap-1 max-sm:gap-0.5">
            <VoiceButton managerId={managerId} canConverse={!!managerId && !blockedReason} canSwitch={!readOnly} working={working} send={(t) => onSend(t, [], false, true)} onLive={setLive}
              onText={(t) => { setText((cur) => appendTranscript(cur, t)); setDictated(true); requestAnimationFrame(() => { const el = ref.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }); }} />
            {allowQuestion && <AskSwitch question={question} onChange={setQuestion} />}
            {/* Never torn apart: on a narrow box Stop and Send go to the next line together. */}
            <div className="flex items-center gap-1">
              {working && canAside && (
                <Tooltip side="top" content="A quick question. The work goes on, and your manager does not see it.">
                  <button type="button" onClick={() => { onAside!(sent.trim()); setText(""); mentions.clear(); focusComposer(); }} className={TEXT_ACT}>Ask on the side</button>
                </Tooltip>
              )}
              {working && canSend && onSendNow && (
                <Tooltip side="top" content="Stop this turn first, then send (Ctrl/Cmd+Enter)">
                  <button type="button" onClick={() => submit(true)} className={TEXT_ACT}>Send now</button>
                </Tooltip>
              )}
              {working && (
                <Tooltip side="top" content={waiting ? "Stop" : "Stop (Esc)"}>
                  <button type="button" aria-label="Stop" onClick={() => { onStop(); focusComposer(); }} className={`${SEND} bg-foreground text-background hover:bg-foreground/85`}>
                    <Square aria-hidden className="size-3 fill-current" />
                  </button>
                </Tooltip>
              )}
              <button type="button" aria-label="Send message" disabled={!canSend} onClick={() => submit()} className={`${SEND} bg-primary text-primary-foreground hover:bg-primary/90 disabled:bg-muted disabled:text-muted-foreground disabled:hover:bg-muted`}>
                <ArrowUp aria-hidden className="size-4" />
              </button>
            </div>
          </div>
        </div>
      </div>
      {!notice && <p aria-hidden className="pointer-events-none absolute right-3 -bottom-5 hidden text-[11px] text-fg-subtle opacity-0 transition-opacity group-focus-within/wrap:opacity-100 motion-reduce:transition-none [@media(pointer:fine)]:block">
        <kbd className="font-sans">Enter</kbd> to send · {working && <><kbd className="font-sans">Ctrl Enter</kbd> sends now · </>}<kbd className="font-sans">Shift Enter</kbd> for a new line
      </p>}
      {notice && (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 px-2 text-xs">
          <p role="alert" className="text-tone-danger-fg">{notice}</p>
          {tooLong && root && <Button type="button" size="xs" variant="outline" disabled={filing === "busy"} onClick={makeFile}>{filing === "busy" ? "Making it an attachment…" : "Make it an attachment"}</Button>}
        </div>
      )}
    </div>
  );
}
