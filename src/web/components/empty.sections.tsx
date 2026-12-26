import { words } from "../../lang/lang.ts";

const SAY = words(
  { empty: "Empty:", addTo: (s: string) => `Add to ${s}` },
  { empty: "Kosong:", addTo: (s) => `Tambah ke ${s}` },
);

interface Props<Id extends string> {
  items: readonly { id: Id; title: string; hint?: string }[];
  readOnly: boolean;
  /** The name that gets focus back, after its editor was cancelled. */
  focus: Id | null;
  onAdd: (id: Id) => void;
}

/** The empty sections of a brain as one line; each name adds the first note there. */
export function EmptySections<Id extends string>({ items, readOnly, focus, onAdd }: Props<Id>) {
  if (!items.length) return null;
  const t = SAY();
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 text-sm text-muted-foreground">
      <span>{t.empty}</span>
      {items.map((s, i) => (
        <span key={s.id} className="inline-flex items-center">
          {readOnly ? s.title.toLowerCase() : (
            <button type="button" autoFocus={s.id === focus} aria-label={t.addTo(s.title)} title={s.hint} onClick={() => onAdd(s.id)}
              className="rounded-sm text-foreground underline underline-offset-2 outline-hidden hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring max-sm:min-h-11">
              {s.title.toLowerCase()}
            </button>
          )}
          {i < items.length - 1 && ","}
        </span>
      ))}
    </p>
  );
}
