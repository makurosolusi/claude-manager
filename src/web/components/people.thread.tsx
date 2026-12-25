import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import { ArrowDown, ArrowLeft, Copy, Download, FileDown, Lock, Reply, RotateCw, Trash2 } from "lucide-react";
import type { ChatPatch, QuoteView } from "../../people/people.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { bubbleElement, JoinedRow, PeopleBubble, type BubbleActs } from "@/components/people.bubble.tsx";
import { PeopleComposer } from "@/components/people.composer.tsx";
import { saveAs, saveFile } from "@/components/people.file.tsx";
import { PeopleHeader } from "@/components/people.header.tsx";
import { PeopleHidden } from "@/components/people.list.tsx";
import { AnchoredMenu, Notice, type MenuAction } from "@/components/people.menu.tsx";
import { PeoplePreview, usePicked } from "@/components/people.preview.tsx";
import { Button } from "@/components/ui/button.tsx";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { cn } from "@/lib/cn.ts";
import { copyText } from "@/lib/copy.text.ts";
import { COULDNT } from "@/lib/error.copy.ts";
import { PEOPLE_SAY } from "@/lib/people.say.ts";
import { useNow } from "@/lib/now.ts";
import { setBlocked } from "@/lib/peers.client.ts";
import { useAboveKeyboard, useChatScroll } from "@/lib/people.scroll.ts";
import type { PeopleStore } from "@/lib/people.store.ts";
import { chatDays, rowKey, type ShownMessage } from "@/lib/people.text.ts";
import { usePeopleChat } from "@/lib/people.use.ts";
import { canOpen, chatName, closedLine, exportName, exportText, noFiles, offlineLine, readyLine, troubleText, unreadLine } from "@/lib/people.words.ts";
import type { BoxRect } from "@/lib/tooltip.place.ts";
import { whyFailed } from "@/lib/workspace.files.ts";

const FLASH_MS = 1_500;
const NO_MESSAGES: readonly ShownMessage[] = [];

export interface MenuFor { canReply: boolean; canReach: boolean; onReply: () => void; onCopy: () => void; onDownload: () => void; onRetry: () => void; onDelete: (both: boolean) => void }
/** What can be done with a message: only what works for it. */
export function messageActions(m: ShownMessage, f: MenuFor): MenuAction[] {
  const words = m.kind === "msg";
  const t = PEOPLE_SAY();
  return [
    ...(m.state === "failed" ? [{ label: t.tryAgain, icon: RotateCw, onClick: f.onRetry }] : []),
    ...(words && !m.local && f.canReply ? [{ label: t.reply, icon: Reply, onClick: f.onReply }] : []),
    ...(words && m.text ? [{ label: t.copy, icon: Copy, onClick: f.onCopy }] : []),
    ...(words && !m.local && m.file && canOpen(m.file, m.mine) ? [{ label: t.download, icon: Download, onClick: f.onDownload }] : []),
    { label: t.deleteHere, icon: Trash2, danger: true, onClick: () => f.onDelete(false) },
    ...(words && m.mine && !m.local && f.canReach ? [{ label: t.deleteForBoth, icon: Trash2, danger: true, onClick: () => f.onDelete(true) }] : []),
  ];
}

function useDrop(on: boolean, onFiles: (files: File[]) => void, onProblem: (text: string) => void) {
  const [over, setOver] = useState(false);
  const holdsFiles = (e: DragEvent) => on && [...e.dataTransfer.types].includes("Files");
  return {
    over,
    props: {
      onDragOver: (e: DragEvent) => { if (holdsFiles(e)) { e.preventDefault(); setOver(true); } },
      onDragLeave: (e: DragEvent) => { if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setOver(false); },
      onDrop: (e: DragEvent) => {
        if (!holdsFiles(e)) return;
        e.preventDefault();
        setOver(false);
        const folder = [...e.dataTransfer.items].some((i) => i.webkitGetAsEntry?.()?.isDirectory);
        if (folder) onProblem(PEOPLE_SAY().folder); else onFiles([...e.dataTransfer.files]);
      },
    },
  };
}

export interface PeopleThreadProps {
  device: string;
  /** Back to the list. */
  onBack?: () => void;
  /** Class of the back arrow, to hide it where the list stands beside. */
  backClass?: string;
  store?: PeopleStore;
}

