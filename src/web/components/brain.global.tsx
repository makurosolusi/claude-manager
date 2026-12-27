import { Fragment, useState } from "react";
import { Globe, Plus, ScrollText, Sparkles } from "lucide-react";
import { ItemEditor } from "@/components/brain.item.tsx";
import { NoteRow } from "@/components/brain.note.row.tsx";
import { useManagerLabel } from "@/components/notes.author.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { PaginatedList } from "@/components/paginated.list.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { GlobalBrainApi } from "@/lib/brain.global.client.ts";
import { approverText, budgetLine, conflictsText, DIGEST_TITLE, GLOBAL_EMPTY_TEXT, isUnverified, replacesText, SUGGESTED_TITLE, sourceText } from "@/lib/brain.global.model.ts";
import { digestLine, recentlyExpired, type MemoryItem } from "../../brain/brain.memory.types.ts";
import { useGlobalNotes, type GlobalNotesState } from "@/lib/brain.global.use.ts";
import { words } from "../../lang/lang.ts";

interface ViewProps {
  s: GlobalNotesState;
  readOnly: boolean;
  /** Null when no project is open: no "Move to this project". */
  brainKey: string | null;
}

const SAY = words(
  {
    stale: (n: number) => `${n} stale (file changed)`, contradicting: (n: number) => `${n} contradicting`, start: "Start-of-session notes:", undo: "Undo",
    title: "Notes for every project", noun: "notes", confirm: "Confirm", replaced: (what: string) => `Replaced ${what}`, newNote: "New note for every project", add: "Add note",
    evidence: (what: string) => `Evidence: ${what}`, promote: "Promote", dismiss: "Dismiss", expired: "expired", retry: "Retry",
  },
  {
    stale: (n) => `${n} usang (file berubah)`, contradicting: (n) => `${n} bertentangan`, start: "Catatan di awal session:", undo: "Batalkan",
    title: "Catatan untuk semua proyek", noun: "catatan", confirm: "Konfirmasi", replaced: (what) => `Menggantikan ${what}`, newNote: "Catatan baru untuk semua proyek", add: "Tambah catatan",
    evidence: (what) => `Bukti: ${what}`, promote: "Pakai", dismiss: "Abaikan", expired: "kedaluwarsa", retry: "Coba lagi",
  },
);

/** " · 2 stale · 1 contradicting" after the budget line; "" when every note is fine. */
const brainFlags = (b: { stale?: number; contradictions?: number }) =>
  [b.stale ? SAY().stale(b.stale) : "", b.contradictions ? SAY().contradicting(b.contradictions) : ""].filter(Boolean).map((t) => ` · ${t}`).join("");

