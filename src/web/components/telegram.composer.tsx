import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { SendHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { NOTE_COUNTER_FROM, NOTE_MAX, sendNote } from "@/lib/telegram.history.client.ts";
import { whyFailed } from "@/lib/workspace.files.ts";
import { CHAT_COLUMN } from "@/lib/workspace.layout.ts";

/** Six rows of text, in px: the box grows to this, then scrolls. */
const MAX_HEIGHT_PX = 144;
/** Short enough for one row at 280 px; the reason the box is off is the line under it. */
const OFF_PLACEHOLDER = "Message to your phone";
const isTouch =() => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

export interface TgComposerProps {
  /** Why the box is off (not linked, host down); null = on. */
  disabledReason: string | null;
  /** After a note went out: read the list again. */
  onSent: () => void;
  /** Sends the note; injectable for tests. */
  send?: (text: string) => Promise<{ status: "queued" | "not-linked" }>;
}

/** "Send to your phone": a note the bot sends. Enter sends on a fine pointer (Shift+Enter = newline); on touch Enter is a newline. */
export function TelegramComposer({ disabledReason, onSent, send = sendNote }: TgComposerProps) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT_PX)}px`;
  }, [text]);
  const off = disabledReason !== null;
  const tooLong = text.length > NOTE_MAX;
  const can = !off && !busy && !tooLong && !!text.trim();
  const submit = async () => {
    if (!can) return;
    setBusy(true);
    setError(null);
    try {
      const r = await send(text);
      if (r.status === "not-linked") setError("Telegram is not linked. Set it up in Settings first.");
      else { setText(""); onSent(); }
    } catch (err) {
      setError(couldnt("send the note", whyFailed(err)));
    } finally { setBusy(false); }
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || isTouch()) return;
    e.preventDefault();
    void submit();
  };
  return (
    <div className="sticky bottom-0 border-t bg-background py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
      <div data-composer-stack="" className={cn(CHAT_COLUMN, "flex flex-col gap-1 max-sm:px-2")}>
        <div className="flex items-end gap-2 rounded-2xl border bg-background p-1 focus-within:border-ring">
          <textarea ref={ref} rows={1} value={text} disabled={off || busy} aria-label="Note to your phone" enterKeyHint="enter"
            placeholder={off ? OFF_PLACEHOLDER : "Note to your phone (sent by the bot)"} aria-describedby={off ? "tg-composer-why" : undefined}
            onChange={(e) => setText(e.target.value)} onKeyDown={onKey}
            className="max-h-36 min-h-11 min-w-0 flex-1 resize-none bg-transparent px-2.5 py-2.5 text-base outline-hidden placeholder:text-muted-foreground disabled:cursor-not-allowed sm:text-sm" />
          <Button type="button" size="icon" aria-label="Send to your phone" disabled={!can} onClick={() => void submit()} className="size-11 shrink-0 rounded-full">
            <SendHorizontal aria-hidden />
          </Button>
        </div>
        {off && <p id="tg-composer-why" className="px-1 text-xs text-muted-foreground">{disabledReason}</p>}
        {text.length >= NOTE_COUNTER_FROM && (
          <p className={cn("px-1 text-right text-xs tabular-nums", tooLong ? "text-tone-danger-fg" : "text-muted-foreground")}>{text.length.toLocaleString()} / {NOTE_MAX.toLocaleString()}</p>
        )}
        {error && <p role="alert" className="px-1 text-xs text-tone-danger-fg">{error}</p>}
      </div>
    </div>
  );
}
