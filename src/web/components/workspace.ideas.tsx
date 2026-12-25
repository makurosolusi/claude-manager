import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ChevronDown, ChevronRight, Lightbulb } from "lucide-react";
import { FOCUS } from "@/components/workspace.header.tsx";
import { UndoToast } from "@/components/workspace.toast.tsx";
import { takeEscape } from "@/lib/escape.ts";
import { deleteIdea, patchIdea, refreshIdeas, useIdeaList } from "@/lib/ideas.client.ts";
import { keepOver, type IdeaBox } from "@/lib/ideas.use.ts";
import { useShortWindow } from "@/lib/short.window.ts";
import { useRoots } from "@/lib/workspace.use.ts";
import { words } from "../../lang/lang.ts";
import type { Idea, IdeaList } from "../../ideas/ideas.types.ts";

// The strip over the message box: the ideas he has not sent, and what he can do with each.

const SAY = words(
  {
    later: "Save for later", laterTip: "Keep this as an idea (Ctrl/Cmd+S)", strip: "Ideas", search: "Search", discuss: "Discuss now", edit: "Edit", up: "Up", down: "Down",
    move: "Move to project", noProject: "No project", del: "Delete", discussed: "Discussed", deleted: "Deleted", back: "Back to the list", restore: "Restore",
    save: "Save", cancel: "Cancel", from: "From your ideas", putBack: "Put back", swapped: "Your text was saved to Ideas", undo: "Undo", both: "Both versions kept",
    gone: "Idea deleted.", picture: "Picture", pictures: (n: number) => `${n} ${n === 1 ? "picture" : "pictures"}`,
    masked: "Privacy mode hides a path in this idea. Turn it off to edit or discuss it.",
    failed: (why: string) => `That did not work, and nothing of yours was removed. ${why}`,
  },
  {
    later: "Simpan dulu", laterTip: "Simpan sebagai ide (Ctrl/Cmd+S)", strip: "Ide", search: "Cari", discuss: "Bahas sekarang", edit: "Ubah", up: "Naik", down: "Turun",
    move: "Pindah ke proyek", noProject: "Tanpa proyek", del: "Hapus", discussed: "Sudah dibahas", deleted: "Terhapus", back: "Kembali ke daftar", restore: "Kembalikan",
    save: "Simpan", cancel: "Batal", from: "Dari Ide", putBack: "Kembalikan", swapped: "Teks tadi disimpan ke Ide", undo: "Batalkan", both: "Kedua versi disimpan",
    gone: "Ide dihapus.", picture: "Gambar", pictures: (n) => `${n} gambar`,
    masked: "Mode privasi menyembunyikan path di ide ini. Matikan dulu untuk mengubah atau membahasnya.",
    failed: (why) => `Tidak berhasil, dan tidak ada milik Anda yang dihapus. ${why}`,
  },
);

const BTN = `inline-flex min-h-8 items-center justify-center rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-accent-foreground disabled:pointer-events-none disabled:opacity-50 max-sm:min-h-11 max-sm:min-w-11 ${FOCUS}`;
const FIELD = `w-full rounded-md border bg-background px-2 text-base sm:text-sm ${FOCUS}`;

export function SaveLater({ disabled, onSave, className }: { disabled: boolean; onSave: () => void; className: string }) {
  const t = SAY();
  return <button type="button" title={t.laterTip} disabled={disabled} onClick={onSave} className={className}>{t.later}</button>;
}

/** An edit not saved yet stays in the browser, so closing the list or the page does not lose it. */
const EDIT = "cm.idea.edit.";
interface Editing { text: string; rev: number }
const readEdit = (id: string): Editing | null => { try { return JSON.parse(localStorage.getItem(EDIT + id) ?? "null") as Editing | null; } catch { return null; /* storage unavailable */ } };
const writeEdit = (id: string, e: Editing | null) => {
  try {
    if (e) localStorage.setItem(EDIT + id, JSON.stringify(e));
    else localStorage.removeItem(EDIT + id);
  } catch { /* storage unavailable: the edit lives only while the row is on screen */ }
};

/** Ideas whose edit is being saved: a second Save would meet its own first one as a conflict and keep both. */
const saving = new Set<string>();

type Act = (work: () => Promise<unknown>) => void;
interface RowProps { idea: Idea; box: IdeaBox; act: Act; readOnly: boolean; onDeleted: (id: string) => void; onBoth: () => void; up?: () => void; down?: () => void }

function MoveSelect({ idea, act }: { idea: Idea; act: Act }) {
  const { roots } = useRoots();
  const t = SAY();
  const others = [...(roots ?? []).filter((r) => r.id !== idea.project).map((r) => [r.id, r.name]), ...(idea.project ? [["", t.noProject]] : [])];
  if (!others.length) return null;
  return (
    <select aria-label={t.move} value="-" onChange={(e) => { const root = others[Number(e.target.value)]![0]!; act(() => patchIdea(idea.id, { root })); }} className={`${BTN} max-w-40 bg-transparent`}>
      <option value="-" disabled>{t.move}</option>
      {others.map(([id, name], i) => <option key={id} value={i}>{name}</option>)}
    </select>
  );
}

