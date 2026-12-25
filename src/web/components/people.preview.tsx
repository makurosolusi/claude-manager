import { useEffect, useRef, useState } from "react";
import { File as FileIcon, Plus, SendHorizontal, TriangleAlert, X } from "lucide-react";
import { TEXT_MAX_CHARS } from "../../people/people.types.ts";
import { fmtBytes } from "@/components/chat.images.tsx";
import { enterSends, isTouch } from "@/components/people.composer.tsx";
import { FileName } from "@/components/people.file.tsx";
import { Button } from "@/components/ui/button.tsx";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { cn } from "@/lib/cn.ts";
import { shown } from "@/lib/inbox.thread.view.ts";
import { isPicture, preparePicture } from "@/lib/people.picture.ts";
import { PEOPLE_SAY } from "@/lib/people.say.ts";
import type { Outgoing } from "@/lib/people.store.ts";
import { fileProblem } from "@/lib/people.words.ts";

/** A picked file on its way into the chat. `file` is null while a picture is still made smaller. */
export interface Picked { key: string; name: string; picture: boolean; file: File | null; thumb: string | null; note: string | null; problem: string | null; url: string | null; caption: string }

/** What can go; a file that is too big stays on screen with its reason and is left out. */
export const sendable = (items: readonly Picked[]): Picked[] => items.filter((p) => p.file && !p.problem);
export const outgoing = (items: readonly Picked[]): Outgoing[] =>
  sendable(items).map((p) => ({ text: p.caption.trim(), file: { file: p.file!, thumb: p.thumb, picture: p.picture, url: p.url } }));

/** The files chosen for the next messages. Their preview addresses are freed here, or by the store once they are sent. */
export function usePicked() {
  const [items, setItems] = useState<readonly Picked[]>([]);
  const live = useRef(items);
  live.current = items;
  const count = useRef(0);
  const free = (list: readonly Picked[]) => { for (const p of list) if (p.url) URL.revokeObjectURL(p.url); };
  useEffect(() => () => free(live.current), []);
  /** `asFile`: chosen as "File", so a picture goes as it is. */
  const add = (files: readonly File[], asFile = false) => {
    const fresh = files.map((f): Picked => {
      const picture = isPicture(f);
      const shrink = picture && !asFile;
      return {
        key: `p${++count.current}`, name: f.name || (picture ? "picture.png" : "file"), picture, file: shrink ? null : f, thumb: null, note: null,
        problem: shrink && f.size > 0 ? null : fileProblem(f), url: picture ? URL.createObjectURL(f) : null, caption: "",
      };
    });
    setItems((l) => [...l, ...fresh]);
    fresh.forEach((p, i) => {
      if (p.file || p.problem) return;
      void preparePicture(files[i]!).then((r) => setItems((l) => l.map((x) => (x.key === p.key ? { ...x, file: r.file, name: r.file.name, thumb: r.thumb, note: r.note, problem: fileProblem(r.file) } : x))));
    });
  };
  return {
    items, add,
    caption: (key: string, caption: string) => setItems((l) => l.map((x) => (x.key === key ? { ...x, caption } : x))),
    remove: (key: string) => { free(live.current.filter((x) => x.key === key)); setItems((l) => l.filter((x) => x.key !== key)); },
    cancel: () => { free(live.current); setItems([]); },
    /** Hands the files over: the store now owns their addresses. */
    take: (): Outgoing[] => { const l = live.current; free(l.filter((p) => !sendable([p]).length)); setItems([]); return outgoing(l); },
  };
}

function Tile({ item, active, onPick }: { item: Picked; active: boolean; onPick: () => void }) {
  return (
    <button type="button" onClick={onPick} aria-pressed={active} aria-label={PEOPLE_SAY()[item.problem ? "showBad" : "showOne"](shown(item.name))} title={item.problem ?? undefined}
      className={cn("focus-ring flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-md border-2", item.problem ? "bg-tone-danger-bg text-tone-danger-fg" : "bg-muted text-muted-foreground", active ? "border-brand" : "border-transparent")}>
      {item.problem ? <TriangleAlert aria-hidden className="size-5" /> : item.picture && item.url ? <img src={item.url} alt="" className="size-full object-cover" /> : <FileIcon aria-hidden className="size-5" />}
    </button>
  );
}

