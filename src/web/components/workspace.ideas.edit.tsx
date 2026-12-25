import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ImagePlus } from "lucide-react";
import { AttachmentChips } from "@/components/workspace.attach.chips.tsx";
import { BTN, FIELD } from "@/components/workspace.ideas.styles.ts";
import { DRAFT_IMAGE_TTL_MS, type DraftImage } from "@/lib/chat.draft.ts";
import { withoutPicture } from "../../attachments/picture.marks.ts";
import { usePictureMarks } from "@/lib/picture.marks.use.ts";
import { isImage, stagedImage,useAttachments } from "@/lib/workspace.attach.ts";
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

/** True for an event React bubbles here from a portal (a picture viewer, the Draw editor): it did not happen on this element. */
export const fromPortal = (e: { target: EventTarget; currentTarget: EventTarget }): boolean => !(e.currentTarget as Node).contains(e.target as Node);

/** True when the drag is over an edit form: its files are that form's, not the message box's. */
export const overOwnDrop = (e: { clientX: number; clientY: number }): boolean =>
  document.elementsFromPoint?.(e.clientX, e.clientY).some((el) => el.closest("[data-own-drop]")) ?? false;

/** A stored picture the idea no longer holds may have been purged; naming one would refuse the whole save. */
async function purged(idea: Idea, images: readonly DraftImage[]): Promise<string[]> {
  const loose = images.filter((im) => im.id.startsWith(STORED) && !idea.pictures.some((p) => STORED + p.sha === im.id));
  const gone = await Promise.all(loose.map((im) => fetch(pictureUrl(im.id.slice(STORED.length))).then(
    (r) => (r.status === 404 ? im.id : null),
    (e: unknown) => { console.warn(`ideas: picture ${im.id} of idea ${idea.id} not checked: ${(e as Error).message}`); return null; },
  )));
  return gone.filter((id) => id !== null);
}

/** `onSave` answers with the id of an upload the server no longer has, when that is why nothing was saved. */
interface Props { idea: Idea; start: Editing; onCancel: () => void; onSave: (rev: number, text: string, pictures: IdeaPictureInput[]) => Promise<string | undefined> }