function Row({ idea, box, act, readOnly, onDeleted, onBoth, up, down }: RowProps) {
  const t = SAY();
  const [edit, setEdit] = useState(() => readEdit(idea.id));
  const change = (e: Editing | null) => { setEdit(e); writeEdit(idea.id, e); };
  const open = !idea.discussedAt && !idea.deletedAt;
  const saveEdit = (e: Editing) => {
    if (saving.has(idea.id)) return;
    saving.add(idea.id);
    act(async () => {
      try {
        const kept = await keepOver(`edit:${idea.id}`, idea.project, idea.id, e.rev, e.text, idea.pictures.map(({ sha, name, thumb }) => ({ sha, name, thumb })));
        change(null);
        if (kept.both) onBoth();
      } finally {
        saving.delete(idea.id);
      }
    });
  };
  if (edit && open) {
    return (
      <li className="flex flex-col gap-1 border-t py-2">
        <textarea aria-label={t.edit} autoFocus rows={4} value={edit.text} onChange={(e) => change({ ...edit, text: e.target.value })} className={`${FIELD} py-1.5`} />
        <div className="flex justify-end gap-1">
          <button type="button" className={BTN} onClick={() => change(null)}>{t.cancel}</button>
          <button type="button" className={BTN} disabled={!edit.text.trim() && !idea.pictures.length} onClick={() => saveEdit(edit)}>{t.save}</button>
        </div>
      </li>
    );
  }
  return (
    <li className="border-t py-2">
      <p className="line-clamp-3 px-2 text-sm break-words whitespace-pre-wrap">{idea.text}</p>
      {idea.pictures.length > 0 && (
        <p className="flex flex-wrap items-center gap-1 px-2 pt-1 text-xs text-muted-foreground">
          {idea.pictures.map((p, i) => (p.thumb ? <img key={i} src={p.thumb} alt={p.name ?? t.picture} className="size-10 rounded border object-cover" /> : null))}
          {t.pictures(idea.pictures.length)}
        </p>
      )}
      {idea.masked && !idea.deletedAt && <p className="px-2 pt-1 text-xs text-muted-foreground">{t.masked}</p>}
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-0.5 pt-1">
          {idea.deletedAt ? (
            <button type="button" className={BTN} onClick={() => act(() => patchIdea(idea.id, { deleted: false }))}>{t.restore}</button>
          ) : (
            <>
              <button type="button" className={`${BTN} text-primary`} disabled={box.busy || !!idea.masked} onClick={() => box.discuss(idea.id)}>{t.discuss}</button>
              {idea.discussedAt ? (
                <button type="button" className={BTN} onClick={() => act(() => patchIdea(idea.id, { discussed: false }))}>{t.back}</button>
              ) : (
                <>
                  <button type="button" className={BTN} disabled={!!idea.masked} onClick={() => change({ text: idea.text, rev: idea.rev })}>{t.edit}</button>
                  <button type="button" className={BTN} disabled={!up} onClick={up}>{t.up}</button>
                  <button type="button" className={BTN} disabled={!down} onClick={down}>{t.down}</button>
                  <MoveSelect idea={idea} act={act} />
                </>
              )}
              <button type="button" className={BTN} onClick={() => act(async () => { await deleteIdea(idea.id); onDeleted(idea.id); })}>{t.del}</button>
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

/** Nothing at all while there is no idea and nothing to say, so a box without ideas looks as before. */
export function IdeasStrip({ box, readOnly }: { box: IdeaBox; readOnly: boolean }) {
  const t = SAY();
  const list = useIdeaList(box.root);
  const [open, setOpen] = useState(false);
  const [deleted, setDeleted] = useState<{ id: string; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [both, setBoth] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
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
  const failed = error ?? (box.note?.kind === "failed" ? box.note.why : null);
  const kept = both || box.note?.kind === "both";
  const swapped = box.note?.kind === "swapped" ? box.note.previous : null;
  if (!count && !box.fromIdea && !box.note && !failed && !deleted) return null;
  const line = "flex flex-wrap items-center gap-x-1 px-2 text-xs text-muted-foreground";
  /** Esc with the list open closes it and goes no further: it must not reach the chat, where it stops the running turn. */
  const onEsc = (e: KeyboardEvent) => {
    if (!open || !takeEscape(e.nativeEvent)) return;
    e.stopPropagation();
    setOpen(false);
    toggle.current?.focus();
  };
  return (
    <div className="mb-1.5 flex min-h-0 shrink-1! flex-col gap-1">
      {count > 0 && list && (
        <div className="flex min-h-0 flex-col rounded-xl border bg-card" onKeyDown={onEsc}>
          <button ref={toggle} type="button" aria-expanded={open} onClick={() => { if (!open) void refreshIdeas(box.root); setOpen(!open); }} className={`${BTN} w-full shrink-0 justify-start gap-2`}>
            <Lightbulb aria-hidden className="size-3.5" />{t.strip} · {list.open.length}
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