export interface PeoplePreviewProps {
  items: readonly Picked[]; name: string;
  onCaption: (key: string, text: string) => void;
  onRemove: (key: string) => void;
  onAdd: () => void;
  onCancel: () => void;
  onSend: () => void;
}

/** Over the conversation before files go out: the chosen one large, a caption for each, and all of them in a row. */
export function PeoplePreview({ items, name, onCaption, onRemove, onAdd, onCancel, onSend }: PeoplePreviewProps) {
  const [picked, setPicked] = useState<string | null>(null);
  const item = items.find((p) => p.key === picked) ?? items[0];
  const caption = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (!isTouch()) caption.current?.focus(); }, [item?.key]);
  if (!item) return null;
  const busy = items.some((p) => !p.file && !p.problem);
  const ready = sendable(items).length;
  const send = () => { if (!busy && ready) onSend(); };
  const t = PEOPLE_SAY();
  return (
    <section aria-label={t.sendTo(name)} className="absolute inset-0 z-(--z-sticky) flex flex-col bg-background"
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onCancel(); } }}>
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-2">
        <IconButton label={t.cancel}onClick={onCancel}><X aria-hidden className="size-5" /></IconButton>
        <div className="min-w-0 flex-1">
          <FileName name={item.name} className="text-sm font-medium" />
          <p className="text-xs text-muted-foreground">{item.file ? fmtBytes(item.file.size) : item.problem ? "" : t.smaller}</p>
        </div>
        <Button type="button" variant="ghost" size="sm" onClick={() => onRemove(item.key)}>{t.remove}</Button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-muted/40 p-4">
        {item.picture && item.url ? <img src={item.url} alt={shown(item.name)} className="min-h-0 max-w-full rounded-md object-contain shadow-sm" />
          : <span className="flex flex-col items-center gap-3 rounded-xl bg-card px-10 py-8 shadow-xs"><FileIcon aria-hidden className="size-14 text-muted-foreground" strokeWidth={1.2} /><span className="text-xs text-muted-foreground">{t.noPreview}</span></span>}
        {item.problem ? <p role="alert" className="text-center text-sm text-tone-danger-fg">{item.problem}{items.length > 1 ? ` ${t.leftOut}` : ""}</p>
          : item.note && <p role="status" className="max-w-sm text-center text-xs text-tone-warning-fg">{item.note}</p>}
      </div>
      <div className="flex shrink-0 flex-col gap-2 border-t p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        <div className="flex items-end gap-2">
          <textarea ref={caption} rows={1} value={item.caption} disabled={!!item.problem} maxLength={TEXT_MAX_CHARS} aria-label={t.caption} placeholder={t.addCaption} onChange={(e) => onCaption(item.key, e.target.value)}
            onKeyDown={(e) => { if (enterSends(e.nativeEvent, isTouch())) { e.preventDefault(); send(); } }}
            className="field-sizing-content max-h-28 min-h-11 min-w-0 flex-1 resize-none rounded-3xl border border-input bg-background px-4 py-2.5 text-base outline-hidden placeholder:text-muted-foreground focus-visible:border-ring sm:text-sm" />
          <Button type="button" size="icon" data-focus-skip="" disabled={busy || !ready} onClick={send} aria-label={ready > 1 ? t.sendFiles(ready) : t.send} className="relative size-11 rounded-full">
            <SendHorizontal aria-hidden />
            {ready > 1 && <span aria-hidden className="absolute -top-1 -right-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-brand px-1 text-[11px] text-background tabular-nums">{ready}</span>}
          </Button>
        </div>
        <div className="flex gap-1.5 overflow-x-auto p-0.5">
          {items.length > 1 && items.map((p) => <Tile key={p.key} item={p} active={p === item} onPick={() => setPicked(p.key)} />)}
          <button type="button" onClick={onAdd} aria-label={t.addAnotherFile} title={t.addAnotherFile} className={cn("focus-ring flex shrink-0 items-center justify-center gap-1.5 rounded-md border border-dashed text-xs text-muted-foreground hover:bg-accent", items.length > 1 ? "size-14" : "h-9 px-3 pointer-coarse:h-11")}>
            <Plus aria-hidden className="size-4" />{items.length > 1 ? null : t.addAnother}
          </button>
        </div>
      </div>
    </section>
  );
}
