import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { ChevronDown, ChevronRight, Ellipsis, Lightbulb } from "lucide-react";
import { Lightbox } from "@/components/chat.lightbox.tsx";
import { MarkButton } from "@/components/chat.picture.mark.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { COMPOSER_ID } from "@/components/workspace.composer.tsx";
import { closeMenu, FOCUS, MENU_ITEM } from "@/components/workspace.header.tsx";
import { flyFrom, shownRect } from "@/lib/move.ts";
import { fromPortal, IdeaEditor, pictureUrl, readEdit, writeEdit, type Editing } from "@/components/workspace.ideas.edit.tsx";
import { BTN, FIELD } from "@/components/workspace.ideas.styles.ts";
import { UndoToast } from "@/components/workspace.toast.tsx";
import { takeEscape } from "@/lib/escape.ts";
import { deleteIdea, patchIdea, refreshIdeas, useIdeaList } from "@/lib/ideas.client.ts";
import { keepOver, type IdeaBox } from "@/lib/ideas.use.ts";
import { RelativeTime } from "@/components/relative.time.tsx";
import { useShortWindow } from "@/lib/short.window.ts";
import { useRoots } from "@/lib/workspace.use.ts";
import { words } from "../../lang/lang.ts";
import { splitMarks } from "../../attachments/picture.marks.ts";
import { ideaTitle, saysMore } from "../../ideas/ideas.title.ts";
import type { Idea, IdeaList, IdeaPictureInput } from "../../ideas/ideas.types.ts";

// The strip over the message box: the ideas he has not sent, and what he can do with each.

const SAY = words(
  {
    later: "Save for later", laterTip: "Keep this as an idea (Ctrl/Cmd+S)", strip: "Ideas", search: "Search", discuss: "Discuss now", edit: "Edit", up: "Up", down: "Down",
    move: "Move to project", noProject: "No project", del: "Delete", discussed: "Discussed", deleted: "Deleted", back: "Back to the list", restore: "Restore",
    more: (n: number) => `+${n} more`, actions: "More actions", from: "From your ideas", putBack: "Put back", swapped: "Your text was saved to Ideas", undo: "Undo", both: "Both versions kept",
    gone: "Idea deleted.", picture: "Picture", pictures: (n: number) => `${n} ${n === 1 ? "picture" : "pictures"}`,
    masked: "Privacy mode hides a path in this idea. Turn it off to edit or discuss it.",
    failed: (why: string) => `That did not work, and nothing of yours was removed. ${why}`,
  },
  {
    later: "Simpan dulu", laterTip: "Simpan sebagai ide (Ctrl/Cmd+S)", strip: "Ide", search: "Cari", discuss: "Bahas sekarang", edit: "Ubah", up: "Naik", down: "Turun",
    move: "Pindah ke proyek", noProject: "Tanpa proyek", del: "Hapus", discussed: "Sudah dibahas", deleted: "Terhapus", back: "Kembali ke list", restore: "Kembalikan",
    more: (n) => `+${n} lagi`, actions: "Aksi lain", from: "Dari Ide", putBack: "Kembalikan", swapped: "Teks tadi disimpan ke Ide", undo: "Batalkan", both: "Kedua versi disimpan",
    gone: "Ide dihapus.", picture: "Gambar", pictures: (n) => `${n} gambar`,
    masked: "Mode privasi menyembunyikan path di ide ini. Matikan dulu untuk mengubah atau membahasnya.",
    failed: (why) => `Tidak berhasil, dan tidak ada milik Anda yang dihapus. ${why}`,
  },
);

export function SaveLater({ disabled, onSave, className }: { disabled: boolean; onSave: () => void; className: string }) {
  const t = SAY();
  return <button type="button" title={t.laterTip} disabled={disabled} onClick={onSave} className={className}>{t.later}</button>;
}

/** Ideas whose edit is being saved: a second Save would meet its own first one as a conflict and keep both. */
const saving = new Set<string>();

type Act = (work: () => Promise<unknown>) => void;
interface RowProps { idea: Idea; box: IdeaBox; act: Act; readOnly: boolean; onDeleted: (id: string) => void; onBoth: () => void; up?: () => void; down?: () => void }

/** The title of an idea; one that is only pictures is named by them. */
function titleOf(idea: Idea): string {
  const t = SAY();
  return ideaTitle(idea.text) || (idea.pictures.length === 1 ? t.picture : idea.pictures.length ? t.pictures(idea.pictures.length) : t.strip);
}