export function IdeaEditor({ idea, start, onCancel, onSave }: Props) {
  const t = SAY();
  const [text, setText] = useState(start.text);
  const [refused, setRefused] = useState<string | null>(null);
  const attach = useAttachments(idea.project);
  const form = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  /** Stored pictures found purged: shown to be added again, but left out of a save instead of holding it up. */
  const missing = useRef<string[]>([]);
  /** Marks the lost uploads of this opening of the form apart from those kept by an earlier one. */
  const [opening] = useState(() => Math.random().toString(36).slice(2));
  /** Only pictures: anything else is said, and never reaches the upload that would put it in the project. */
  const add = (files: readonly File[]) => {
    if (busy.current) return []; // what is added during a save would be lost with the form
    const others = files.filter((f) => !isImage(f));
    setRefused(others.length ? t.only(others.map((f) => f.name).join(", ")) : null);
    return attach.add(files.filter(isImage));
  };
  const marks = usePictureMarks({ box: area, text, setText, dictating: false, attach: { items: attach.items, remove: attach.remove, add } });

  const [ready, setReady] = useState(false);
  useEffect(() => {
    const images = startImages(idea, start);
    const show = (gone: string[]) => {
      missing.current = gone;
      attach.restore(images.map((im) => (gone.includes(im.id) ? { id: im.id, name: im.name, expired: true } : im)));
      setReady(true);
    };
    if (images.every((im) => !im.id.startsWith(STORED) || idea.pictures.some((p) => STORED + p.sha === im.id))) show([]);
    else void purged(idea, images).then(show);
  }, []);
  // Opened low in the list, or grown by a picture: bring the form into the part of the list on screen.
  useEffect(() => { form.current?.scrollIntoView?.({ block: "nearest" }); }, [ready, attach.items.length]);
  // Every picture is kept, in place: one still uploading or failed comes back as one to add again, its mark with it.
  const pictures = attach.items.map((a): DraftImage => {
    const done = a.status === "done" && a.id ? a : a.original?.id ? { ...a.original, name: a.name } : null; // the latter: its drawn copy is still going up
    return done ? stagedImage(done) : { id: a.expiredId ?? `lost:${opening}-${a.key}`, name: a.name, thumb: a.thumb, expired: true };
  });
  useEffect(() => {
    if (!ready) return;
    const before = readEdit(idea.id)?.images;
    const images = pictures.map((im) => {
      if (im.id.startsWith(STORED)) return { id: im.id }; // its name and preview come from the idea again
      return { ...im, at: before?.find((b) => b.id === im.id)?.at ?? Date.now() };
    });
    writeEdit(idea.id, { text, rev: start.rev, images });
  }, [ready, text, JSON.stringify(pictures)]);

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

  const skipped = (id: string | undefined) => !!id && missing.current.includes(id);
  const why = attach.items.some((a) => a.status === "error" && !skipped(a.expiredId)) ? t.failed : attach.uploading ? t.uploading : null;
  const done = attach.items.filter((a) => a.status === "done" && a.id);
  const off = saving || !ready || why !== null || (!text.trim() && !done.length);
  const hold = (on: boolean) => { busy.current = on; setSaving(on); };
  const save = () => {
    if (off) return;
    // A missing picture takes its mark along, so the numbers in the text still match what is saved.
    let said = text, n = 0, count = attach.items.length;
    for (const a of attach.items) {
      if (skipped(a.expiredId)) said = withoutPicture(said, n + 1, count--, true);
      else n++;
    }
    hold(true);
    void onSave(start.rev, said, done.map((a) => toKeep(idea, stagedImage(a)))).then((swept) => {
      if (swept) {
        // Those uploaded no later than the one refused are as old, so they are gone too.
        const images = readEdit(idea.id)?.images ?? [];
        const at = images.find((im) => im.id === swept)?.at ?? 0;
        attach.expire([swept, ...images.filter((im) => (im.at ?? Infinity) <= at).map((im) => im.id)]);
      }
      hold(false);
    });
  };
  const onKey = (e: KeyboardEvent) => {
    if (fromPortal(e) || e.key !== "Enter" || !(e.metaKey || e.ctrlKey) || e.nativeEvent.isComposing) return;
    e.preventDefault();
    save();
  };

  return (
    <div ref={form} data-own-drop="" onPaste={(e) => { if (!fromPortal(e)) marks.onPaste(e); }} onKeyDown={onKey}>
    <fieldset disabled={saving} className="flex min-w-0 flex-col gap-1">
      <AttachmentChips items={attach.items} onRemove={marks.remove} onInsert={marks.insert} onDraw={attach.redraw} onUndoDraw={attach.undoDraw} />
      <textarea ref={area} aria-label={t.edit} autoFocus rows={4} value={text} onChange={(e) => setText(e.target.value)}
        onFocus={marks.onFocus} onCompositionStart={marks.onCompositionStart} onCompositionEnd={marks.onCompositionEnd} className={`${FIELD} py-1.5`} />
      {/* Stays in sight while the list scrolls under it; -bottom-2 covers the list's own padding. */}
      <div className="sticky -bottom-2 flex flex-col gap-1 bg-card py-1">
        {(refused || attach.notice || why) && <p role="alert" className="px-2 text-xs text-tone-danger-fg">{[refused, attach.notice, why].filter(Boolean).join(" ")}</p>}
        <div className="flex flex-wrap items-center gap-1">
          <input ref={file} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden onChange={(e) => { marks.add([...(e.target.files ?? [])]); e.target.value = ""; }} />
          <button type="button" className={`${BTN} gap-1`} onClick={() => file.current?.click()}><ImagePlus aria-hidden className="size-3.5" />{t.add}</button>
          <button type="button" className={`${BTN} ml-auto`} onClick={onCancel}>{t.cancel}</button>
          <button type="button" className={BTN} disabled={off} onClick={save}>{t.save}</button>
        </div>
      </div>
    </fieldset>
    </div>
  );
}
