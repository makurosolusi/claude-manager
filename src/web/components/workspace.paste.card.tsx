import { useEffect, useId, useRef, useState } from "react";
import { Check, Copy, FileText, Pencil, X } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { focusInitial } from "@/lib/dialog.focus.ts";
import { fmtInt } from "@/lib/format.ts";
import type { PastedCard } from "@/lib/pasted.cards.use.ts";
import { firstLine, lineCount } from "../../attachments/pasted.text.ts";
import { words } from "../../lang/lang.ts";

// A long pasted text as a card: in the attachment row of the message box, and under his words once sent.

const SAY = words(
  {
    name: "Pasted text", lines: (n: number) => `${fmtInt(n)} lines`, chars: (n: number) => `${fmtInt(n)} ${n === 1 ? "character" : "characters"}`,
    open: (line: string) => `Open pasted text: ${line}`, edit: (line: string) => `Open and edit pasted text: ${line}`, remove: "Remove", removeOf: (line: string) => `Remove pasted text: ${line}`,
    done: "Done", put: "Put in the message box", copy: "Copy", copied: "Copied", noCopy: "Could not copy. Select the text and copy it.", close: "Close",
  },
  {
    name: "Teks tempelan", lines: (n) => `${fmtInt(n)} baris`, chars: (n) => `${fmtInt(n)} karakter`,
    open: (line) => `Buka teks tempelan: ${line}`, edit: (line) => `Buka dan edit teks tempelan: ${line}`, remove: "Hapus", removeOf: (line) => `Hapus teks tempelan: ${line}`,
    done: "Selesai", put: "Taruh di kotak pesan", copy: "Salin", copied: "Tersalin", noCopy: "Tidak bisa menyalin. Pilih teksnya lalu salin.", close: "Tutup",
  },
);

/** As much of a line as a card or a screen reader needs; the card cuts it with "…" itself. */
const NAMED_CHARS = 120;
const nameOf = (text: string): string => firstLine(text).slice(0, NAMED_CHARS) || SAY().name;
/** "120 lines", or for one long line "4,812 characters". */
export const sizeOf = (text: string): string => { const n = lineCount(text); return n > 1 ? SAY().lines(n) : SAY().chars([...text].length); };

const ACT = "max-sm:min-h-11";

/** `edits`: it opens to be changed, which the pencil says before he presses. */
function Face({ text, edits, onOpen }: { text: string; edits?: boolean; onOpen: () => void }) {
  const name = nameOf(text);
  return (
    <button type="button" aria-haspopup="dialog" aria-label={(edits ? SAY().edit : SAY().open)(name)} onClick={onOpen} className="flex min-h-8 min-w-0 items-center gap-1.5 rounded-md px-1 text-left text-xs outline-hidden hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11">
      <FileText aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="flex min-w-0 flex-col leading-4">
        <span className="max-w-40 truncate font-medium">{name}</span>
        <span className="text-muted-foreground">{sizeOf(text)}</span>
      </span>
      {edits && <Pencil aria-hidden className="ml-1 size-3.5 shrink-0 text-muted-foreground" />}
    </button>
  );
}

/** The app's modal with the whole text. With `onChange` he edits it (closing keeps the edit), else he reads and copies it. */
function PasteDialog({ text, onClose, onChange, onPut, onRemove }: { text: string; onClose: () => void; onChange?: (text: string) => void; onPut?: () => void; onRemove?: () => void }) {
  const t = SAY();
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [copied, setCopied] = useState<boolean | null>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d || d.open) return;
    d.showModal();
    focusInitial(d);
  }, []);
  const copy = () => {
    navigator.clipboard.writeText(text).then(() => setCopied(true), (e: unknown) => { console.warn(`copy pasted text: ${(e as Error).message}`); setCopied(false); });
  };
  return (
    <dialog ref={ref} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); onClose(); }}
      className="m-auto h-[min(40rem,calc(100dvh-2rem))] w-[min(48rem,calc(100vw-1rem))] rounded-lg border border-border bg-card p-4 text-left text-base whitespace-normal text-card-foreground shadow-lg backdrop:bg-black/50">
      <div className="flex h-full min-h-0 flex-col gap-3">
        <div className="flex items-center gap-2">
          <h2 id={id} className="text-base font-semibold">{t.name}</h2>
          <span className="text-xs text-muted-foreground">{sizeOf(text)}</span>
          <button type="button" aria-label={t.close} onClick={onClose} className="ml-auto inline-flex size-8 items-center justify-center rounded-md outline-hidden hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11"><X aria-hidden className="size-4" /></button>
        </div>
        <textarea aria-label={t.name} value={text} readOnly={!onChange} onChange={(e) => onChange?.(e.target.value)}
          className="min-h-0 w-full flex-1 resize-none rounded-md border border-input bg-transparent px-3 py-2 text-base outline-hidden focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:text-sm" />
        {copied === false && <p role="alert" className="text-xs text-tone-danger-fg">{t.noCopy}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          {onRemove && <Button type="button" variant="ghost" onClick={onRemove} className={`mr-auto ${ACT}`}>{t.remove}</Button>}
          {onPut && <Button type="button" variant="outline" onClick={onPut} className={ACT}>{t.put}</Button>}
          {!onChange && <Button type="button" variant="outline" onClick={copy} className={ACT}>{copied ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}{copied ? t.copied : t.copy}</Button>}
          <Button type="button" onClick={onClose} className={ACT}>{t.done}</Button>
        </div>
      </div>
    </dialog>
  );
}

export interface CardActions {
  onEditCard: (key: number, text: string) => void;
  /** Moves the card's text into the message box. */
  onPutCard: (key: number) => void;
  onRemoveCard: (key: number) => void;
}

/** One card of the message being written, as a chip of the attachment row. */
export function PasteChip({ card, onEditCard, onPutCard, onRemoveCard }: { card: PastedCard } & CardActions) {
  const [open, setOpen] = useState(false);
  // An emptied card has nothing to send: it goes when he closes it.
  const close = () => { setOpen(false); if (!card.text.trim()) onRemoveCard(card.key); };
  return (
    <li className="flex shrink-0 items-center gap-1 rounded-lg bg-foreground/[0.06] p-0.5 text-xs" data-pasted="">
      <Face text={card.text} edits onOpen={() => setOpen(true)} />
      <button type="button" aria-label={SAY().removeOf(nameOf(card.text))} onClick={() => onRemoveCard(card.key)} className="inline-flex size-7 items-center justify-center rounded-md outline-hidden hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11">
        <X aria-hidden className="size-3.5" />
      </button>
      {open && <PasteDialog text={card.text} onClose={close} onChange={(text) => onEditCard(card.key, text)} onPut={() => { setOpen(false); onPutCard(card.key); }} onRemove={() => { setOpen(false); onRemoveCard(card.key); }} />}
    </li>
  );
}

function SentCard({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="flex min-w-0 rounded-lg bg-foreground/[0.06] p-0.5 whitespace-normal">
      <Face text={text} onOpen={() => setOpen(true)} />
      {open && <PasteDialog text={text} onClose={() => setOpen(false)} />}
    </span>
  );
}

/** The cards of a sent message, under his words. */
export const SentCards = ({ texts }: { texts: readonly string[] }) => (
  <span className="flex flex-wrap justify-end gap-1 not-first:mt-1">{texts.map((text, i) => <SentCard key={i} text={text} />)}</span>
);
