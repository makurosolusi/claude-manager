import { Fragment, useState } from "react";
import { Plus } from "lucide-react";
import { ItemEditor } from "@/components/brain.item.tsx";
import { NoteRow } from "@/components/brain.note.row.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { PaginatedList } from "@/components/paginated.list.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { GlobalBrainApi } from "@/lib/brain.global.client.ts";
import { approverText, budgetLine, conflictsText, GLOBAL_EMPTY_TEXT, isUnverified, replacesText, SUGGESTED_TITLE, sourceText } from "@/lib/brain.global.model.ts";
import { cn } from "@/lib/cn.ts";
import { useGlobalNotes, type GlobalNotesState } from "@/lib/brain.global.use.ts";

interface ViewProps {
  s: GlobalNotesState;
  readOnly: boolean;
  /** Null when no project is open: no "Move to this project". */
  brainKey: string | null;
}

/** " · 2 stale · 1 contradicting" after the budget line; "" when every note is fine. */
const brainFlags = (b: { stale?: number; contradictions?: number }) =>
  [b.stale ? `${b.stale} stale (file changed)` : "", b.contradictions ? `${b.contradictions} contradicting` : ""].filter(Boolean).map((t) => ` · ${t}`).join("");

/** The Global tab: budget line, Saved · Undo, notes, add, and the summarizer's suggestions with Promote / Dismiss. */
export function GlobalNotesView({ s, readOnly, brainKey }: ViewProps) {
  const [adding, setAdding] = useState(false);
  const v = s.view;
  return (
    <div className="flex flex-col gap-4">
      {v?.budget && <p className="text-[13px] text-muted-foreground tabular-nums">Start-of-session notes: {budgetLine(v.budget)}{brainFlags(v.budget)}</p>}
      {s.notice && (
        <NoticeBar tone="success" onClose={s.closeNotice}>
          <span className="inline-flex flex-wrap items-center gap-2">
            {s.notice.text}
            {s.notice.undo && <Button size="xs" variant="outline" className="max-sm:min-h-11" onClick={s.undo}>Undo</Button>}
          </span>
        </NoticeBar>
      )}
      {s.error && <p role="alert" className="text-sm break-words text-tone-danger-fg">{s.error}</p>}
      <section aria-labelledby="brain-global" className="rounded-lg border bg-card p-4">
        <h2 id="brain-global" className="text-sm font-semibold">Notes for every project</h2>
        {v && !v.items.length && <p className="py-2 text-sm text-muted-foreground">{GLOBAL_EMPTY_TEXT}</p>}
        {v && v.items.length > 0 && (
          <ul className="mt-1 flex flex-col divide-y">
            <PaginatedList items={v.items} noun="notes" inList render={(item) => (
              <Fragment key={item.id}>
                <NoteRow item={item} readOnly={readOnly} onSave={(t) => s.edit(item, t)} onRemove={() => s.remove(item)} onPin={(p) => s.pin(item, p)}
                  {...(brainKey ? { onMove: () => s.move(item) } : {})} />
                <li className={cn("-mt-1 flex flex-wrap items-center gap-2 pb-1.5 pl-2 text-xs", isUnverified(item) ? "text-tone-warning-fg" : "text-muted-foreground")}>
                  <span>{approverText(item)}</span>
                  {isUnverified(item) && !readOnly && <Button size="xs" variant="outline" className="max-sm:min-h-11" onClick={() => s.confirm(item)}>Confirm</Button>}
                </li>
              </Fragment>
            )} />
          </ul>
        )}
        {!readOnly && (adding ? (
          <ItemEditor label="New note for every project" onSave={async (t) => { const err = await s.add(t); if (!err) setAdding(false); return err; }} onCancel={() => setAdding(false)} />
        ) : (
          <Button size="sm" variant="ghost" className="mt-1 w-fit max-sm:min-h-11" onClick={() => setAdding(true)}><Plus aria-hidden /> Add note</Button>
        ))}
      </section>
      {v && v.candidates.length > 0 && (
        <section aria-labelledby="brain-suggested" className="rounded-lg border bg-card p-4">
          <h2 id="brain-suggested" className="text-sm font-semibold">{SUGGESTED_TITLE}</h2>
          <ul className="mt-1 flex flex-col divide-y">
            {v.candidates.map((c) => (
              <li key={c.id} className="flex min-w-0 flex-wrap items-center gap-2 py-1.5">
                <span className="min-w-0 basis-full text-sm break-words sm:basis-0 sm:flex-1">{c.text}</span>
                <span className="text-xs text-muted-foreground">{sourceText(c)} · <RelativeTime iso={c.createdAt} /></span>
                {[c.evidence ? `Evidence: ${c.evidence}` : null, replacesText(c, v.items), conflictsText(c, [...v.items, ...v.candidates])].filter(Boolean).map((line) => (
                  <p key={line} className="basis-full text-xs break-words text-muted-foreground">{line}</p>
                ))}
                {!readOnly && (
                  <span className="flex gap-2">
                    <Button size="sm" variant="outline" className="max-sm:min-h-11" onClick={() => s.decide(c, true)}>Promote</Button>
                    <Button size="sm" variant="ghost" className="max-sm:min-h-11" onClick={() => s.decide(c, false)}>Dismiss</Button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** The Global tab, loading its own data. `onProjectChange` reloads the project tab after a move. */
export function GlobalNotes({ brainKey, readOnly, api, onProjectChange }: { brainKey: string | null; readOnly: boolean; api?: GlobalBrainApi; onProjectChange?: () => void }) {
  const s = useGlobalNotes(brainKey, api, onProjectChange);
  return <GlobalNotesView s={s} readOnly={readOnly} brainKey={brainKey} />;
}