function MoveItems({ idea, act }: { idea: Idea; act: Act }) {
  const { roots } = useRoots();
  const t = SAY();
  const others = [...(roots ?? []).filter((r) => r.id !== idea.project).map((r) => [r.id, r.name]), ...(idea.project ? [["", t.noProject]] : [])];
  if (!others.length) return null;
  return (
    <div role="group" aria-label={t.move} className="border-t py-1">
      <p aria-hidden className="px-3 py-1 text-xs text-muted-foreground">{t.move}</p>
      {others.map(([id, name]) => <button key={id} type="button" role="menuitem" className={MENU_ITEM} onClick={(e) => closeMenu(e, () => act(() => patchIdea(idea.id, { root: id! })))}>{name}</button>)}
    </div>
  );
}

function Row({ idea, box, act, readOnly, onDeleted, onBoth, up, down }: RowProps) {
  const t = SAY();
  const [edit, setEdit] = useState<Editing | null>(() => readEdit(idea.id));
  const change = (e: Editing | null) => { setEdit(e); writeEdit(idea.id, e); };
  const [whole, setWhole] = useState(false);
  const [picture, setPicture] = useState<number | null>(null);
  const open = !idea.discussedAt && !idea.deletedAt;
  /** The form closed by Save or Cancel: focus goes back to Edit, not to the page, where the next Esc stops a running turn. */
  const closed = useRef(false);
  const editButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (edit || !closed.current) return;
    closed.current = false;
    editButton.current?.focus();
  }, [edit]);
  const leave = () => { closed.current = true; change(null); };
  const saveEdit = (rev: number, text: string, pictures: IdeaPictureInput[]) => new Promise<string | undefined>((end) => {
    if (saving.has(idea.id)) return end(undefined);
    saving.add(idea.id);
    act(async () => {
      let swept: string | undefined;
      try {
        const kept = await keepOver(`edit:${idea.id}`, idea.project, idea.id, rev, text, pictures);
        leave();
        if (kept.both) onBoth();
      } catch (e) {
        swept = /attachment (\S+) not found/.exec((e as Error).message)?.[1];
        if (!swept) throw e;
      } finally {
        saving.delete(idea.id);
        end(swept);
      }
    });
  });
  if (edit && open) {
    return (
      <li className="border-t py-2">
        <IdeaEditor idea={idea} start={edit} onCancel={leave} onSave={saveEdit} />
      </li>
    );
  }
  const title = titleOf(idea);
  const saved = new Date(idea.createdAt).toISOString();
  const label = (i: number) => idea.pictures[i]!.name ?? `${t.picture} ${i + 1}`;
  const thumb = (i: number) => (
    <button key={i} type="button" aria-label={label(i)} onClick={() => setPicture(i)} className={`size-11 shrink-0 overflow-hidden rounded bg-muted ${FOCUS}`}>
      <img src={idea.pictures[i]!.thumb ?? pictureUrl(idea.pictures[i]!.sha)} alt="" className="size-full object-cover" />
    </button>
  );
  const item = (name: string, run: (() => void) | undefined) => (
    <button type="button" role="menuitem" disabled={!run} className={`${MENU_ITEM} disabled:pointer-events-none disabled:opacity-50`} onClick={(e) => closeMenu(e, run!)}>{name}</button>
  );
  const remove = () => act(async () => { await deleteIdea(idea.id); onDeleted(idea.id); });
  return (
    <li className="border-t py-2">
      <div className="flex items-start gap-2 px-2">
        {idea.pictures.length > 0 && thumb(0)}
        <div className="min-w-0 flex-1">
          <button type="button" aria-expanded={whole} title={title} onClick={() => setWhole(!whole)} className={`block w-full truncate rounded text-left text-sm font-medium max-sm:min-h-11 ${FOCUS}`}>{title}</button>
          <p className="text-xs text-muted-foreground">
            <RelativeTime iso={saved} clock />{idea.pictures.length > 0 && ` · ${t.pictures(idea.pictures.length)}`}
          </p>
          {(whole || saysMore(idea.text, title)) && <p className={`${whole ? "" : "line-clamp-2"} text-sm break-words whitespace-pre-wrap text-muted-foreground`}>
            {splitMarks(idea.text, (n) => n <= idea.pictures.length).map((p, i) => (p.n ? <MarkButton key={i} n={p.n} text={p.text} onOpen={() => setPicture(p.n! - 1)} /> : p.text))}
          </p>}
          {whole && idea.pictures.length > 1 && <div className="flex flex-wrap gap-1 pt-1">{idea.pictures.map((_, i) => thumb(i))}</div>}
        </div>
      </div>
      {picture !== null && (
        <Lightbox start={picture} onClose={() => setPicture(null)}
          images={idea.pictures.map((p, i) => ({ key: p.sha, id: `${idea.id}:${i}:${p.sha}`, mime: p.mime, label: label(i), size: p.bytes, src: pictureUrl(p.sha) }))} />
      )}
      {idea.masked && !idea.deletedAt && <p className="px-2 pt-1 text-xs text-muted-foreground">{t.masked}</p>}
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-0.5 pt-1">
          {idea.deletedAt ? (
            <button type="button" className={BTN} onClick={() => act(() => patchIdea(idea.id, { deleted: false }))}>{t.restore}</button>
          ) : (
            <>
              <button type="button" className={`${BTN} text-primary`} disabled={box.busy || !!idea.masked} onClick={() => box.discuss(idea.id)}>{t.discuss}</button>
              {idea.discussedAt
                ? <button type="button" className={BTN} onClick={() => act(() => patchIdea(idea.id, { discussed: false }))}>{t.back}</button>
                : <button ref={editButton} type="button" className={BTN} disabled={!!idea.masked} onClick={() => change({ text: idea.text, rev: idea.rev })}>{t.edit}</button>}
              <Popover align="end" label={t.actions} trigger={(p) => (
                <button type="button" aria-haspopup="menu" aria-label={t.actions} title={t.actions} {...p} className={`${BTN} ml-auto min-w-8`}><Ellipsis aria-hidden className="size-4" /></button>
              )}>
                <div role="menu" aria-label={t.actions} className="py-1">
                  {!idea.discussedAt && <>{item(t.up, up)}{item(t.down, down)}<MoveItems idea={idea} act={act} /></>}
                  {item(t.del, remove)}
                </div>
              </Popover>
            </>
          )}
        </div>
      )}
    </li>
  );
}

