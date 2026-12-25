import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ImagePlus } from "lucide-react";
import { AttachmentChips } from "@/components/workspace.attach.chips.tsx";
import { BTN, FIELD } from "@/components/workspace.ideas.styles.ts";
import { DRAFT_IMAGE_TTL_MS, type DraftImage } from "@/lib/chat.draft.ts";
import { usePictureMarks } from "@/lib/picture.marks.use.ts";
import { draftOf, isImage, stagedImage, useAttachments } from "@/lib/workspace.attach.ts";
import { words } from "../../lang/lang.ts";
import { IDEAS_API, type Idea, type IdeaPictureInput } from "../../ideas/ideas.types.ts";

const SAY = words(
  {
    edit: "Edit", save: "Save", cancel: "Cancel", add: "Add picture", uploading: "A picture is still uploading.", failed: "A picture did not upload. Remove it to save.",
    only: (names: string) => `Only pictures can go in an idea: ${names} was not added.`,
  },
  {
    edit: "Ubah", save: "Simpan", cancel: "Batal", add: "Tambah gambar", uploading: "Ada gambar yang masih di-upload.", failed: "Ada gambar yang gagal di-upload. Hapus gambar itu untuk menyimpan.",
    only: (names) => `Hanya gambar yang bisa masuk ke ide: ${names} tidak ditambahkan.`,
  },
);

/** A stored picture stands in the chips under this prefix and its `sha`; anything else is a staged upload's id. */
const STORED = "sha:";
export const pictureUrl = (sha: string): string => `${IDEAS_API}/pictures/${sha}`;

/** An edit not saved yet stays in the browser, so closing the list or the page does not lose it. `at`: when an upload was first kept. */
export interface Editing { text: string; rev: number; images?: (DraftImage & { at?: number })[] }
const EDIT = "cm.idea.edit.";
export const readEdit = (id: string): Editing | null => { try { return JSON.parse(localStorage.getItem(EDIT + id) ?? "null") as Editing | null; } catch { return null; /* storage unavailable */ } };
export const writeEdit = (id: string, e: Editing | null) => {
  try {
    if (e) localStorage.setItem(EDIT + id, JSON.stringify(e));
    else localStorage.removeItem(EDIT + id);
  } catch { /* storage unavailable: the edit lives only while the row is on screen */ }
};

/** The chips an edit opens with: the kept ones, else (no edit yet, or one kept before pictures could be edited) the idea's own. */
function startImages(idea: Idea, start: Editing): DraftImage[] {
  const kept = start.images ?? idea.pictures.map((p) => ({ id: STORED + p.sha }));
  return kept.map((im: DraftImage & { at?: number }) => {
    if (im.id.startsWith(STORED)) {
      const sha = im.id.slice(STORED.length);
      const p = idea.pictures.find((x) => x.sha === sha);
      return { id: im.id, name: p?.name, thumb: p?.thumb ?? pictureUrl(sha) };
    }
    const { at = 0, ...image } = im;
    return Date.now() - at > DRAFT_IMAGE_TTL_MS ? { ...image, expired: true } : image;
  });
}

/** What the server is asked to keep, in chip order. */
function toKeep(idea: Idea, image: DraftImage): IdeaPictureInput {
  if (!image.id.startsWith(STORED)) return { id: image.id, name: image.name, thumb: image.thumb };
  const sha = image.id.slice(STORED.length);
  const p = idea.pictures.find((x) => x.sha === sha);
  return p ? { sha, name: p.name, thumb: p.thumb } : { sha, name: image.name, thumb: image.thumb };
}

/** True when the drag is over an edit form: its files are that form's, not the message box's. */
export const overOwnDrop = (e: { clientX: number; clientY: number }): boolean =>
  document.elementsFromPoint?.(e.clientX, e.clientY).some((el) => el.closest("[data-own-drop]")) ?? false;

