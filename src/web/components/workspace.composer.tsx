import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { ArrowUp, AtSign, Check, FolderSearch, Hash, MousePointer2, Paperclip, Plus, Square, SquareSlash } from "lucide-react";
import { lazyPage } from "@/lib/lazy.page.tsx";
import { useScreenMode } from "@/lib/screen.mode.ts";
import { ACCEPT_ALL_MIN, AcceptAllOf } from "@/components/needs.all.tsx";
import { Button } from "@/components/ui/button.tsx";
import { ComposerEntry, openOption } from "@/components/workspace.composer.menu.tsx";
import { closeMenu, MENU_ITEM } from "@/components/workspace.header.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { ScreenshotButton } from "@/components/screenshot.button.tsx";
import { VoiceButton } from "@/components/voice.button.tsx";
import { warmAtOnce } from "@/lib/at.once.ts";
import { usePlainMicBusy } from "@/lib/conversation.lock.ts";
import { useRecorder } from "@/lib/rec.browser.ts";
import { NoteSlot, NoteSlotContext } from "@/components/note.slot.tsx";
import { watchWidth } from "@/lib/workspace.layout.ts";
import { AskSwitch } from "@/components/workspace.ask.switch.tsx";
import { KeyHint } from "@/components/ui/key.hint.tsx";
import { offerBox, type BoxAction } from "@/lib/composer.keys.ts";
import { ariaKeys, useKeyLabel } from "@/lib/shortcuts.keys.ts";
import { useWriteMode } from "@/lib/agent.write.ts";
import { appendTranscript, typedOf } from "@/lib/mic.record.ts";
import { AttachmentChips } from "@/components/workspace.attach.chips.tsx";
import { PointingChip } from "@/components/pointing.chip.tsx";
import { HeldRow } from "@/components/held.row.tsx";
import { QuickRow } from "@/components/quick.row.tsx";
import { MentionChips, MentionDropZone, useMentionDrop, useMentions } from "@/components/workspace.mention.chips.tsx";
import { useBoxLists } from "@/components/workspace.composer.lists.tsx";
import { words } from "../../lang/lang.ts";
import { fmtInt } from "@/lib/format.ts";
import { COULDNT } from "@/lib/workspace.dock.read.ts";
import { ASK_MAX } from "@/lib/needs.ask.ts";
import { useAskSwitch, useStandingAsk, type AskAside } from "@/lib/needs.box.ts";
import { getNeeds } from "@/lib/needs.store.ts";
import { acceptAll } from "@/lib/overview.suggest.ts";
import type { NeedsView } from "../../needs/needs.types.ts";
import { isYesToAll } from "../../tasks/questions.detect.ts";
import { onPictureAgain, pictureFile, type OldPicture } from "@/lib/picture.again.ts";
import { charsOver, fileLargest, textToFile, withTextFile } from "@/lib/workspace.attach.text.ts";
import { usePastedCards, type PastedCard } from "@/lib/pasted.cards.use.ts";
import { splitPasted, withPasted } from "../../attachments/pasted.text.ts";
import { MESSAGE_MAX } from "@/components/manager.chat.composer.tsx";
import { stagedImage, textWithFiles, type useAttachments } from "@/lib/workspace.attach.ts";
import { loadDraft, type DraftImage } from "@/lib/chat.draft.ts";
import { usePictureMarks } from "@/lib/picture.marks.use.ts";
import { withoutMarks } from "../../attachments/picture.marks.ts";
import { ownItems, type Handlers } from "@/lib/workspace.commands.ts";
import { ASIDE_MAX, useCommands } from "@/lib/workspace.commands.use.ts";
import type { Spoken } from "@/lib/workspace.client.ts";
import type { ChatMeta } from "@/lib/workspace.meta.ts";
import { withMentions, type Mention } from "@/lib/workspace.mention.ts";
import { Z } from "@/lib/layers.ts";
import { initialDraftText, useChatDraft } from "@/lib/chat.draft.use.ts";
import { useIdeaBox } from "@/lib/ideas.use.ts";
import { IdeasStrip, SaveLater } from "@/components/workspace.ideas.tsx";
import { overOwnDrop } from "@/components/workspace.ideas.edit.tsx";
import { useShortWindow } from "@/lib/short.window.ts";
import { onFreeEscape } from "@/lib/escape.ts";
import { isSignInFirst } from "@/components/workspace.signin.tsx";

/** From the Files panel: `text` goes in at the cursor (one `@path` mention), `items` become chips (a selection); `n` changes on every one. */
export type ComposerInsert = { n: number } & ({ text: string } | { items: Mention[] });

/** DOM id of the message box: focus returns here after an answer, a pick or a Stop. */
export const COMPOSER_ID = "workspace-composer";
export const focusComposer = (): void => document.getElementById(COMPOSER_ID)?.focus();
/** What stands in the message box now; "" without one. */
export const composerText = (): string => (document.getElementById(COMPOSER_ID) as HTMLTextAreaElement | null)?.value ?? "";