/** The Global tab: budget line, Saved · Undo, notes, add, and the summarizer's suggestions with Promote / Dismiss. */
export function GlobalNotesView({ s, readOnly, brainKey }: ViewProps) {
  const [adding, setAdding] = useState(false);
  const manager = useManagerLabel();
  const v = s.view;
  return (
    <div className="flex flex-col gap-4">
      {v?.budget && <p className="text-[13px] text-muted-foreground tabular-nums">{SAY().start} {budgetLine(v.budget)}{brainFlags(v.budget)}</p>}
      {s.notice && (
        <NoticeBar tone="success" onClose={s.closeNotice}>
          <span className="inline-flex flex-wrap items-center gap-2">
            {s.notice.text}
            {s.notice.undo && <Button size="xs" variant="outline" className="max-sm:min-h-11" onClick={s.undo}>{SAY().undo}</Button>}
          </span>
        </NoticeBar>
      )}
      {s.error && <p role="alert" className="text-sm break-words text-tone-danger-fg">{s.error}{s.retry && <> <Button size="xs" variant="outline" className="max-sm:min-h-11" onClick={s.retry}>{SAY().retry}</Button></>}</p>}
      <section aria-labelledby="brain-global" className="rounded-lg bg-card p-4">
        <h2 id="brain-global" className="flex items-center gap-1.5 text-sm font-semibold"><Globe aria-hidden className="size-4 shrink-0 text-muted-foreground" />{SAY().title}</h2>
        {v && !v.items.length && <p className="py-2 text-sm text-muted-foreground">{GLOBAL_EMPTY_TEXT}</p>}
        {v && v.items.length > 0 && (
          <ul className="mt-1 flex flex-col gap-1">
            <PaginatedList items={v.items} noun={SAY().noun} inList render={(item) => (
              <Fragment key={item.id}>
                <NoteRow item={item} readOnly={readOnly} disabled={s.stale} onSave={(t) => s.edit(item, t)} onRemove={() => s.remove(item)} onPin={(p) => s.pin(item, p)}
                  {...(brainKey ? { onMove: () => s.move(item) } : {})} />
                <li data-approver="" className="flex flex-wrap items-center gap-2 py-1.5 pl-2 text-xs text-muted-foreground">
                  <span>{approverText(item)}</span>
                  {isUnverified(item) && !readOnly && <Button size="xs" variant="outline" className="max-sm:min-h-11" disabled={s.stale} onClick={() => s.confirm(item)}>{SAY().confirm}</Button>}
                  {[item.replaces ? SAY().replaced(item.replaces) : null,conflictsText(item, [...v.items, ...v.candidates])].filter(Boolean).map((line) => (
                    <span key={line} className="basis-full break-words">{line}</span>
                  ))}
                </li>
              </Fragment>
            )} />
          </ul>
        )}
        {!readOnly && (adding ? (
          <ItemEditor label={SAY().newNote}onSave={async (t) => { const err = await s.add(t); if (!err) setAdding(false); return err; }} onCancel={() => setAdding(false)} />
        ) : (
          <Button size="sm" variant="ghost" className="mt-1 w-fit max-sm:min-h-11" disabled={s.stale} onClick={() => setAdding(true)}><Plus aria-hidden /> {SAY().add}</Button>
        ))}
      </section>
      {v && v.candidates.length > 0 && (
        <section aria-labelledby="brain-suggested" className="rounded-lg bg-card p-4">
          <h2 id="brain-suggested" className="flex items-center gap-1.5 text-sm font-semibold"><Sparkles aria-hidden className="size-4 shrink-0 text-muted-foreground" />{SUGGESTED_TITLE}</h2>
          <ul className="mt-1 flex flex-col gap-1">
            {v.candidates.map((c) => (
              <li key={c.id} className="flex min-w-0 flex-wrap items-center gap-2 py-1.5">
                <span className="min-w-0 basis-full text-sm break-words sm:basis-0 sm:flex-1">{c.text}</span>
                <span className="text-xs text-muted-foreground">{sourceText(c, manager)} · <RelativeTime iso={c.createdAt} /></span>
                {[c.evidence ? SAY().evidence(c.evidence) : null,replacesText(c, v.items), conflictsText(c, [...v.items, ...v.candidates])].filter(Boolean).map((line) => (
                  <p key={line} className="basis-full text-xs break-words text-muted-foreground">{line}</p>
                ))}
                {!readOnly && (
                  <span className="flex gap-2">
                    <Button size="sm" variant="outline" className="max-sm:min-h-11" disabled={s.stale} onClick={() => s.decide(c, true)}>{SAY().promote}</Button>
                    <Button size="sm" variant="ghost" className="max-sm:min-h-11" disabled={s.stale} onClick={() => s.decide(c, false)}>{SAY().dismiss}</Button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {v && <ProfileDigest candidates={v.candidates.length} expired={recentlyExpired(v.expired, Date.now())} />}
    </div>
  );
}

/** The weekly digest: how many suggestions wait and which expired undecided this week. Nothing here blocks work. */
function ProfileDigest({ candidates, expired }: { candidates: number; expired: MemoryItem[] }) {
  const manager = useManagerLabel();
  const line = digestLine(candidates, expired.length);
  if (!line) return null;
  return (
    <section aria-labelledby="brain-digest" className="rounded-lg bg-card p-4">
      <h2 id="brain-digest" className="flex items-center gap-1.5 text-sm font-semibold"><ScrollText aria-hidden className="size-4 shrink-0 text-muted-foreground" />{DIGEST_TITLE}</h2>
      <p className="mt-1 text-xs text-muted-foreground">{line}</p>
      {expired.length > 0 && (
        <ul className="mt-1 flex flex-col gap-1">
          {expired.map((c) => (
            <li key={c.id} className="flex min-w-0 flex-wrap items-center gap-2 py-1.5 text-sm">
              <span className="min-w-0 basis-full break-words text-muted-foreground sm:basis-0 sm:flex-1">{c.text}</span>
              <span className="text-xs text-muted-foreground">{sourceText(c, manager)} · {SAY().expired} <RelativeTime iso={c.expiredAt!} /></span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The Global tab, loading its own data. `onProjectChange` reloads the project tab after a move. */
export function GlobalNotes({ brainKey, readOnly, api, onProjectChange }: { brainKey: string | null; readOnly: boolean; api?: GlobalBrainApi; onProjectChange?: () => void }) {
  const s = useGlobalNotes(brainKey, api, onProjectChange);
  return <GlobalNotesView s={s} readOnly={readOnly} brainKey={brainKey} />;
}
