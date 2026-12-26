import { useEffect, useState } from "react";
import { History, X } from "lucide-react";
import type { NoteVersion } from "../../notes/notes.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { noteVersions } from "@/lib/notes.client.ts";
import { currentLang, words } from "../../lang/lang.ts";
import { whyFailed } from "@/lib/workspace.files.ts";
import { useNow } from "@/lib/now.ts";
import { stampOf, stampText } from "@/lib/stamp.ts";

const SAY = words(
  { title: "Version history", close: "Close history", loading: "Loading…", none: "No earlier versions yet. One is kept about every minute you edit.", restoring: "Restoring…", restore: "Restore" },
  { title: "Riwayat versi", close: "Tutup riwayat", loading: "Memuat…", none: "Belum ada versi sebelumnya. Satu versi disimpan kira-kira tiap menit saat Anda menyunting.", restoring: "Memulihkan…", restore: "Pulihkan" },
);

/** How big a saved version is, for the list. */
const kb = (bytes: number): string => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} kB`);

/** Earlier versions of the note, newest first; Restore puts one back (the current text is kept as a version first). */
export function NoteHistory({ noteId, refresh, onRestore, onClose }: { noteId: string; /** Changes when the note was saved, so the list reloads. */ refresh: string; onRestore: (ts: number) => Promise<void>; onClose: () => void }) {
  const [state, setState] = useState<{ items: NoteVersion[] | null; error: string | null }>({ items: null, error: null });
  const [busy, setBusy] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    noteVersions(noteId).then((r) => alive && setState({ items: [...r.items].sort((a, b) => b.ts - a.ts), error: null }), (e: unknown) => alive && setState({ items: null, error: whyFailed(e) }));
    return () => { alive = false; };
  }, [noteId, refresh]);
  const restore = async (ts: number) => { setBusy(ts); try { await onRestore(ts); } finally { setBusy(null); } };
  const now = useNow();
  const t = SAY();
  return (
    <section aria-label={t.title} className="flex flex-col gap-2 rounded-lg border bg-card p-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-ui font-medium"><History aria-hidden className="size-4 text-muted-foreground" />{t.title}</h2>
        <Button size="icon-sm" variant="ghost" aria-label={t.close} onClick={onClose}><X aria-hidden /></Button>
      </div>
      {state.error && <p role="alert" className="text-sm text-tone-danger-fg">{state.error}</p>}
      {!state.items && !state.error && <p className="text-sm text-muted-foreground">{t.loading}</p>}
      {state.items?.length === 0 && <p className="text-sm text-muted-foreground">{t.none}</p>}
      <ul className="flex max-h-64 flex-col gap-1 overflow-y-auto">
        {state.items?.map((v) => (
          <li key={v.ts} className="flex items-center justify-between gap-2 rounded-md px-2 py-1 hover:bg-surface-hover">
            <span className="min-w-0 text-sm"><time dateTime={new Date(v.ts).toISOString()}>{stampText({ when: new Date(v.ts).toLocaleString(currentLang() === "id" ? "id-ID" : undefined), age: stampOf(new Date(v.ts).toISOString(), now)?.age ?? null })}</time><span className="text-meta text-muted-foreground">{kb(v.bytes)}</span></span>
            <Button size="xs" variant="outline" disabled={busy !== null} onClick={() => void restore(v.ts)}>{busy === v.ts ? t.restoring : t.restore}</Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