const SAY = words(
  {
    /** Why Send is off while an attachment failed: sending without it would silently drop the file. */
    failedUpload: "A file did not upload. Remove it to send your message without it.", uploading: "A file is still uploading.", filesStay: "Your files stay here: this question goes as words only.", askThis: "Ask about this…",
    signs: { "@": "Managers and files", "#": "Tasks, notes, reports", "/": "Commands and skills" },
    usePicture: "use that picture again", makeFileWhat: "make it an attachment",
    pastedChanged: "Not sent: a pasted text changed while it was being saved. Send again.",
    unkept: "Too large to keep as a draft. It stays here until you send it or close this page.",
    tooLong: (n: number) => `This message is ${n.toLocaleString("en")} ${n === 1 ? "character" : "characters"} too long.`,
    drop: "Drop files to add to chat", add: "Add to message", addFiles: "Add files", upload: "Upload files or images", mention: "Mention a project file", onScreen: "On screen", onScreenHint: "mouse and keyboard",
    asideTip: "A quick question. The work goes on, and your manager does not see it.", aside: "Ask on the side",
    nowTip: "Stop this turn first, then send (Ctrl/Cmd+Enter)", now: "Send now", stop: "Stop", stopEsc: "Stop (Esc)", send: "Send message",
    ctrlEnter: "Ctrl Enter", shiftEnter: "Shift Enter", toSend: "to send",sendsNow: "sends now", newLine: "for a new line", making: "Making it an attachment…", make: "Make it an attachment",
  },
  {
    failedUpload: "Ada file yang gagal di-upload. Hapus file itu untuk mengirim pesan tanpanya.", uploading: "Ada file yang masih di-upload.", filesStay: "Lampiran tetap di sini: pertanyaan ini hanya membawa kata-kata.", askThis: "Tanya tentang ini…",
    signs: { "@": "Manager dan file", "#": "Tugas, catatan, laporan", "/": "Perintah dan skill" },
    usePicture: "memakai gambar itu lagi", makeFileWhat: "menjadikannya lampiran",
    pastedChanged: "Belum terkirim: teks tempelan berubah saat sedang disimpan. Kirim lagi.",
    unkept: "Terlalu besar untuk disimpan sebagai draf. Teksnya tetap di sini sampai Anda kirim atau halaman ini Anda tutup.",
    tooLong: (n) => `Pesan ini kelebihan ${fmtInt(n)} karakter.`,
    drop: "Lepaskan file untuk menambahkannya ke chat", add: "Tambahkan ke pesan", addFiles: "Tambah file", upload: "Upload file atau gambar", mention: "Sebut file proyek", onScreen: "Di layar", onScreenHint: "mouse dan keyboard",
    asideTip: "Pertanyaan singkat. Pekerjaan tetap berjalan, dan manager tidak melihatnya.", aside: "Tanya di samping",
    nowTip: "Hentikan giliran ini dulu, lalu kirim (Ctrl/Cmd+Enter)", now: "Kirim sekarang", stop: "Hentikan", stopEsc: "Hentikan (Esc)", send: "Kirim pesan",
    ctrlEnter: "Ctrl Enter", shiftEnter: "Shift Enter", toSend: "untuk mengirim",sendsNow: "kirim sekarang", newLine: "untuk baris baru", making: "Menjadikannya lampiran…", make: "Jadikan lampiran",
  },
);
/** The on screen chip comes only with the mode, or once he asks for it. */
const loadScreenChip = () => import("@/components/screen.chip.tsx");
const ScreenChip = lazyPage("ScreenChip", () => loadScreenChip().then((m) => m.ScreenChip), { quiet: true });
const ICON = "inline-flex size-8 items-center justify-center text-muted-foreground outline-hidden hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11";
const SEND = "inline-flex size-8 items-center justify-center rounded-lg outline-hidden transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 motion-reduce:transition-none max-sm:size-11";
const TEXT_ACT = "inline-flex h-8 items-center justify-center rounded-lg px-2.5 text-[13px] font-medium whitespace-nowrap text-muted-foreground outline-hidden hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 max-sm:h-11 @max-[26rem]/box:px-1 @max-[26rem]/box:text-xs @max-[26rem]/box:leading-tight @max-[26rem]/box:whitespace-normal";
/** Tallest the box grows before it scrolls, in px. */
const MAX_HEIGHT_PX = 200;
const isTouch = () => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes("Files");