/** The open strip: search, the open ideas in his order, then the two folds. */
export function IdeasPanel({ list, box, act, readOnly, onDeleted, onBoth }: { list: IdeaList; box: IdeaBox; act: Act; readOnly: boolean; onDeleted: (id: string) => void; onBoth: () => void }) {
  const t = SAY();
  const short = useShortWindow();
  const [search, setSearch] = useState("");
  const [folds, setFolds] = useState({ discussed: false, deleted: false });
  const q = search.trim().toLowerCase();
  const found = (l: Idea[]) => (q ? l.filter((i) => i.text.toLowerCase().includes(q)) : l);
  const move = (id: string, after: string | null) => () => act(() => patchIdea(id, { after }));
  const row = { box, act, readOnly, onDeleted, onBoth };
  return (
    // The one part that gives way when the window has no room for all of the foot; `min-h-11` keeps a row to scroll to.
    <div className={`${short ? "max-h-[min(20rem,28dvh)]" : "max-h-[min(20rem,45dvh)]"} min-h-11 overflow-y-auto border-t px-2 py-2`}>
      <input type="search" aria-label={t.search} placeholder={t.search} value={search} onChange={(e) => setSearch(e.target.value)} className={`${FIELD} mb-1 min-h-8 max-sm:min-h-11`} />
      <ul>
        {found(list.open).map((idea, i) => (
          // Up and Down are off while searching: the neighbours on screen are not the neighbours in the list.
          <Row key={idea.id} idea={idea} {...row}
            up={!q && i > 0 ? move(idea.id, list.open[i - 2]?.id ?? null) : undefined}
            down={!q && i < list.open.length - 1 ? move(idea.id, list.open[i + 1]!.id) : undefined} />
        ))}
      </ul>
      {(["discussed", "deleted"] as const).map((k) => found(list[k]).length > 0 && (
        <div key={k} className="border-t pt-1">
          <button type="button" aria-expanded={folds[k]} className={`${BTN} gap-1`} onClick={() => setFolds((f) => ({ ...f, [k]: !f[k] }))}>
            {folds[k] ? <ChevronDown aria-hidden className="size-3.5" /> : <ChevronRight aria-hidden className="size-3.5" />}{t[k]} · {found(list[k]).length}
          </button>
          {folds[k] && <ul>{found(list[k]).map((idea) => <Row key={idea.id} idea={idea} {...row} />)}</ul>}
        </div>
      ))}
    </div>
  );
}

export interface SeenIdeas { root: string; ids: Set<string> }