interface Props { idea: Idea; start: Editing; onCancel: () => void; onSave: (rev: number, text: string, pictures: IdeaPictureInput[]) => void }

export function IdeaEditor({ idea, start, onCancel, onSave }: Props) {
  const t = SAY();
  const [text, setText] = useState(start.text);
  const [refused, setRefused] = useState<string | null>(null);
  const attach = useAttachments(idea.project);
  const form = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  /** Only pictures: anything else is said, and never reaches the upload that would put it in the project. */
  const add = (files: readonly File[]) => {
    const others = files.filter((f) => !isImage(f));
    setRefused(others.length ? t.only(others.map((f) => f.name).join(", ")) : null);
    return attach.add(files.filter(isImage));
  };
  const marks = usePictureMarks({ box: area, text, setText, dictating: false, attach: { items: attach.items, remove: attach.remove, add } });

  const [ready, setReady] = useState(false);
  useEffect(() => { attach.restore(startImages(idea, start)); setReady(true); }, []);
  const kept = draftOf(text, attach.items);
  useEffect(() => {
    if (!ready) return;
    const before = readEdit(idea.id)?.images;
    const images = kept.images.map(({ id, name, thumb, expired }) => {
      if (id.startsWith(STORED)) return { id }; // its name and preview come from the idea again
      return { id, name, thumb, ...(expired ? { expired } : {}), at: before?.find((b) => b.id === id)?.at ?? Date.now() };
    });
    writeEdit(idea.id, { text: kept.text, rev: start.rev, images });
  }, [ready, JSON.stringify(kept)]);

  const drop = useRef<(e: DragEvent) => void>(() => {});
  drop.current = (e) => {
    const files = [...(e.dataTransfer?.files ?? [])];
    if (!files.length || !document.elementsFromPoint?.(e.clientX, e.clientY).some((el) => form.current?.contains(el))) return;
    e.preventDefault();
    marks.add(files);
  };
  useEffect(() => {
    const onDrop = (e: DragEvent) => drop.current(e);
    window.addEventListener("drop", onDrop);
    return () => window.removeEventListener("drop", onDrop);
  }, []);

  const why = attach.failed ? t.failed : attach.uploading ? t.uploading : null;
  const done = attach.items.filter((a) => a.status === "done" && a.id);
  const off = !ready || why !== null || (!text.trim() && !done.length);
  const save = () => { if (!off) onSave(start.rev, text, done.map((a) => toKeep(idea, stagedImage(a)))); };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey) || e.nativeEvent.isComposing) return;
    e.preventDefault();
    save();
  };

  return (
    <div ref={form} data-own-drop="" className="flex flex-col gap-1" onPaste={marks.onPaste} onKeyDown={onKey}>
      <AttachmentChips items={attach.items} onRemove={marks.remove} onInsert={marks.insert} onDraw={attach.redraw} onUndoDraw={attach.undoDraw} />
      <textarea ref={area} aria-label={t.edit} autoFocus rows={4} value={text} onChange={(e) => setText(e.target.value)}
        onFocus={marks.onFocus} onCompositionStart={marks.onCompositionStart} onCompositionEnd={marks.onCompositionEnd} className={`${FIELD} py-1.5`} />
      {(refused || attach.notice || why) && <p role="alert" className="px-2 text-xs text-tone-danger-fg">{[refused, attach.notice, why].filter(Boolean).join(" ")}</p>}
      <div className="flex flex-wrap items-center gap-1">
        <input ref={file} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden onChange={(e) => { marks.add([...(e.target.files ?? [])]); e.target.value = ""; }} />
        <button type="button" className={`${BTN} gap-1`} onClick={() => file.current?.click()}><ImagePlus aria-hidden className="size-3.5" />{t.add}</button>
        <button type="button" className={`${BTN} ml-auto`} onClick={onCancel}>{t.cancel}</button>
        <button type="button" className={BTN} disabled={off} onClick={save}>{t.save}</button>
      </div>
    </div>
  );
}