/** Page-wide drag and drop of files: `over` is true while files are dragged anywhere over the window. */
function useDropFiles(onFiles: (files: File[]) => void): { over: boolean; aside: boolean } {
  const [over, setOver] = useState(false);
  /** The drag is over a form that takes its own files (an idea's edit): the cover stays out of sight there. */
  const [aside, setAside] = useState(false);
  const cb = useRef(onFiles);
  cb.current = onFiles;
  useEffect(() => {
    let depth = 0;
    const enter = (e: DragEvent) => { if (hasFiles(e)) { depth++; setOver(true); } };
    const leave = (e: DragEvent) => { if (hasFiles(e) && --depth <= 0) { depth = 0; setOver(false); } };
    const dragover = (e: DragEvent) => { if (hasFiles(e)) { e.preventDefault(); setAside(overOwnDrop(e)); } };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      if (!overOwnDrop(e)) cb.current([...(e.dataTransfer?.files ?? [])]);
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
  return { over, aside };
}

/** The three signs that open a list in the box, as the + menu names them. */
const SIGNS = [
  { sign: "@", icon: AtSign, example: "@README.md" },
  { sign: "#", icon: Hash, example: "#T-12" },
  { sign: "/", icon: SquareSlash, example: "/clear" },
] as const;

/** `text` with `sign` typed at its end; "/" works only as the first thing in the box, so null when there is text already. */
export const withSign = (text: string, sign: string): string | null => (sign === "/" ? (text.trim() ? null : sign) : `${text}${text && !/\s$/.test(text) ? " " : ""}${sign}`);

/** His whole message is "ya semua" and at least two questions of `chat` have an answer to accept: the list shows first. Else it is an ordinary message. */
export const showsAcceptAll = (text: string, extras: boolean, view: NeedsView | null, chat: string | undefined): boolean =>
  !!chat && !extras && isYesToAll(text) && acceptAll(view, chat).answers.length >= ACCEPT_ALL_MIN;

/** What the box tells who sends from outside it: it holds something, and why that cannot go now (null: it can). */
export interface BoxState { holds: boolean; why: string | null }
/** For a Send that stands outside the box (the strip over it): `send` is the box's own Send, true once it took the message; null while there is no box. */
export interface OutsideSend { send: RefObject<(() => boolean) | null>; onState: (s: BoxState) => void }

interface Props {
  /** The manager of this chat: its feedback reports come first in the `#` menu. */
  managerId?: string;
  /** The manager's name, as the reply box says it. */
  name?: string;
  /** Sends the text (files already named in it) with the staged image ids. */
  /** `dictated`: the mic wrote into this message (it does not change spoken replies). */
  /** `landed`: call it if a send that resolved false gets through later, so the saved draft goes. */
  onSend: (text: string, images: DraftImage[], question?: boolean, dictated?: Spoken, landed?: () => void) => void | Promise<boolean>;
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
  onAside?: AskAside;
  /** Offers the Ask / Do it switch: on Ask the message is a question, so the host does not file it as a task request. Every message starts on Do it, but for one about an item that waits for him. */
  allowQuestion?: boolean;
  /** `/clear`. */
  onNewChat: () => void;
  /** What the page does for the slash commands of this chat; one without a handler is not offered. */
  commands?: Handlers;
  /** Opens an option of this box for `/effort`, `/model` and `/permissions`; false: it is not there. */
  openPicker?: typeof openOption;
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
  outside?: OutsideSend;
  /** Opens the project's files to mention one (the + menu offers it when set). */
  onBrowse?: () => void;
  /** Told the box's text on every change (the new-chat page carries it into the folder Open folder lands on). */
  onDraft?: (text: string) => void;
  /** Sits directly on the box, under the ideas row (the reply that waits to be sent). */
  above?: ReactNode;
  /** Shares the ideas' row on a short window. */
  beside?: ReactNode;
}
/** Ideas and `beside` on one line, each still usable. Opened ideas put them under each other: only a column lets the list shrink. */
const SHARED_ROW = "flex min-h-0 shrink-1! flex-wrap items-center gap-x-1 [&>[role=group]]:mb-1.5 [&>[role=group]]:flex-1 [&>[role=group]]:basis-0 [&>[role=group]>p]:line-clamp-2 [&>[role=group]>p]:whitespace-normal [&:has(>div>div>[aria-expanded=true])]:flex-col [&:has(>div>div>[aria-expanded=true])]:flex-nowrap [&:has(>div>div>[aria-expanded=true])]:items-stretch [&:has(>div>div>[aria-expanded=true])>[role=group]]:flex-none";

/** Text a fill takes over or goes in front of. */
export interface ComposerFill { text: string; n: number; prefix?: boolean; /** Put between a prefix and the draft it goes in front of. */ gap?: string }
/** The box after a fill: a starter replaces the text; a prefix ("Ask the coder agent to follow up…: ") keeps the draft after it. */
export const withFill = (cur: string, fill: Pick<ComposerFill, "text" | "prefix" | "gap">): string => (fill.prefix && cur.trim() ? `${fill.text}${fill.gap ?? ""}${cur.trimStart()}` : fill.text);

/** What a free Esc does here. Stopping a turn also denies what it waits on, so while an approval or a question is open only the Stop button stops it. */
export const escapeDoes = (s: { list: boolean; working: boolean; waiting: boolean }): "close-list" | "stop" | null =>
  s.list ? "close-list" : s.working && !s.waiting ? "stop" : null;

const NO_HANDLERS: Handlers = {};
/** claude.ai-style composer: auto-growing box, attachments, `/` menu, one row of controls (+, camera, Options, voice, Send / Stop). */
export function WorkspaceComposer({ managerId, name, onSend, draftKey, working, waiting = false, onStop, onSendNow, onNewChat, meta, attach, fill, insert, options, placeholder, blockedReason: blocks, starting = false, onBrowse, onDraft, allowQuestion = false, outside, onAside, above, beside, commands: can = NO_HANDLERS, openPicker = openOption }: Props) {
  const short = useShortWindow();
  const readOnly = useWriteMode() === false;
  /** Set while the chat stands still and an item is at the box: a quick question then goes on the side, also from a stopped chat. */
  const [quickAside, own] = useStandingAsk(managerId, readOnly, onAside);
  const [question, setQuestion, chooseQuestion] = useAskSwitch(managerId);
  /** The same for what he types or says: all of it when the chat stands still for that item, else only a question. */
  const standing = own || (allowQuestion && question) ? quickAside : null;
  const blockedReason = standing ? undefined : blocks;
  // A long paste is a card beside the words; draft, send and fill carry both as one string (attachments/pasted.text.ts).
  const [kept] = useState(() => splitPasted(initialDraftText(draftKey)));
  const [text, setText] = useState(kept.words);
  const pasted = usePastedCards(kept.pasted);
  const composed = withPasted(text, pasted.texts);
  /** The mic wrote into the text now in the box; goes when the box is emptied (sent or wiped). */
  const [dictated, setDictated] = useState(false);
  /** Words the browser hears while the owner speaks: shown after the typed text, dimmed; the server's text takes their place. */
  const [live, setLive] = useState("");
  const [noteSlot, setNoteSlot] = useState<HTMLElement | null>(null);
  useEffect(() => { if (!text.trim()) setDictated(false); }, [text]);
  const draft = useChatDraft(draftKey, text, attach, pasted.texts, (words) => setText((cur) => (cur ? `${cur}\n\n${words}` : words)));
  const ref = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const marks = usePictureMarks({ box: ref, text, setText, dictating: live !== "", attach, onLongPaste: pasted.add });
  const dragged = useDropFiles(marks.add);
  const mentions = useMentions();
  const drag = useMentionDrop(mentions.add);
  const wrap = useRef<HTMLDivElement>(null);
  const lists = useBoxLists({ text, setText, box: ref, meta, rootId: attach.rootId, filesRootId: onBrowse && attach.rootId, managerId, own: ownItems({ can, aside: !!onAside, readOnly }), onOwn: (line) => commands.take(line) });
  /** He typed "ya semua": the answers it gives are shown, and nothing is sent yet. */
  const [accepting, setAccepting] = useState(false);
  const [againError, setAgainError] = useState<string | null>(null);
  const takePicture = useRef<(p: OldPicture | File) => boolean | void>(() => {});
  takePicture.current = (p) => {
    setAgainError(null);
    if (p instanceof File) return marks.add([p]).length > 0;
    pictureFile(p).then((f) => marks.add([f]), (e: unknown) => setAgainError(COULDNT()(SAY().usePicture, (e as Error).message)));
  };
  useEffect(() => (readOnly ? undefined : onPictureAgain((p) => takePicture.current(p))), [readOnly]);

  /** He is about to write or speak here: "answer at once" may get ready. */
  const warm = () => { if (managerId && !readOnly && !blocks) warmAtOnce(managerId); };
  const dictating = usePlainMicBusy();
  const { phase: note } = useRecorder();
  const speaking = dictating || note === "starting" || note === "recording";
  useEffect(() => { if (speaking) warm(); }, [speaking]);

  // A narrower box wraps the same text into more lines. The width alone: setting the height must not count it again.
  const [textWidth, setTextWidth] = useState(0);
  useEffect(() => (ref.current ? watchWidth(ref.current, setTextWidth) : undefined), []);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT_PX)}px`;
  }, [text, live, textWidth]);
  useEffect(() => onDraft?.(composed), [composed]);
  // Effects run again when a hidden page shows: a fill already applied must not overwrite what he typed since.
  const filled = useRef<number>(undefined);
  useEffect(() => {
    if (!fill || fill.n === filled.current) return;
    filled.current = fill.n;
    const next = splitPasted(fill.text);
    setText((cur) => (fill.prefix && !next.words ? cur : withFill(cur, { ...fill, text: next.words })));
    // Put in front, its cards go before those here; a fill without cards leaves these alone, as it leaves the files.
    if (next.pasted.length) pasted.set(fill.prefix ? [...next.pasted, ...pasted.texts] : next.pasted);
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
    const does = escapeDoes({ list: accepting || lists.open, working, waiting });
    if (does === "close-list") { lists.close(); if (accepting) { setAccepting(false); focusComposer(); } }
    else if (does === "stop") { onStop(); focusComposer(); }
    return does === "close-list";
  };
  useEffect(() => onFreeEscape(() => onEsc.current()), []);
  /** What the box's own page-wide keys do now (lib/composer.keys.ts). */
  const onBoxKey = useRef<(id: BoxAction) => (() => void) | undefined>(() => undefined);
  onBoxKey.current = (id) => {
    if (readOnly || blockedReason) return undefined;
    if (id === "attach") return () => file.current?.click();
    if (id === "question") return allowQuestion ? () => chooseQuestion(!question) : undefined;
    return () => { const el = ref.current; if (!el) return; el.focus(); el.setSelectionRange(el.value.length, el.value.length); };
  };
  useEffect(() => offerBox({ root: () => wrap.current, act: (id) => onBoxKey.current(id) }), []);
  useKeyLabel("attach"); // draws the menu again when the key changes, for `aria-keyshortcuts`
  const screen = useScreenMode(managerId ?? "");
  const [screenAsked, setScreenAsked] = useState(false);
  const toggleScreen = () => {
    setScreenAsked(true);
    loadScreenChip().then((m) => m.switchScreen(managerId!, !screen)).catch((e: Error) => console.warn(`turn On screen ${screen ? "off" : "on"} for ${managerId}: ${e.message}`));
  };

  const sent = withMentions(text, mentions.items);
  /** The words as they go: a side question takes no pictures, so their marks stay behind too. */
  const goes = (standing ? withoutMarks(sent) : sent).trim();
  const [filing, setFiling] = useState<"no" | "busy" | { error: string }>("no");
  useEffect(() => setFiling((f) => (typeof f === "object" ? "no" : f)), [pasted.cards]);
  const root = readOnly ? undefined : attach.rootId;
  // With a project folder, cards over the limit go as files when sent: only the words alone can be too long then.
  const excess = standing ? Math.max(0, withPasted(goes, pasted.texts).length - ASK_MAX) : charsOver(root ? sent : withPasted(sent, pasted.texts), MESSAGE_MAX);
  const tooLong = excess > 0;
  /** The text becomes a file of the project; until that is saved it stays in the box. */
  const makeFile = () => {
    const long = text.trimEnd();
    setFiling("busy");
    textToFile(long, root!).then(
      (mention) => { setText((cur) => withTextFile(cur, long, mention) ?? cur); setFiling("no"); focusComposer(); },
      (e: unknown) => setFiling({ error: COULDNT()(SAY().makeFileWhat, (e as Error).message) }),
    );
  };
  const t = SAY();
  /** What in the box itself keeps it from going. */
  const why = tooLong ? t.tooLong(excess) : attach.failed ? t.failedUpload : attach.uploading ? t.uploading : filing === "busy" ? t.making : null;
  /** He pressed Ctrl/Cmd+S while the box could not be saved: the reason shows for as long as it lasts. */
  const [askedSave, setAskedSave] = useState(false);
  useEffect(() => { if (why === null) setAskedSave(false); }, [why]);
  const holds = composed.trim() !== "" || attach.items.length > 0 || mentions.items.length > 0;
  /** He pressed Enter while Send was off. */
  const [tried, setTried] = useState(false);
  const notice = tooLong ? [typeof filing === "object" ? filing.error : "", t.tooLong(excess)].filter(Boolean).join(" ")
    : (typeof filing === "object" ? filing.error : "") || attach.notice || mentions.notice || againError || (askedSave ? why : null) || (holds || tried || !isSignInFirst(blockedReason) ? blockedReason : null) || (attach.failed ? t.failedUpload : null) || (standing && attach.items.length ? why : null);
  const stay = !notice && standing && attach.items.length > 0;
  const canSend = !starting && !blockedReason && why === null && (goes !== "" || pasted.cards.length > 0 || (!standing && attach.items.some((a) => a.status === "done")));
  const commands = useCommands({ draftKey, sendAway: (words) => (overLimit(words) ? Promise.resolve(false) : deliver(words, { away: true })), empty: () => { setText(""); pasted.set([]); attach.clear(); mentions.clear(); }, text, setText, meta, can, readOnly, canSend, blocked: blockedReason, why, send: () => submit(), managerId, onAside, onNewChat, openPicker: (picker) => openPicker(wrap.current, picker), showList: () => typeSign("/") });
  /** A side question is words only, and short: it reads the chat, not files. */
  const canAside = !!onAside && !standing && canSend && !attach.items.length && !text.trim().startsWith("/") && withPasted(sent, pasted.texts).trim() !== "" && withPasted(sent, pasted.texts).trim().length <= ASIDE_MAX;
  const askAside = (ask: (words: string) => void) => { ask(withPasted(goes, pasted.texts)); setText(""); pasted.set([]); mentions.clear(); focusComposer(); };
  const ideas = useIdeaBox(draftKey, attach.rootId ?? "", {
    read: () => {
      const done = attach.items.filter((a) => a.status === "done");
      const saved = withPasted(textWithFiles(sent, done), pasted.texts);
      return { text: saved, images: done.filter((a) => a.image && a.id).map(stagedImage), sig: JSON.stringify([composed, saved, attach.items.map((a) => a.key)]), holds, why };
    },
    replace: (next, images) => { const back = splitPasted(next); setText(back.words); pasted.set(back.pasted); attach.clear(); attach.restore(images); mentions.clear(); },
  });
  /** This drawing of the box was sent: a second press before the next one has nothing left to send. */
  const gone = useRef(false);
  /** False: nothing was done with it, it stays in the box. */
  const submit = (now = false): boolean => {
    if (gone.current) return false;
    const ran = commands.take();
    if (ran !== null) return ran;
    if (!canSend) { setTried(true); return false; }
    if (commands.asks()) return false;
    if (!own && showsAcceptAll(text, attach.items.length + mentions.items.length + pasted.cards.length > 0, getNeeds().view, managerId)) { setAccepting(true); return true; }
    if (standing) { gone.current = true; askAside(standing); return true; }
    if (overLimit(text)) sendFiled(now);
    else void deliver(text, { now });
    return true;
  };
  /** The message as it goes: his words with the files and mentions named in them, then the cards. */
  const outgoing = (words: string, cards: readonly PastedCard[]): string =>
    withPasted(textWithFiles(withMentions(words, mentions.items), attach.items.filter((a) => a.status === "done")), cards.map((c) => c.text));
  const overLimit = (words: string): boolean => pasted.cards.length > 0 && charsOver(outgoing(words, pasted.cards), MESSAGE_MAX) > 0;
  const named = (words: string, saved: readonly string[]): string => [words.trimEnd(), ...saved].filter(Boolean).join("\n");
  /** The box as last drawn: he may go on typing, or leave, while the files are saved. */
  const latest = useRef<(filed: readonly PastedCard[], saved: readonly string[], now: boolean) => void>(() => {});
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  latest.current = (filed, saved, now) => {
    setFiling("no");
    // A card he changed or removed meanwhile is not what was saved: all stays for him to send again.
    if (!filed.every((f) => pasted.cards.some((c) => c.key === f.key && c.text === f.text))) { gone.current = false; setFiling({ error: t.pastedChanged }); return; }
    const words = named(text, saved);
    const cards = pasted.cards.filter((c) => !filed.some((f) => f.key === c.key));
    const over = charsOver(outgoing(words, cards), MESSAGE_MAX);
    if (over) { gone.current = false; setFiling({ error: t.tooLong(over) }); return; }
    void deliver(words, { now, away: !mounted.current, cards });
  };
  /** Too long with its cards: the largest become files of the project first. One that cannot be saved sends nothing. */
  const sendFiled = (now: boolean) => {
    gone.current = true;
    setFiling("busy");
    fileLargest(pasted.cards, (saved, left) => charsOver(outgoing(named(text, saved), left), MESSAGE_MAX) > 0, (long) => textToFile(long, root!)).then(
      ({ filed, mentions: saved }) => latest.current(filed, saved, now),
      (e: unknown) => { gone.current = false; setFiling({ error: COULDNT()(t.makeFileWhat, (e as Error).message) }); },
    );
  };
  /** Sends `words` with all that is attached and empties the box. `away`: he left the box meanwhile. Resolves whether it was taken. */
  const deliver = (words: string, { now = false, away = false, cards = pasted.cards }): Promise<boolean> => {
    gone.current = true;
    setAccepting(false);
    const done = attach.items.filter((a) => a.status === "done");
    const discussed = ideas.sent();
    // A box drawn anew for the same chat may hold other words by then: their draft is not this one's to drop.
    const taken = () => { if (!away || !draftKey || loadDraft(draftKey)?.text === composed) draft.sent(); };
    const result = (now && onSendNow ? onSendNow : onSend)(outgoing(words, cards), done.filter((a) => a.image && a.id).map(stagedImage), allowQuestion && question, dictated, () => { taken(); discussed(true); });
    setQuestion(false);
    draft.hold();
    setText("");
    pasted.set([]);
    attach.clear();
    mentions.clear();
    // The saved draft goes only once the send was accepted; a failed (or rejected) send keeps it for the next visit.
    return Promise.resolve(result).then((ok) => { if (ok !== false) taken(); discussed(ok); return ok !== false; }, () => { discussed(false); return false; });
  };
  useLayoutEffect(() => outside?.onState({ holds, why }), [holds, why]);
  useLayoutEffect(() => {
    gone.current = false;
    if (!outside) return;
    outside.send.current = () => submit();
    return () => { outside.send.current = null; };
  });
  const typeSign = (sign: string) => {
    setText((cur) => withSign(cur, sign) ?? cur);
    lists.typed();
    requestAnimationFrame(() => { const el = ref.current; if (!el) return; el.focus(); el.setSelectionRange(el.value.length, el.value.length); });
  };
  /** The card's text goes in at the cursor, and the card goes. */
  const putCard = (key: number) => {
    const long = pasted.cards.find((c) => c.key === key)?.text;
    const el = ref.current;
    if (long === undefined || !el) return;
    const at = Math.min(el.selectionStart ?? text.length, text.length);
    const end = Math.max(at, Math.min(el.selectionEnd ?? at, text.length));
    setText(`${text.slice(0, at)}${long}${text.slice(end)}`);
    pasted.remove(key);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(at + long.length, at + long.length); });
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "s") { e.preventDefault(); if (!readOnly) { setAskedSave(why !== null); ideas.save(); } return; }
    if (lists.onKey(e)) return;
    if (e.key !== "Enter" || e.shiftKey || isTouch()) return;
    e.preventDefault();
    submit(working && (e.metaKey || e.ctrlKey));
  };

  return (
    <div ref={wrap} className="group/wrap @container/box relative flex min-h-0 flex-col *:shrink-0">
      {dragged.over && (
        <div role="presentation" className={`${dragged.aside ? "opacity-0" : ""} fixed inset-0 ${Z.toast} flex items-center justify-center bg-background/80 backdrop-blur-sm`}>
          <p className="rounded-2xl border-2 border-dashed border-ring bg-card px-8 py-6 text-lg font-medium">{t.drop}</p>
        </div>
      )}
      <MentionDropZone {...drag} />
      {lists.node}
      {/* Always there, so a turned phone does not draw the box anew. */}
      <div className={short ? SHARED_ROW : "contents"}>
        <IdeasStrip box={ideas} readOnly={readOnly} />
        {beside}
      </div>
      {above}
      <NoteSlot onElement={setNoteSlot} />
      <div className={`group/composer flex flex-col rounded-2xl border bg-card shadow-sm transition-shadow focus-within:border-ring/60 focus-within:shadow-md motion-reduce:transition-none ${drag.over ? "border-ring ring-2 ring-ring/40" : ""}`}>
        <MentionChips items={mentions.items} onRemove={mentions.remove} onEmpty={focusComposer} />
        <AttachmentChips items={attach.items} cards={pasted.cards} onEditCard={pasted.edit} onPutCard={putCard} onRemoveCard={(key) => { pasted.remove(key); focusComposer(); }} onRemove={marks.remove} onInsert={marks.insert} onDraw={attach.redraw} onUndoDraw={attach.undoDraw} />
        {/* A quick question leaves the draft and the attachments in the box, and is filed as a question, not as a new request. */}
        {managerId && <HeldRow managerId={managerId} />}
        {managerId && (screen || screenAsked) && <ScreenChip managerId={managerId} onLeft={focusComposer} />}
        {managerId && <QuickRow managerId={managerId} name={name} />}
        {managerId && <PointingChip chat={managerId} onRemoved={focusComposer} onAsk={starting || (blocks && !quickAside) || readOnly ? undefined : (q) => { if (quickAside) quickAside(q); else void onSend(q, [], true); focusComposer(); }} />}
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
          aria-label={standing ? t.askThis : placeholder}
          aria-autocomplete="list"
          {...lists.aria}
          placeholder={standing ? t.askThis : placeholder}
          enterKeyHint="enter"
          onChange={(e) => { const t = typedOf(e.target.value, text, live); if (!text && t.text) warm(); setText(t.text); if (!t.keepLive) setLive(""); lists.typed(); commands.typed(); setAccepting(false); setAgainError(null); }}
          onKeyDown={onKey}
          onPaste={marks.onPaste}
          onFocus={marks.onFocus}
          onCompositionStart={marks.onCompositionStart}
          onCompositionEnd={marks.onCompositionEnd}
          className={`${short ? "max-h-24" : "max-h-[200px]"} min-h-11 w-full resize-none bg-transparent px-4 pt-3 pb-1 text-base outline-hidden placeholder:text-muted-foreground sm:text-sm ${live ? "text-muted-foreground" : ""}`}
        />
        {/* One row or two, never a wrapped one (the cells below say where each group goes): from 64rem of box one row;
            narrower, the options and the text actions sit above the buttons, which stand on one bottom line under 26rem.
            From 22rem to 26rem the switch stands inside the options' own line, so it widens no button column (a second copy, one shown).
            Under 22rem options, switch and buttons each have a row; a short window has no height for that and keeps the switch in the line. */}
        <div data-composer-bar="" className="grid grid-cols-[auto_minmax(0,1fr)_minmax(0,auto)_auto_auto] items-center gap-x-1 gap-y-1 pt-1 pr-2 pb-2 pl-2 @max-[22rem]/box:gap-x-0 @[26rem]/box:gap-x-3 @[26rem]/box:pr-4">
          {/* Under 26rem the text actions take a line above the options: the buttons below do not move when it comes. */}
          <div className="col-span-5 col-start-1 row-start-1 flex min-w-0 items-center gap-2 @max-[26rem]/box:flex-col-reverse @max-[26rem]/box:items-stretch @max-[26rem]/box:gap-1 @[64rem]/box:col-span-1 @[64rem]/box:col-start-2">
            <div className="flex min-w-0 flex-1 items-center gap-1 @max-[26rem]/box:flex-none">
              {options}
              {allowQuestion && <div className={"ml-auto flex-none @[26rem]/box:hidden" + (short ? "" : " @max-[22rem]/box:hidden")}><AskSwitch question={question} onChange={chooseQuestion} /></div>}
            </div>
            <div className="flex flex-none items-center justify-end gap-1 empty:hidden">
              {working && canAside && (
                <Tooltip side="top" content={t.asideTip}>
                  <button type="button" onClick={() => askAside(onAside!)} className={TEXT_ACT}>{t.aside}</button>
                </Tooltip>
              )}
              {holds && !readOnly && <SaveLater disabled={ideas.busy || why !== null} onSave={ideas.save} className={`${TEXT_ACT} @[64rem]/box:hidden`} />}
              {working && canSend && onSendNow && !standing && (
                <Tooltip side="top" content={t.nowTip}>
                  <button type="button" onClick={() => submit(true)} className={TEXT_ACT}>{t.now}</button>
                </Tooltip>
              )}
            </div>
          </div>
          <div className="col-start-1 row-start-2 flex items-center gap-0.5 [&_[role=alert]]:max-w-40 @max-[26rem]/box:self-end @max-[22rem]/box:row-start-3 @[64rem]/box:row-start-1">
            <input ref={file} type="file" multiple hidden onChange={(e) => { marks.add([...(e.target.files ?? [])]); e.target.value = ""; }} />
            <Popover label={t.add} trigger={(p) => (
              <Tooltip side="top" content={t.addFiles}>
                <button type="button" aria-haspopup="menu" aria-label={t.addFiles}{...p} className={`${ICON} rounded-md aria-expanded:bg-accent`}><Plus aria-hidden className="size-4" /></button>
              </Tooltip>
            )}>
              <div role="menu" aria-label={t.add} className="py-1">
                <button type="button" role="menuitem" aria-label={t.upload} aria-keyshortcuts={ariaKeys("attach")} className={MENU_ITEM} onClick={(e) => closeMenu(e, () => file.current?.click())}><Paperclip aria-hidden className="size-4 text-muted-foreground" />{t.upload}<span className="ml-auto pl-3 text-xs"><KeyHint id="attach" /></span></button>
                {onBrowse && <button type="button" role="menuitem" className={MENU_ITEM} onClick={(e) => closeMenu(e, onBrowse)}><FolderSearch aria-hidden className="size-4 text-muted-foreground" />{t.mention}</button>}
                {managerId && !readOnly && <button type="button" role="menuitemcheckbox" aria-checked={!!screen} aria-label={t.onScreen} className={MENU_ITEM} onClick={(e) => closeMenu(e, toggleScreen)}><MousePointer2 aria-hidden className="size-4 text-muted-foreground" />{t.onScreen}{screen ? <Check aria-hidden className="ml-auto size-4" /> : <span aria-hidden className="ml-auto pl-3 text-xs text-muted-foreground">{t.onScreenHint}</span>}</button>}
                <div role="separator" className="my-1 h-px bg-border" />
                {SIGNS.map((s) => <ComposerEntry key={s.sign} icon={s.icon} name={t.signs[s.sign]}state={s.example} disabled={withSign(text, s.sign) === null} onSelect={() => typeSign(s.sign)} />)}
              </div>
            </Popover>
            <ScreenshotButton onImage={(f) => marks.add([f])} className={`${ICON} rounded-md`} />
          </div>
          {/* Under 22rem a running conversation's label goes above the voice buttons instead of over the camera. */}
          <div className="col-start-3 row-start-2 flex min-w-0 items-center justify-end @max-[26rem]/box:col-end-5 @max-[26rem]/box:self-end @max-[22rem]/box:row-start-3 @max-[22rem]/box:[&>span]:flex-wrap @[64rem]/box:row-start-1">
            <NoteSlotContext.Provider value={noteSlot}>
              <VoiceButton managerId={managerId} canConverse={!!managerId && !blockedReason} canSwitch={!readOnly} working={working} send={(t, spoken = true) => { if (spoken === "called") return onSend(t, [], false, spoken); if (standing) { const said = withoutMarks(t).trim(); return said ? standing(said) : undefined; } setQuestion(false); return onSend(t, [], allowQuestion && question, spoken); }} onLive={setLive}
                onText={(t) => { setText((cur) => appendTranscript(cur, t)); setDictated(true); requestAnimationFrame(() => { const el = ref.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }); }} />
            </NoteSlotContext.Provider>
          </div>
          {allowQuestion && (
            <div className={"col-span-2 col-start-4 row-start-1 flex justify-end self-end @max-[22rem]/box:col-span-5 @max-[22rem]/box:col-start-1 @max-[22rem]/box:row-start-2 @[26rem]/box:self-center @[26rem]/box:col-span-1 @[26rem]/box:col-start-4 @[26rem]/box:row-start-2 @[64rem]/box:row-start-1" + (short ? " @max-[26rem]/box:hidden" : " @[22rem]/box:@max-[26rem]/box:hidden")}>
              <AskSwitch question={question} onChange={chooseQuestion} />
            </div>
          )}
          <div className="col-start-5 row-start-2 flex items-center justify-end gap-1 @max-[26rem]/box:self-end @max-[22rem]/box:row-start-3 @[64rem]/box:row-start-1">
            {holds && !readOnly && <SaveLater disabled={ideas.busy || why !== null} onSave={ideas.save} className={`${TEXT_ACT} hidden! @[64rem]/box:inline-flex!`} />}
            {working && (
              <Tooltip side="top" content={waiting ? t.stop : t.stopEsc}>
                <button type="button" aria-label={t.stop}onClick={() => { onStop(); focusComposer(); }} className={`${SEND} bg-foreground text-background hover:bg-foreground/85`}>
                  <Square aria-hidden className="size-3 fill-current" />
                </button>
              </Tooltip>
            )}
            <button type="button" aria-label={t.send}disabled={!canSend && !commands.own} onClick={() => submit()} className={`${SEND} bg-primary text-primary-foreground hover:bg-primary/90 disabled:bg-muted disabled:text-muted-foreground disabled:hover:bg-muted`}>
              <ArrowUp aria-hidden className="size-4" />
            </button>
          </div>
        </div>
      </div>
      {!notice && !stay && !commands.note && <p aria-hidden className="pointer-events-none absolute right-3 -bottom-5 hidden text-[11px] text-fg-subtle opacity-0 transition-opacity group-focus-within/wrap:opacity-100 motion-reduce:transition-none [@media(pointer:fine)_and_(min-width:640px)]:block">
        <kbd className="font-sans">Enter</kbd> {t.toSend} · {working && <><kbd className="font-sans">{t.ctrlEnter}</kbd> {t.sendsNow} · </>}<kbd className="font-sans">{t.shiftEnter}</kbd> {t.newLine}
      </p>}
      {/* Always there: a screen reader only reads what is put into a line it knows. */}
      <p role="status" className="px-2 text-xs text-muted-foreground not-empty:mt-1.5">{commands.note && commands.note.tone !== "no" ? commands.note.say : draft.unkept && t.unkept}</p>
      {commands.note?.tone === "no" && <p role="alert" className="mt-1.5 px-2 text-xs text-tone-danger-fg">{commands.note.say}</p>}
      {!notice && !stay && filing === "busy" && <p role="status" className="mt-1.5 px-2 text-xs text-muted-foreground">{t.making}</p>}
      {(notice || stay) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 px-2 text-xs">
          {stay ? <p role="status" className="text-muted-foreground">{t.filesStay}</p> : <p role="alert" className="text-tone-danger-fg">{notice}</p>}
          {tooLong && root && !standing && <Button type="button" size="xs" variant="outline" busy={filing === "busy" && "write"} disabled={filing === "busy"} onClick={makeFile}>{filing === "busy" ? t.making : t.make}</Button>}
        </div>
      )}
    </div>
  );
}
