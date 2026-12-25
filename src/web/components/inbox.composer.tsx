import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Paperclip, SendHorizontal, X } from "lucide-react";
import { PEER_FILE_ACCEPT, readPeerFile, type PeerFileUpload } from "@/components/peers.chat.file.tsx";
import { Button } from "@/components/ui/button.tsx";
import { loadDraft, saveDraft } from "@/lib/chat.draft.ts";
import { cn } from "@/lib/cn.ts";
import { COULDNT } from "@/lib/error.copy.ts";
import { COMPOSER_SAY } from "@/lib/inbox.words.ts";
import { whyFailed } from "@/lib/workspace.files.ts";
import { CHAT_COLUMN } from "@/lib/workspace.layout.ts";

/** The text box grows to this, then scrolls. */
const MAX_HEIGHT_PX = 144;
const draftKey = (id: string) => `inbox:${id}`;

/** The box that stays at the bottom: Enter sends, Shift+Enter is a new line, the unsent text is kept per conversation. */
export function ThreadComposer({ id, to, topic, onCancelTopic, send }: {
  id: string; to: string; /** The next message opens a new topic. */ topic: boolean; onCancelTopic: () => void;
  send: (text: string, file?: PeerFileUpload) => Promise<void>;
}) {
  const [text, setText] = useState(() => loadDraft(draftKey(id))?.text ?? "");
  const [file, setFile] = useState<PeerFileUpload | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT_PX)}px`;
  }, [text]);
  useEffect(() => { if (topic) box.current?.focus(); }, [topic]);
  const write = (v: string) => { setText(v); saveDraft(draftKey(id), v, []); };
  const can = !busy && (!!text.trim() || (!!file && !topic));
  const submit = async () => {
    if (!can) return;
    setBusy(true);
    setError(null);
    try {
      await send(text, topic ? undefined : file ?? undefined);
      write("");
      setFile(null);
    } catch (err) {
      setError(COULDNT()(COMPOSER_SAY().sendWhat, whyFailed(err)));
    } finally {
      setBusy(false);
      box.current?.focus();
    }
  };
  const pick = async (f: File | undefined) => {
    if (!f) return;
    try {
      setFile(await readPeerFile(f));
      setError(null);
    } catch (err) {
      setError(COULDNT()(COMPOSER_SAY().attach(f.name), whyFailed(err)));
    }
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    void submit();
  };
  const t = COMPOSER_SAY();
  const label = topic ? t.firstOf(to) : t.write(to);
  return (
    <div className="border-t bg-background py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
      <div data-composer-stack="" className={cn(CHAT_COLUMN, "flex flex-col gap-1 max-sm:px-2")}>
        {topic && <p className="flex items-center justify-between text-xs text-muted-foreground">{t.newTopic}<Button type="button" size="sm" variant="ghost" className="max-sm:min-h-11" onClick={onCancelTopic}>{t.cancel}</Button></p>}
        {file && !topic && (
          <p className="flex items-center gap-1 text-xs text-muted-foreground"><span className="min-w-0 truncate">{file.name}</span>
            <Button type="button" size="icon" variant="ghost" className="size-11 sm:size-7" aria-label={t.remove(file.name)} onClick={() => setFile(null)}><X aria-hidden /></Button>
          </p>
        )}
        <div className="flex items-end gap-1 rounded-2xl border bg-background p-1 focus-within:border-ring">
          <input ref={picker} type="file" accept={PEER_FILE_ACCEPT} hidden aria-label={t.attachFile}onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} />
          {!topic && <Button type="button" size="icon" variant="ghost" className="size-11 shrink-0 rounded-full" aria-label={t.attachKinds} disabled={busy} onClick={() => picker.current?.click()}><Paperclip aria-hidden /></Button>}
          <textarea ref={box} rows={1} value={text} aria-label={label} placeholder={label} onChange={(e) => write(e.target.value)} onKeyDown={onKey}
            className="max-h-36 min-h-11 min-w-0 flex-1 resize-none bg-transparent px-2.5 py-2.5 text-base outline-hidden placeholder:text-muted-foreground sm:text-sm" />
          <Button type="button" size="icon" data-focus-skip="" aria-label={t.send} disabled={!can} onClick={() => void submit()} className="size-11 shrink-0 rounded-full"><SendHorizontal aria-hidden /></Button>
        </div>
        {error && <p role="alert" className="px-1 text-xs text-tone-danger-fg">{error}</p>}
      </div>
    </div>
  );
}