/** Whether `list` holds an idea that `seen` did not, for the same project: never on the first list, nor for one restored. */
export function ideaAdded(seen: SeenIdeas | null, root: string, list: IdeaList): { added: boolean; next: SeenIdeas } {
  const ids = [...list.open, ...list.discussed, ...list.deleted].map((i) => i.id);
  return { added: seen?.root === root && ids.some((id) => !seen.ids.has(id)), next: { root, ids: new Set(ids) } };
}

/** Nothing at all while there is no idea and nothing to say, so a box without ideas looks as before. */
export function IdeasStrip({ box, readOnly }: { box: IdeaBox; readOnly: boolean }) {
  const t = SAY();
  const list = useIdeaList(box.root);
  const [open, setOpen] = useState(false);
  const [deleted, setDeleted] = useState<{ id: string; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [both, setBoth] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const seen = useRef<SeenIdeas | null>(null);
  useLayoutEffect(() => {
    if (!list) return;
    const { added, next } = ideaAdded(seen.current, box.root, list);
    seen.current = next;
    if (added && toggle.current) flyFrom(toggle.current, shownRect(document.getElementById(COMPOSER_ID)));
  }, [list, box.root]);
  const closeToast = useCallback(() => setDeleted(null), []);
  /** "Discuss now" was pressed in the list: it closes once the idea is in the box, and stays when that failed. */
  const [discussing, setDiscussing] = useState(false);
  useEffect(() => {
    if (!discussing || box.busy) return;
    setDiscussing(false);
    if (box.note?.kind !== "failed") setOpen(false);
  }, [discussing, box.busy]);
  const fromList: IdeaBox = { ...box, discuss: (id, undo) => { setDiscussing(true); box.discuss(id, undo); } };
  const act: Act = (work) => { setError(null); setBoth(false); box.dismiss(); work().catch((e: unknown) => setError((e as Error).message)); };
  const count = list ? list.open.length + list.discussed.length + list.deleted.length : 0;
  const top = list?.open[0];
  const failed = error ?? (box.note?.kind === "failed" ? box.note.why : null);
  const kept = both || box.note?.kind === "both";
  const swapped = box.note?.kind === "swapped" ? box.note.previous : null;
  if (!count && !box.fromIdea && !box.note && !failed && !deleted) return null;
  const line = "flex flex-wrap items-center gap-x-1 px-2 text-xs text-muted-foreground";
  /** Esc with the list open closes it and goes no further: it must not reach the chat, where it stops the running turn. */
  const onEsc = (e: KeyboardEvent) => {
    if (!open || fromPortal(e) || !takeEscape(e.nativeEvent)) return;
    e.stopPropagation();
    setOpen(false);
    toggle.current?.focus();
  };
  return (
    <div className="mb-1.5 flex min-h-0 max-w-full min-w-0 shrink-1! flex-col gap-1">
      {count > 0 && list && (
        <div className="flex min-h-0 flex-col rounded-xl bg-card" onKeyDown={onEsc}>
          <button ref={toggle} type="button" aria-expanded={open} onClick={() => { if (!open) void refreshIdeas(box.root); setOpen(!open); }} className={`${BTN} w-full min-w-0 shrink-0 justify-start gap-2`}>
            <Lightbulb aria-hidden className="size-3.5 shrink-0" />
            {open || !top ? `${t.strip} · ${list.open.length}` : (
              <>
                <span className="sr-only">{`${t.strip}: `}</span><span className="min-w-0 truncate">{titleOf(top)}</span>
                {list.open.length > 1 && <span className="shrink-0 opacity-75">{` ${t.more(list.open.length - 1)}`}</span>}
              </>
            )}
          </button>
          {open && <IdeasPanel list={list} box={fromList} act={act} readOnly={readOnly} onDeleted={(id) => setDeleted({ id, text: t.gone })} onBoth={() => setBoth(true)} />}
        </div>
      )}
      {deleted && <UndoToast toast={deleted} onClose={closeToast} onUndo={() => { setDeleted(null); act(() => patchIdea(deleted.id, { deleted: false })); }} />}
      {swapped && (
        <p role="status" className={line}>{t.swapped} · <button type="button" className={BTN} onClick={() => box.discuss(swapped, true)}>{t.undo}</button></p>
      )}
      {kept && <p role="status" className={line}>{t.both}</p>}
      {failed && <p role="alert" className="px-2 text-xs text-tone-danger-fg">{t.failed(failed)}</p>}
      {box.fromIdea && !readOnly && (
        <p className={line}>{t.from} · <button type="button" className={BTN} disabled={box.busy} onClick={box.save}>{t.putBack}</button></p>
      )}
    </div>
  );
}
