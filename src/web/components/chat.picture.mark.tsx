import { createContext, Fragment, useContext, useState, type ReactNode } from "react";
import { splitMarks } from "../../attachments/picture.marks.ts";
import { words } from "../../lang/lang.ts";
import { UseAgain, viewableImages } from "@/components/chat.images.tsx";
import { Lightbox } from "@/components/chat.lightbox.tsx";
import { useDeletedMarks } from "@/lib/attachments.deleted.ts";
import { NO_PICTURES, type Pictures, type PictureSource } from "@/lib/picture.trail.ts";

/** The pictures a mark can mean in the text below; empty (the default) leaves every "[Image 1]" as plain text. */
export const PictureContext = createContext<Pictures>(NO_PICTURES);

/** The 44 px target on phones is a layer around the word, so the line keeps its height. */
const MARK = "relative cursor-pointer rounded-md border bg-background/70 px-1.5 align-baseline text-[0.9em] leading-5 font-medium whitespace-nowrap text-foreground outline-hidden hover:border-ring/60 hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:after:absolute max-sm:after:-inset-x-1 max-sm:after:-inset-y-3 max-sm:after:content-['']";

const SAY = words({ open: (n: number) => `Open image ${n}` }, { open: (n) => `Buka gambar ${n}` });

/** A mark as a small button; `text` is the mark as typed, shown without its brackets. */
export function MarkButton({ n, text, onOpen }: { n: number; text: string; onOpen: () => void }) {
  return <button type="button" aria-label={SAY().open(n)} onClick={onOpen} className={MARK}>{text.slice(1, -1)}</button>;
}

function PictureMark({ n, text, source }: { n: number; text: string; source: PictureSource }) {
  const [open, setOpen] = useState(false);
  const viewable = viewableImages(source.images, source.owner, useDeletedMarks());
  const start = viewable.findIndex((v) => v.at === source.index);
  if (start < 0) return text; // deleted or missing: nothing to open
  return (
    <>
      <MarkButton n={n} text={text} onOpen={() => setOpen(true)} />
      {open && <Lightbox images={viewable} start={start} onClose={() => setOpen(false)} actions={(_, i) => viewable[i] && <UseAgain picture={viewable[i]} onUsed={() => setOpen(false)} />} />}
    </>
  );
}

/** Text whose picture marks open their picture; `children` renders the words between them. */
export function PictureText({ text, children }: { text: string; children: (words: string) => ReactNode }) {
  const pictures = useContext(PictureContext);
  return splitMarks(text, (n) => pictures.has(n)).map((p, i) =>
    p.n ? <PictureMark key={i} n={p.n} text={p.text} source={pictures.get(p.n)!} /> : <Fragment key={i}>{children(p.text)}</Fragment>);
}
