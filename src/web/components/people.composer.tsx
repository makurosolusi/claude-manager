import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Camera, File as FileIcon, Image, Plus, SendHorizontal, X } from "lucide-react";
import { TEXT_MAX_CHARS, type QuoteView } from "../../people/people.types.ts";
import { Quote } from "@/components/people.bubble.tsx";
import { MenuRows, type MenuAction } from "@/components/people.menu.tsx";
import { ScreenshotButton } from "@/components/screenshot.button.tsx";
import { Button } from "@/components/ui/button.tsx";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { loadDraft, saveDraft } from "@/lib/chat.draft.ts";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";
import { pastedFiles } from "@/lib/people.picture.ts";
import { PEOPLE_SAY } from "@/lib/people.say.ts";
import type { ShownMessage } from "@/lib/people.text.ts";

/** The box grows to about six lines, then scrolls. */
const MAX_HEIGHT_PX = 144;
/** The counter shows for the last characters before the limit. */
const COUNT_LAST = 500;
/** Unsent text is kept in this browser for each conversation. */
export const peopleDraftKey = (device: string): string => `people:${device}`;

/** A finger is the main pointer: there Enter makes a new line and the button sends. */
export const isTouch = (): boolean => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
export const enterSends = (e: Pick<KeyboardEvent, "key" | "shiftKey" | "altKey" | "isComposing">, touch: boolean): boolean =>
  e.key === "Enter" && !e.shiftKey && !e.altKey && !e.isComposing && !touch;

const canCapture = (): boolean => typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getDisplayMedia === "function";

/** The message an answer is about, as the bubbles quote it. */
export const quoteOf = (m: ShownMessage): QuoteView => ({ id: m.id, mine: m.mine, text: m.text.slice(0, 200).replace(/\s+/g, " "), fileName: m.file?.name ?? null, gone: false });

export interface PeopleComposerProps {
  device: string;
  name: string;
  reply: ShownMessage | null;
  onCancelReply: () => void;
  onSend: (text: string) => void;
  /** Files of a paste or a screenshot. Left out: only text can be sent, there is no attach button and pasted files are ignored. */
  onFiles?: (files: File[]) => void;
  /** Opens the browser's file chooser. */
  onPick?: (kind: "picture" | "file") => void;
  /** Why they can't take files; the attach menu says so. */
  noFiles?: string | null;
  /** The longest message, in characters. */
  max?: number;
  /** Where the unsent text is kept. */
  draftKey?: string;
  /** Who wrote the message he answers, when it is not `name`. */
  replyName?: string;
}

/** The typing box at the bottom of a conversation. */
export function PeopleComposer({ device, name, reply, onCancelReply, onSend, onFiles, onPick, noFiles, max = TEXT_MAX_CHARS, draftKey = peopleDraftKey(device), replyName = name }: PeopleComposerProps) {
  const [text, setText] = useState(() => loadDraft(draftKey)?.text ?? "");
  const box = useRef<HTMLTextAreaElement>(null);
  const shot = useRef<HTMLDivElement>(null);
  const [touch] = useState(isTouch);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT_PX)}px`;
    el.style.overflowY = el.scrollHeight > MAX_HEIGHT_PX ? "auto" : "hidden";
  }, [text]);
  // On a phone the keyboard would cover half of what was just opened.
  useEffect(() => { if (!touch) box.current?.focus({ preventScroll: true }); }, [touch]);
  useEffect(() => { if (reply) box.current?.focus({ preventScroll: true }); }, [reply]);
  const write = (v: string) => { setText(v); saveDraft(draftKey, v, []); };
  const over = text.length > max;
  const can = !!text.trim() && !over;
  const submit = () => {
    if (!can) return;
    onSend(text.trim());
    write("");
    box.current?.focus();
  };
  const onKey = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (enterSends(e.nativeEvent, touch)) { e.preventDefault(); submit(); }
    else if (e.key === "Escape" && reply) { e.preventDefault(); onCancelReply(); }
  };
  const onPaste = (e: ClipboardEvent) => {
    const files = pastedFiles(e.clipboardData);
    if (!files.length || !onFiles) return;
    e.preventDefault();
    if (!noFiles) onFiles(files);
  };
  const say = PEOPLE_SAY();
  const attach: MenuAction[] = [
    { label: say.picture, icon: Image, onClick: () => onPick?.("picture") },
    { label: say.file, icon: FileIcon, onClick: () => onPick?.("file") },
    // The editor cannot live inside the menu, which closes: its own button stands hidden below and is pressed from here.
    ...(touch && !canCapture() ? [] : [{ label: say.screenshot, icon: Camera, onClick: () => shot.current?.querySelector("button")?.click() }]),
  ];
  return (
    <div data-companion-row="never" className="shrink-0 border-t bg-background px-2 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
      {reply && (
        <div className="mb-2 flex items-center gap-1">
          <Quote quote={quoteOf(reply)} name={replyName} className="flex-1" />
          <IconButton label={say.cancelReply}onClick={onCancelReply}><X aria-hidden className="size-4" /></IconButton>
        </div>
      )}
      <div className="flex items-end gap-1.5">
        {onFiles && <Popover label={say.attach} trigger={(t) => (
          <IconButton {...t} side="top" label={say.attach}className="size-11 rounded-full aria-expanded:[&_svg]:rotate-45"><Plus aria-hidden className="size-5 motion-safe:transition-transform" /></IconButton>
        )}>
          {noFiles ? <p className="max-w-64 p-3 text-sm text-muted-foreground">{noFiles}</p> : <MenuRows label={say.attach} items={attach} />}
        </Popover>}
        <textarea ref={box} rows={1} value={text} aria-label={say.messageTo(name)} placeholder={say.messageTo(name)} dir="auto" enterKeyHint={touch ? "enter" : "send"} aria-invalid={over || undefined}
          onChange={(e) => write(e.target.value)} onKeyDown={onKey} onPaste={onPaste}
          className="min-h-11 min-w-0 flex-1 resize-none rounded-3xl border border-input bg-background px-4 py-2.5 text-base leading-5.5 outline-hidden placeholder:truncate placeholder:text-muted-foreground focus-visible:border-ring sm:text-sm sm:leading-5.5" />
        <Button type="button" size="icon" data-focus-skip="" aria-label={say.send} disabled={!can} onClick={submit} className="size-11 rounded-full"><SendHorizontal aria-hidden /></Button>
      </div>
      {text.length > max - COUNT_LAST && <p role="status" className={cn("pt-1 pr-14 text-right text-xs tabular-nums", over ? "text-tone-danger-fg" : "text-muted-foreground")}>{say.count(fmtInt(text.length), fmtInt(max))}{over ? `. ${say.twoParts}` : ""}</p>}
      {onFiles && <div ref={shot} onKeyDown={(e) => { if (e.key === "Escape") e.preventDefault(); /* the editor's own Esc, not the panel's around it */ }} className="[&>span:not([role=alert])]:hidden [&>span[role=alert]]:mt-1 [&>span[role=alert]]:block">
        <ScreenshotButton onImage={(f) => onFiles([f])} />
      </div>}
    </div>
  );
}
