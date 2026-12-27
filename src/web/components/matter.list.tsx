import { useLayoutEffect, useRef, useState } from "react";
import { CornerUpRight } from "lucide-react";
import { ImageGrid } from "@/components/chat.images.tsx";
import { Button } from "@/components/ui/button.tsx";
import { askLocate } from "@/lib/chat.locate.ts";
import { cn } from "@/lib/cn.ts";
import { previewWords } from "@/lib/chat.reply.ts";
import { fmtTime } from "@/lib/format.ts";
import { isChatPath, parseHash } from "@/lib/hash.route.ts";
import { fullDate } from "@/lib/requests.words.ts";
import { words } from "../../lang/lang.ts";
import type { Piece } from "../../tasks/matter.line.ts";

// The messages of a matter, as they are sent: who said each, when, and the words.

const SAY = words(
  {
    list: "Messages that go along", you: "You", manager: "Manager", shortened: "shortened", more: "Show more", less: "Show less",
    jump: (start: string) => `Go to that message: ${start}`, takeOut: "Take out", putBack: "Put back", about: (act: string, start: string) => `${act}: ${start}`,
    noWords: "No words (a picture or file)",
    left: (n: number) => (n === 1 ? "1 older message left out" : `${n} older messages left out`),
  },
  {
    list: "Pesan yang ikut", you: "Anda", manager: "Manager", shortened: "dipersingkat", more: "Selengkapnya", less: "Ringkas",
    jump: (start) => `Ke pesan itu: ${start}`, takeOut: "Keluarkan", putBack: "Kembalikan", about: (act, start) => `${act}: ${start}`,
    noWords: "Tanpa kata (gambar atau file)",
    left: (n) => `${n} pesan lama tidak ikut`,
  },
);

/** Longer words than this, or more lines than three, get "Show more". */
const LONG_CHARS = 160;
/** Enough of a message to know it by in a button's name. */
const NAMED_CHARS = 60;

/** A 44 px target on a phone or a touch screen; the negative margin keeps its row as low as what it shows. */
const TAP = "max-sm:min-h-11 [@media(hover:none)]:min-h-11";
const TAP_IN_HEAD = `${TAP} max-sm:-my-3.5 [@media(hover:none)]:-my-3.5`;
const TAP_UNDER = `${TAP} max-sm:-my-2.5 [@media(hover:none)]:-my-2.5`;

export interface MatterListProps {
  id?: string;
  pieces: readonly Piece[];
  left: number;
  /** Ids of the pieces he took out; with `onToggle` each piece can be taken out and put back. */
  out?: readonly string[];
  onToggle?: (id: string) => void;
  /** The list lies over the chat, above its `relative` parent, so opening it moves nothing; it opens at its newest message. */
  floating?: boolean;
  /** Runs before the chat jumps to a piece's message, so a floating list can get out of its way. */
  onJump?: () => void;
}

const FLOATING = "absolute inset-x-0 bottom-full z-20 mb-1 max-h-[45dvh] rounded-md border bg-background p-2 shadow-lg outline-hidden";

function Item({ piece: p, out, last, onToggle, onJump }: { piece: Piece; out: boolean; last: boolean; onToggle?: (id: string) => void; onJump?: () => void }) {
  const t = SAY();
  const [open, setOpen] = useState(false);
  const said = previewWords(p.text);
  const start = said.slice(0, NAMED_CHARS);
  const long = said.length > LONG_CHARS || p.text.trim().split("\n").length > 3;
  // A block read back carries the local time as written, with a space; the host sends ISO.
  const at = p.at ? Date.parse(p.at.replace(" ", "T")) : NaN;
  // Only a chat page can show the message.
  const jumps = typeof location !== "undefined" && isChatPath(parseHash(location.hash).path);
  return (
    <li data-piece={p.id} className="flex min-w-0 flex-col gap-0.5 rounded-md bg-foreground/[0.04] px-2.5 py-1.5">
      <div data-head="" className="flex min-w-0 items-center gap-1">
        <p className="flex min-w-0 flex-1 items-center gap-x-1.5 whitespace-nowrap text-xs text-muted-foreground">
          <span className="flex-none font-medium text-foreground">{p.mine ? t.you : t.manager}</span>
          {!Number.isNaN(at) && <span className="flex-none" title={fullDate(at)}>{fmtTime(at)}</span>}
          {p.cut && <span className="min-w-0 truncate" title={t.shortened}>({t.shortened})</span>}
        </p>
        {/* Above the words, which the taller targets reach into. */}
        <span className="relative flex flex-none items-center gap-1">
          {jumps && <Button type="button" size="icon-xs" variant="ghost" className={`${TAP_IN_HEAD} max-sm:min-w-11 [@media(hover:none)]:min-w-11`} aria-label={t.jump(start)} title={t.jump(start)} onClick={() => { onJump?.(); askLocate({ kind: "msg", id: p.id, words: p.text }); }}><CornerUpRight aria-hidden /></Button>}
          {onToggle && !last && <Button type="button" size="xs" variant="ghost" className={TAP_IN_HEAD} aria-label={t.about(out ? t.putBack : t.takeOut, start || t.noWords)} onClick={() => onToggle(p.id)}>{out ? t.putBack : t.takeOut}</Button>}
        </span>
      </div>
      <p className={`min-w-0 break-words text-sm [overflow-wrap:anywhere] ${open ? "whitespace-pre-wrap" : "line-clamp-3"} ${out ? "opacity-50" : ""}`}>
        {said ? (open ? p.text : said) : !p.images && <span className="text-muted-foreground">{t.noWords}</span>}
      </p>
      {p.images && <div className={out ? "opacity-50" : undefined}><ImageGrid images={p.images} owner={p.id} numbered /></div>}
      {long && <Button type="button" size="xs" variant="ghost" className={`${TAP_UNDER} relative self-start`} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? t.less : t.more}</Button>}
    </li>
  );
}

export function MatterList({ id, pieces, left, out = [], onToggle, floating, onJump }: MatterListProps) {
  const t = SAY();
  const kept = pieces.filter((p) => !out.includes(p.id));
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (floating && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [floating]);
  return (
    // On a phone the writing box stays on screen below it; the padding leaves the outer targets their full height.
    // Why the tabIndex: a click on its words keeps the focus here, so Esc still reaches the strip.
    <div ref={box} id={id} tabIndex={floating ? -1 : undefined} className={cn("flex max-h-[40vh] min-w-0 flex-col gap-1 overflow-y-auto overflow-x-hidden p-0.5", floating ? FLOATING : "max-sm:max-h-[26dvh] max-sm:py-2")}>
      <ul aria-label={t.list} className="flex min-w-0 flex-col gap-1">
        {pieces.map((p) => <Item key={p.id} piece={p} out={out.includes(p.id)} last={!!onToggle && kept.length === 1 && kept[0] === p} onToggle={onToggle} onJump={onJump} />)}
      </ul>
      {left > 0 && <p className="px-2.5 text-xs text-muted-foreground">{t.left(left)}</p>}
    </div>
  );
}
