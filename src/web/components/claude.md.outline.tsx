import { ListTree } from "lucide-react";

export interface OutlineItem { level: 1 | 2 | 3; text: string; /** 0-based source line */ line: number }

/** Headings level 1 to 3 in source order; `#` lines inside fenced code are skipped. */
export function extractOutline(text: string): OutlineItem[] {
  const out: OutlineItem[] = [];
  let fenced = false;
  text.split("\n").forEach((l, line) => {
    if (l.trimStart().startsWith("```")) fenced = !fenced;
    const m = fenced ? null : /^(#{1,3})\s+(.+?)\s*#*$/.exec(l);
    if (m) out.push({ level: m[1]!.length as 1 | 2 | 3, text: m[2]!, line });
  });
  return out;
}

const PAD = ["", "pl-0", "pl-3", "pl-6"];

/** Heading list of one file; picking one reports its source line so the editor or preview can scroll there. */
export function Outline({ items, onPick }: { items: OutlineItem[]; onPick: (line: number) => void }) {
  return (
    <nav aria-label="Outline" className="flex flex-col gap-1 text-sm">
      <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><ListTree aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />Outline</h3>
      {items.length === 0 ? <p className="text-xs text-muted-foreground">No headings yet.</p> : (
        <ul>
          {items.map((it) => (
            <li key={it.line} className={PAD[it.level]}>
              <button type="button" onClick={() => onPick(it.line)} className="w-full truncate rounded-sm py-0.5 text-left hover:underline max-sm:min-h-11">{it.text}</button>
            </li>
          ))}
        </ul>
      )}
    </nav>
  );
}