function Thread({ device, onBack, backClass, store }: PeopleThreadProps) {
  const { thread, chats, trouble, store: people } = usePeopleChat(device, store);
  const now = useNow();
  const [section, setSection] = useState<HTMLElement | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const asFile = useRef(false);
  const files = usePicked();
  const [reply, setReply] = useState<ShownMessage | null>(null);
  const [menu, setMenu] = useState<{ m: ShownMessage; anchor: BoxRect } | null>(null);
  const [deleting, setDeleting] = useState<{ m: ShownMessage; both: boolean } | null>(null);
  const [blocking, setBlocking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [goal, setGoal] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [stop, setStop] = useState<string | null>(null);
  useAboveKeyboard(section);

  const messages = thread?.messages ?? NO_MESSAGES;
  const chat = thread?.chat ?? chats?.find((c) => c.device === device) ?? null;
  const t = PEOPLE_SAY();
  const name = chat ? chatName(chat) : t.them;
  const onOlder = useCallback(() => void people.older(device), [people, device]);
  const onSeen = useCallback((seq: number) => void people.read(device, seq), [people, device]);
  const loaded = thread?.loaded ?? false;
  const scroll = useChatScroll({ messages, loaded, firstUnread: thread?.firstUnread ?? null, more: thread?.more ?? false, older: thread?.older ?? false, onOlder, onSeen });
  const drop = useDrop(!!chat && chat.link === "linked" && !noFiles(chat, name), files.add, setError);

  const attempt = useCallback((what: string, job: () => Promise<unknown>) => { setError(null); job().catch((e: unknown) => setError(COULDNT()(what, whyFailed(e)))); }, []);
  const acts = useMemo((): BubbleActs => ({
    menu: (m, el) => { const { left, right, top, bottom } = (el.closest("[data-bubble]") ?? el.querySelector("[data-bubble]") ?? el).getBoundingClientRect(); const near = el.tagName === "BUTTON" ? el.getBoundingClientRect() : { left, right, top, bottom }; setMenu({ m, anchor: near }); },
    jump: (q: QuoteView) => attempt(PEOPLE_SAY().findIt, async () => {
      if (!(await people.reach(device, (m) => m.id === q.id && m.mine === q.mine))) throw new Error(PEOPLE_SAY().goneMessage);
      setGoal(rowKey(q));
    }),
    retry: (m) => attempt(PEOPLE_SAY().sendIt, () => people.retry(device, m)),
    file: people.file,
  }), [people, device, attempt]);

  // The message may only just have loaded, so the jump waits for its row.
  useEffect(() => {
    if (!goal || !scroll.show(bubbleElement(goal))) return;
    setGoal(null);
    setFlash(goal);
    const t = setTimeout(() => setFlash(null), FLASH_MS);
    return () => clearTimeout(t);
  }, [goal, messages]);

  const newest = messages.at(-1);
  const today = new Date(now).toDateString();
  const lineSeq = scroll.line?.seq ?? null;
  const days = useMemo(() => chatDays(messages, now, lineSeq), [messages, today, lineSeq]);

  if (trouble?.kind === "privacy" || thread?.trouble?.kind === "privacy") return <section aria-label={t.conversation} data-drive="private" className="flex h-full min-h-0 flex-col">{onBack && <div className="p-2"><IconButton label={t.allChats}onClick={onBack} className={backClass}><ArrowLeft aria-hidden className="size-5" /></IconButton></div>}<PeopleHidden /></section>;
  if (!chat) {
    return (
      <section aria-label={t.conversation} data-drive="private" className="flex h-full min-h-0 flex-col items-start gap-2 p-3 text-sm">
        {onBack && <IconButton label={t.allChats} onClick={onBack} className={backClass}><ArrowLeft aria-hidden className="size-5" /></IconButton>}
        <p role="status" className="text-muted-foreground">{thread?.trouble ? troubleText(thread.trouble) : t.loading}</p>
      </section>
    );
  }

  const closed = closedLine(chat, name);
  // Who joined with the owner's code is known to be there, before their first message too.
  const heard = chat.lastSeen !== null || messages.some((m) => m.kind === "joined");
  const waits = closed ? null : readyLine(chat.ready, name, { heard, online: chat.online }) ?? offlineLine(chat, name, newest);
  const wrong = thread?.trouble ?? trouble;
  const block = (on: boolean) => attempt(on ? t.blockThem : t.unblockThem,async () => { await setBlocked(device, on); await people.changed(); });
  /** Say hello and Block stay until the owner wrote something. */
  const fresh = !closed && !messages.some((m) => m.mine);
  const send = (items: Parameters<PeopleStore["send"]>[1]) => {
    setError(null);
    people.send(device, items.map((x, i) => (i === 0 ? { ...x, re: reply } : x)));
    setReply(null);
  };
  const pick = (kind: "picture" | "file") => {
    const input = picker.current!;
    asFile.current = kind === "file";
    input.accept = kind === "picture" ? "image/*" : "";
    input.click();
  };
  const onPatch = (what: string, patch: ChatPatch) => attempt(what, () => people.patch(device, patch));
  const closeMenu = () => { const key = menu && rowKey(menu.m); setMenu(null); if (key) bubbleElement(key)?.focus({ preventScroll: true }); };
  const actionsFor = (m: ShownMessage): MenuAction[] => messageActions(m, {
    canReply: !closed, canReach: !closed, onReply: () => setReply(m), onCopy: () => attempt(t.copyIt, () => copyText(m.text)), onDownload: () => attempt(t.downloadIt,() => saveFile(people.file, m.file!)),
    onRetry: () => acts.retry(m), onDelete: (both) => setDeleting({ m, both }),
  });

  /** Arrow keys walk through the messages, Enter opens the menu of one. */
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    const row = target.closest<HTMLElement>("[data-people-msg]");
    if (target !== row && target !== e.currentTarget) return;
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-people-msg]")];
    const at = row ? rows.indexOf(row) : rows.length;
    const next = e.key === "ArrowUp" ? Math.max(0, at - 1) : e.key === "ArrowDown" ? Math.min(rows.length - 1, at + 1) : e.key === "End" ? rows.length - 1 : e.key === "Home" ? 0 : null;
    if (next !== null && rows[next]) { e.preventDefault(); rows[next].focus(); return; }
    const m = row && messages.find((x) => rowKey(x) === row.dataset.peopleMsg);
    if (m && (e.key === "Enter" || e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey))) { e.preventDefault(); acts.menu(m, row); }
  };
  const stopKey = messages.some((m) => rowKey(m) === stop) ? stop : newest && rowKey(newest);

  return (
    <section ref={setSection}aria-label={t.chatWith(name)} data-drive="private" {...drop.props} className="relative flex h-full min-h-0 min-w-0 flex-col bg-background">
      <PeopleHeader chat={chat} now={now} onBack={onBack} backClass={backClass} onPatch={onPatch}
        onExport={() => attempt(t.exportChatIt, async () => saveAs(new Blob([exportText(name, await people.all(device), Date.now())]), exportName(name)))}
        onDelete={() => attempt(t.deleteChatIt, () => people.removeChat(device))} />
      {wrong && <Notice tone={wrong.kind === "offline" ? "warning" : "danger"}>{troubleText(wrong)}</Notice>}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div ref={scroll.box} onScroll={scroll.onScroll} onKeyDown={onKeyDown} onFocus={(e) => { const row = (e.target as HTMLElement).dataset.peopleMsg; if (row) setStop(row); }}
          role="log" aria-live="off" aria-busy={!loaded} aria-label={t.log(name)} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain bg-muted/50 [overflow-anchor:none]">
          <div ref={scroll.inner} className="mx-auto flex min-h-full max-w-4xl flex-col justify-end pb-3">
            {thread?.more ? <p className="flex h-10 items-center justify-center text-xs text-muted-foreground">{t.older}</p>
              : loaded && <p className="mx-auto mt-4 mb-1 flex max-w-[90%] items-center gap-1.5 rounded-lg bg-background px-3 py-1.5 text-center text-xs text-muted-foreground shadow-xs"><Lock aria-hidden className="size-3 shrink-0" />{t.onlyYou(name)}</p>}
            {!loaded && !wrong && <p role="status" className="py-6 text-center text-sm text-muted-foreground">{t.loading}</p>}
            {days.map((day) => (
              <section key={day.key} aria-label={day.label} className="flex flex-col">
                <h3 className="pointer-events-none sticky top-2 z-(--z-raised) mx-auto mt-3 mb-1 rounded-lg border bg-popover px-3 py-1 text-xs text-muted-foreground shadow-xs">{day.label}</h3>
                <ul className="flex flex-col">
                  {day.rows.flatMap(({ msg: { id, msg }, tight, tail }) => [
                    msg.seq === lineSeq && <li key="unread" className="my-2 bg-background/70 py-1.5 text-center text-xs font-medium text-foreground">{unreadLine(scroll.line!.count)}</li>,
                    msg.kind === "joined" ?<JoinedRow key={id} message={msg} name={name} stop={stopKey === id} onHello={fresh ? () => section?.querySelector("textarea")?.focus() : undefined} onBlock={fresh ? () => setBlocking(true) : undefined} />
                      : <PeopleBubble key={id} message={msg} name={name} tight={tight} tail={tail} flash={flash === id} stop={stopKey === id} acts={acts} />,
                    msg.late && <li key={`${id}-late`} className="px-3 pt-0.5 text-xs text-muted-foreground">{t.late}</li>,
                  ])}
                </ul>
              </section>
            ))}
          </div>
        </div>
        {!scroll.atBottom && (
          <button type="button" onClick={() => scroll.toBottom(true)} aria-label={scroll.unseen ? t.newestN(scroll.unseen) : t.newest}
            className="focus-ring absolute right-4 bottom-3 flex h-10 min-w-10 items-center justify-center gap-1.5 rounded-full border bg-popover px-2.5 text-sm font-medium shadow-overlay hover:bg-accent pointer-coarse:h-11 pointer-coarse:min-w-11">
            <ArrowDown aria-hidden className="size-4" />{scroll.unseen > 0 && <span className="pr-1 tabular-nums">{t.nNew(scroll.unseen)}</span>}
          </button>
        )}
        <p role="status" className="sr-only">{newest && !newest.mine && scroll.atBottom ? newest.kind === "joined" ? t.joined(name) : `${name}: ${newest.text.slice(0, 200) || newest.file?.name || ""}` : ""}</p>
      </div>
      {error && <Notice tone="danger" role="alert">{error}</Notice>}
      {waits && <Notice tone={chat.ready === "waiting" || chat.ready === "ready" ? "neutral" : "warning"}>{waits}</Notice>}
      {closed ? (
        <div className="flex flex-wrap items-center justify-center gap-x-2 border-t bg-muted pb-[env(safe-area-inset-bottom)]">
          <Notice>{closed}</Notice>
          {chat.link === "blocked" && <Button type="button" size="sm" variant="outline" className="my-1.5" onClick={() => block(false)}>{t.unblock}</Button>}
        </div>
      ) : (
        <PeopleComposer device={device} name={name} reply={reply} onCancelReply={() => setReply(null)} onSend={(text) => send([{ text }])} onFiles={(f) => files.add(f)} onPick={pick} noFiles={noFiles(chat, name)} />
      )}
      <input ref={picker} type="file" multiple hidden aria-label={t.chooseFiles} onChange={(e) => { files.add([...(e.target.files ?? [])], asFile.current); e.target.value = ""; }} />
      {files.items.length > 0 && !closed && <PeoplePreview items={files.items} name={name} onCaption={files.caption} onRemove={files.remove} onAdd={() => pick(asFile.current ? "file" : "picture")} onCancel={files.cancel} onSend={() => send(files.take())} />}
      {drop.over && <div aria-hidden className={cn("pointer-events-none absolute inset-2 z-(--z-sticky) flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-brand bg-background/90 text-sm font-medium")}><FileDown className="size-8 text-brand" />{t.dropTo(name)}</div>}
      {menu && <AnchoredMenu anchor={menu.anchor} label={t.messageOptions} items={actionsFor(menu.m)} onClose={closeMenu} />}
      <ConfirmDialog open={blocking} destructive title={t.blockAsk(name)} confirmLabel={t.block} body={t.blockBody}onCancel={() => setBlocking(false)} onConfirm={() => { setBlocking(false); block(true); }} />
      <ConfirmDialog open={deleting !== null} destructive title={deleting?.both ? t.askBoth : t.askHere} confirmLabel={deleting?.both ? t.deleteForBoth : t.deleteHere}
        body={deleting?.both ? t.deleteBothText(name) : deleting?.m.local ? t.notSentYet : t.hereOnly(name)}
        onCancel={() => setDeleting(null)} onConfirm={() => { const d = deleting!; setDeleting(null); attempt(t.deleteMessageIt,() => people.remove(device, d.m, d.both)); }} />
    </section>
  );
}

/** One conversation, filling the height it gets. Keyed, so drafts, files and scroll never carry over to another one. */
export function PeopleThread(props: PeopleThreadProps) {
  return <Thread key={props.device} {...props} />;
}
