import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AtSign, X } from "lucide-react";
import { FileIcon } from "@/components/workspace.file.icon.tsx";
import { CHAT_COLUMN_ID, endMentionDrag, isMentionDrag, MENTION_MIME, mentionSegments, mentionUpdate, middleEllipsis, readMentionDrop, type Mention } from "@/lib/workspace.mention.ts";
import { Z } from "@/lib/layers.ts";
import { words } from "../../lang/lang.ts";
import { managerAt, useMentionPeers } from "@/lib/workspace.mention.manager.ts";

/** The files and folders the message being written mentions (from a drop or the tree's selection bar). */
export function useMentions() {
  const [items, setItems] = useState<Mention[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const add = (incoming: readonly Mention[]) => { const u = mentionUpdate(items, incoming); setItems(u.update); setNotice(u.notice); };
  return { items, notice, add, remove: (path: string) => setItems((l) => l.filter((m) => m.path !== path)), clear: () => { setItems([]); setNotice(null); } };
}

const column = () => document.getElementById(CHAT_COLUMN_ID);
const types = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])];

/** A mention drag anywhere on the page: `zone` is the chat column's box while one runs, `over` is true while the pointer is in it. */
export function useMentionDrop(onDrop: (items: Mention[]) => void): { zone: DOMRect | null; over: boolean } {
  const [zone, setZone] = useState<DOMRect | null>(null);
  const [over, setOver] = useState(false);
  const cb = useRef(onDrop);
  cb.current = onDrop;
  useEffect(() => {
    const inZone = (e: DragEvent) => !!(e.target as Element | null)?.closest?.(`#${CHAT_COLUMN_ID}`);
    const start = (e: DragEvent) => { if (isMentionDrag(types(e))) setZone(column()?.getBoundingClientRect() ?? null); };
    const move = (e: DragEvent) => {
      if (!isMentionDrag(types(e))) return;
      const here = inZone(e);
      setOver(here);
      if (here) { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = "copy"; }
    };
    const end = () => { setZone(null); setOver(false); endMentionDrag(); };
    const drop = (e: DragEvent) => {
      if (!isMentionDrag(types(e)) || !inZone(e)) return;
      e.preventDefault();
      const items = readMentionDrop(e.dataTransfer?.getData(MENTION_MIME) ?? "");
      end();
      if (items.length) cb.current(items);
    };
    window.addEventListener("dragstart", start);
    window.addEventListener("dragover", move);
    window.addEventListener("dragend", end);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragstart", start);
      window.removeEventListener("dragover", move);
      window.removeEventListener("dragend", end);
      window.removeEventListener("drop", drop);
    };
  }, []);
  return { zone, over };
}

const SAY = words(
  { drop: "Drop to mention in chat", list: "Mentioned files", remove: (what: string) => `Remove ${what}`, open: (what: string) => `Open ${what}` },
  { drop: "Lepaskan untuk menyebutnya di chat", list: "File yang disebut", remove: (what) => `Hapus ${what}`, open: (what) => `Buka ${what}` },
);

/** The drop-zone highlight over the chat column while a mention drag runs. */
export function MentionDropZone({ zone, over }: { zone: DOMRect | null; over: boolean }) {
  if (!zone) return null;
  return createPortal(
    <div role="presentation" style={{ top: zone.top, left: zone.left, width: zone.width, height: zone.height }}
      className={`pointer-events-none fixed ${Z.toast} flex items-center justify-center border-2 border-dashed transition-colors motion-reduce:transition-none ${over ? "border-ring bg-primary/10" : "border-ring/40 bg-background/30"}`}>
      <p className="flex items-center gap-2 rounded-2xl border bg-card px-6 py-4 text-base font-medium shadow-md"><AtSign aria-hidden className="size-4 text-muted-foreground" />{SAY().drop}</p>
    </div>,
    document.body,
  );
}

/** One chip per mentioned file or folder: icon, the path shortened in the middle (whole in the tooltip), Remove.
 *  After a Remove, focus goes to the next chip's Remove (else the previous one), or to `onEmpty` when none is left. */
export function MentionChips({ items, onRemove, onEmpty }: { items: readonly Mention[]; onRemove: (path: string) => void; onEmpty: () => void }) {
  const list = useRef<HTMLUListElement>(null);
  if (items.length === 0) return null;
  const remove = (path: string, i: number) => {
    onRemove(path);
    requestAnimationFrame(() => {
      const left = list.current?.querySelectorAll<HTMLButtonElement>("button");
      const next = left?.[i] ?? left?.[i - 1];
      if (next) next.focus();
      else onEmpty();
    });
  };
  return (
    <ul ref={list} aria-label={SAY().list} className="flex flex-wrap gap-1.5 px-3 pt-3">
      {items.map((m, i) => {
        const shown = m.kind === "dir" ? `${m.path}/` : m.path;
        return (
          <li key={m.path} title={shown} className="flex max-w-full min-w-0 items-center gap-1.5 rounded-lg border bg-background py-1 pr-1 pl-2 font-mono text-xs">
            <FileIcon name={m.path.split("/").pop() ?? m.path} kind={m.kind} />
            <span className="min-w-0 whitespace-nowrap">{middleEllipsis(shown)}</span>
            <button type="button" aria-label={SAY().remove(shown)} onClick={() => remove(m.path, i)} className="inline-flex size-7 flex-none items-center justify-center rounded-md outline-hidden hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11">
              <X aria-hidden className="size-3.5" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

const INLINE_CHIP = "mx-0.5 inline-flex max-w-full items-center gap-1 rounded-md border bg-background/70 px-1.5 align-baseline font-mono text-[0.85em] leading-5";

/** A mentioned manager as a person: "@Peacock", project and device in the tooltip. An address nobody here has stays as written. */
export function ManagerTag({ address, who }: { address: string; who: { name: string; project: string; device: string } | null }) {
  return who ? <span title={`${who.project} · ${who.device}`} className="font-medium">@{who.name}</span> : <>@{address}</>;
}

function SentManager({ address }: { address: string }) {
  const peers = useMentionPeers(true);
  return <ManagerTag address={address} who={peers && managerAt(peers, address)} />;
}

/** Sent text with each `@path` as a file chip; with `onOpen` a chip is a button that opens the file (a folder stays a label). */
export function MentionText({ text, onOpen, known }: { text: string; onOpen?: (path: string) => void; known?: (path: string) => boolean }) {
  return mentionSegments(text, known).map((s, i) => {
    if (s.kind === "text") return s.text;
    if (s.kind === "manager") return <SentManager key={i} address={s.address} />;
    const shown = s.dir ? `${s.path}/` : s.path;
    const body = <><FileIcon name={s.path.split("/").pop() ?? s.path} kind={s.dir ? "dir" : "file"} /><span className="truncate">{middleEllipsis(shown, 32)}</span></>;
    return onOpen && !s.dir
      ? <button key={i} type="button" title={SAY().open(shown)} onClick={(e) => { e.stopPropagation(); onOpen(s.path); }} className={`${INLINE_CHIP} cursor-pointer outline-hidden hover:border-ring/60 hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring`}>{body}</button>
      : <span key={i} title={shown} className={INLINE_CHIP}>{body}</span>;
  });
}
