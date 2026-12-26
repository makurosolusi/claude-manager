import { useState } from "react";
import { Globe, Pin, PinOff, X } from "lucide-react";
import { BRAIN_CAPS, type BrainItem } from "../../brain/brain.types.ts";
import { RelativeTime } from "@/components/relative.time.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { SOURCE_LABEL } from "@/lib/brain.model.ts";
import { cn } from "@/lib/cn.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    save: "Save", cancel: "Cancel", pinned: "Pinned", unpin: "Unpin item", pin: "Pin item", text: "Item text", edit: "Edit",
    everywhere: "Use in every project", remove: "Remove item",
  },
  {
    save: "Simpan", cancel: "Tidak jadi", pinned: "Disematkan", unpin: "Lepas sematan catatan", pin: "Sematkan catatan", text: "Isi catatan", edit: "Ubah",
    everywhere: "Pakai di semua proyek", remove: "Hapus catatan",
  },
);

const TAP = "max-sm:size-11";
const LINK_FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

interface EditorProps {
  initial?: string;
  label: string;
  /** Saves the text; resolves with an error message, or null on success (which closes the editor). */
  onSave: (text: string) => Promise<string | null>;
  onCancel: () => void;
}

/** One-line text editor: Enter saves, Esc cancels. Brain text is only ever a text node or an input value, never HTML. */
export function ItemEditor({ initial = "", label, onSave, onCancel }: EditorProps) {
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    const clean = text.trim();
    if (!clean || clean === initial) return onCancel();
    setBusy(true);
    const err = await onSave(clean);
    setBusy(false);
    if (err) setError(err);
  };
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          autoFocus
          aria-label={label}
          value={text}
          maxLength={BRAIN_CAPS.itemChars}
          disabled={busy}
          className="min-w-48 flex-1 max-sm:min-h-11"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void save();
            else if (e.key === "Escape") onCancel();
          }}
        />
        <Button size="sm" disabled={busy} className="max-sm:min-h-11" onClick={() => void save()}>{SAY().save}</Button>
        <Button size="sm" variant="ghost" disabled={busy} className="max-sm:min-h-11" onClick={onCancel}>{SAY().cancel}</Button>
      </div>
      {error && <p role="alert" className="text-xs break-words text-tone-danger-fg">{error}</p>}
    </div>
  );
}

interface RowProps {
  item: BrainItem;
  readOnly: boolean;
  onSave: (text: string) => Promise<string | null>;
  onRemove: () => void;
  onPin: (pinned: boolean) => void;
  /** Moves the item to the global notes; absent = no button. */
  onMove?: () => void;
}

/** One bullet: pin toggle, text (click to edit), source badge, age, move to global, remove. Read-only shows a pin mark and no buttons. */
export function BrainItemRow({ item, readOnly, onSave, onRemove, onPin, onMove }: RowProps) {
  const [editing, setEditing] = useState(false);
  const pinned = item.pinned === true;
  const t = SAY();
  return (
    <li className="flex min-w-0 items-start gap-2 py-1.5">
      {readOnly ? (
        pinned && <Pin aria-label={t.pinned} className="mt-1 size-3.5 shrink-0 text-muted-foreground" />
      ) : (
        <Button size="icon-sm" variant="ghost" aria-label={pinned ? t.unpin : t.pin} aria-pressed={pinned} className={TAP} onClick={() => onPin(!pinned)}>
          {pinned ? <PinOff aria-hidden /> : <Pin aria-hidden />}
        </Button>
      )}
      {editing ? (
        <ItemEditor initial={item.text} label={t.text} onSave={async (text) => { const err = await onSave(text); if (!err) setEditing(false); return err; }} onCancel={() => setEditing(false)} />
      ) : (
        <>
          {readOnly ? (
            <span className="min-w-0 flex-1 py-1 text-sm break-words">{item.text}</span>
          ) : (
            <button type="button" title={t.edit} className={cn("min-h-11 min-w-0 flex-1 rounded-sm py-1 text-left text-sm break-words hover:bg-surface-hover sm:min-h-8", LINK_FOCUS)} onClick={() => setEditing(true)}>
              {item.text}
            </button>
          )}
          <span className="mt-1.5 flex shrink-0 flex-col items-end gap-0.5 text-xs text-muted-foreground sm:flex-row sm:items-center sm:gap-2">
            <span className="rounded-sm bg-foreground/[0.06] px-1.5">{SOURCE_LABEL[item.src]}</span>
            <RelativeTime iso={item.at} clock />
          </span>
          {!readOnly && onMove && (
            <Button size="icon-sm" variant="ghost" aria-label={t.everywhere} title={t.everywhere} className={TAP} onClick={onMove}><Globe aria-hidden /></Button>
          )}
          {!readOnly && (
            <Button size="icon-sm" variant="ghost" aria-label={t.remove} className={TAP} onClick={onRemove}><X aria-hidden /></Button>
          )}
        </>
      )}
    </li>
  );
}
