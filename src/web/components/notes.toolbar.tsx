import { useCallback, useEffect, useRef, useState } from "react";
import { Bold, Code, Code2, Heading1, Heading2, ImagePlus, Italic, Link2, List, ListChecks, ListOrdered, Quote, Redo2, Strikethrough, Table2, Undo2, X, type LucideIcon } from "lucide-react";
import type { EditorCommand, NotesEditorHandle } from "@/components/notes.editor.entry.ts";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { cn } from "@/lib/cn.ts";
import { fadeMask, scrollEdges, type Edges } from "@/lib/scroll.fade.ts";
import { words } from "../../lang/lang.ts";

type Tool = { cmd: EditorCommand | "link"; label: string; icon: LucideIcon };
const SAY = words(
  {
    undo: "Undo", redo: "Redo", h1: "Heading 1", h2: "Heading 2", bold: "Bold", italic: "Italic", strike: "Strikethrough", inlineCode: "Inline code", link: "Link",
    bullet: "Bulleted list", numbered: "Numbered list", todo: "Checklist", quote: "Quote", code: "Code block", table: "Table", image: "Image",
    address: "Link address", setLink: "Set link", remove: "Remove", cancel: "Cancel", toolbar: "Formatting",
  },
  {
    undo: "Batalkan", redo: "Ulangi", h1: "Judul 1", h2: "Judul 2", bold: "Tebal", italic: "Miring", strike: "Coret", inlineCode: "Kode sebaris", link: "Tautan",
    bullet: "Daftar berpoin", numbered: "Daftar bernomor", todo: "Daftar periksa", quote: "Kutipan", code: "Blok kode", table: "Tabel", image: "Gambar",
    address: "Alamat tautan", setLink: "Pasang tautan", remove: "Buang", cancel: "Tidak jadi", toolbar: "Format",
  },
);

/** The toolbar groups, in order; a gap separates them. */
const groups = (): readonly (readonly Tool[])[] => {
  const t = SAY();
  return [
    [{ cmd: "undo", label: t.undo, icon: Undo2 }, { cmd: "redo", label: t.redo, icon: Redo2 }],
    [{ cmd: "h1", label: t.h1, icon: Heading1 }, { cmd: "h2", label: t.h2, icon: Heading2 }],
    [{ cmd: "bold", label: t.bold, icon: Bold }, { cmd: "italic", label: t.italic, icon: Italic }, { cmd: "strike", label: t.strike, icon: Strikethrough }, { cmd: "inlineCode", label: t.inlineCode, icon: Code }, { cmd: "link", label: t.link, icon: Link2 }],
    [{ cmd: "bullet", label: t.bullet, icon: List }, { cmd: "numbered", label: t.numbered, icon: ListOrdered }, { cmd: "todo", label: t.todo, icon: ListChecks }],
    [{ cmd: "quote", label: t.quote, icon: Quote }, { cmd: "code", label: t.code, icon: Code2 }, { cmd: "table", label: t.table, icon: Table2 }, { cmd: "image", label: t.image, icon: ImagePlus }],
  ];
};

/** In place of the tools while a link is set: the address of the selected text's link, to set or remove. */
function LinkRow({ handle, onDone }: { handle: NotesEditorHandle; onDone: () => void }) {
  const [href, setHref] = useState(handle.linkHref() ?? "");
  const apply = () => { handle.setLink(href.trim() || null); onDone(); };
  const t = SAY();
  return (
    <form className="flex min-w-0 flex-1 items-center gap-1.5 pl-1" onSubmit={(e) => { e.preventDefault(); apply(); }} onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onDone(); } }}>
      <Input autoFocus value={href} onChange={(e) => setHref(e.target.value)} placeholder="https://…" aria-label={t.address} className="h-8 max-w-96 flex-1 max-sm:min-h-10" />
      <Button type="submit" size="sm">{t.setLink}</Button>
      {handle.linkHref() && <Button type="button" size="sm" variant="outline" onClick={() => { handle.setLink(null); onDone(); }}>{t.remove}</Button>}
      <Button type="button" size="icon-sm" variant="ghost" aria-label={t.cancel} title={t.cancel}className="max-sm:size-11" onClick={onDone}><X aria-hidden /></Button>
    </form>
  );
}

/** Formatting buttons for the open note, in one row; the row above the text shows them while he writes. Drawn again on every editor transaction, so the pressed states follow the cursor. */
export function NotesToolbar({ handle, disabled }: { handle: NotesEditorHandle | null; disabled: boolean }) {
  const [linking, setLinking] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState<Edges>({ start: true, end: true });
  const measure = useCallback(() => {
    const el = row.current;
    if (!el) return;
    const next = scrollEdges(el.scrollLeft, el.clientWidth, el.scrollWidth);
    setEdges((p) => (p.start === next.start && p.end === next.end ? p : next));
  }, []);
  useEffect(() => {
    measure();
    const el = row.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure, linking]); // the link row takes the place of the tools, so they come back as a new row
  // The mask only applies where the toolbar can scroll sideways (a narrow editor); a wide row has both edges reached, so it is undefined.
  const mask = fadeMask(edges);
  if (linking && handle) return <LinkRow handle={handle} onDone={() => { setLinking(false); handle.focus(); }} />;
  return (
    <div ref={row} onScroll={measure} role="toolbar" aria-label={SAY().toolbar}style={{ maskImage: mask, WebkitMaskImage: mask }} className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none]">
      {groups().map((g, i) => (
        <div key={i} className={cn("flex flex-none items-center gap-0.5", i > 0 && "ml-1 border-l pl-1")}>
          {g.map((t) => {
            const on = !!handle?.isActive(t.cmd);
            return (
              <Button key={t.cmd} type="button" variant={on ? "secondary" : "ghost"} size="icon-sm" className="max-sm:size-11" aria-label={t.label} aria-pressed={on} title={t.label} disabled={disabled || !handle}
                onMouseDown={(e) => e.preventDefault()} onClick={() => (t.cmd === "link" ? setLinking(true) : handle?.run(t.cmd))}>
                <t.icon aria-hidden />
              </Button>
            );
          })}
        </div>
      ))}
    </div>
  );
}
