import { useEffect, useState } from "react";
import { ChevronLeft, Eye } from "lucide-react";
import { words } from "../../lang/lang.ts";
import type { OutsideSession } from "../../managers/outside.sessions.ts";
import type { UiMessage } from "../../managers/transcript.read.ts";
import { RUN_HINT } from "@/components/approval.parts.tsx";
import { TranscriptItem } from "@/components/manager.chat.list.tsx";
import { CHAT_COLUMN, SESSION_FRAME } from "@/components/manager.session.view.tsx";
import { ScrollPane } from "@/components/scroll.pane.tsx";
import { FailurePanel } from "@/components/managers.failure.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useContinue } from "@/lib/continue.session.ts";
import { chatName } from "@/lib/plain.names.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { useStickToEnd } from "@/lib/stick.bottom.use.ts";
import { fetchTranscript, listOutside } from "@/lib/managers.client.ts";
import { continueOf } from "@/lib/managers.list.ts";

/** How often the transcript of a session outside the host is re-read. */
export const OUTSIDE_POLL_MS = 3000;

const SAY = words(
  { back: "Back to managers", note: "Read-only · running outside the host", list: "Conversation", earlier: "Load earlier", readOnly: "Read-only dashboard. Continue from the terminal:", working: "Working…" },
  { back: "Kembali ke list manager", note: "Hanya-baca · berjalan di luar host", list: "Percakapan", earlier: "Muat yang lebih lama", readOnly: "Dashboard hanya-baca. Lanjutkan dari terminal:", working: "Sedang diproses…" },
);

/** Appends the items not seen yet (by id), keeping order. */
const mergeItems = (have: readonly UiMessage[], page: readonly UiMessage[]) => {
  const ids = new Set(have.map((m) => m.id));
  return [...have, ...page.filter((m) => !ids.has(m.id))];
};

/** A session the host doesn't own: its transcript, re-read every few seconds, and **Continue in dashboard** / **Copy to a new manager** (a CLI hint when read-only). */
export function OutsideSessionView({ id, readOnly }: { id: string; readOnly: boolean }) {
  const [items, setItems] = useState<UiMessage[]>([]);
  const [before, setBefore] = useState<number | null | undefined>(undefined);
  const [info, setInfo] = useState<OutsideSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cont = useContinue();
  const scroll = useStickToEnd();

  useEffect(() => {
    let alive = true;
    const poll = () =>
      fetchTranscript(id).then(
        (p) => { if (!alive) return; setItems((have) => mergeItems(have, p.items)); setBefore((b) => (b === undefined ? p.before : b)); },
        (e: unknown) => alive && setError((e as Error).message),
      );
    void poll();
    listOutside().then(({ items: all }) => alive && setInfo(all.find((o) => o.sessionId === id) ?? null), (e: unknown) => console.warn(`outside session info: ${(e as Error).message}`));
    const stop = startVisiblePoll(poll, OUTSIDE_POLL_MS);
    return () => { alive = false; stop(); };
  }, [id]);

  const loadEarlier = async () => {
    if (before == null) return;
    try {
      const p = await fetchTranscript(id, before);
      setItems((have) => mergeItems(p.items, have));
      setBefore(p.before);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const target = info ?? { sessionId: id, cwd: null, continueOptions: ["resume" as const] };
  const busy = cont.busyId !== null;

  return (
    <div className={SESSION_FRAME}>
      <header className="flex min-w-0 items-center gap-2 border-b px-3 py-2 sm:px-4">
        <a href="#/managers" aria-label={SAY().back}className="inline-flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11">
          <ChevronLeft aria-hidden className="size-4" />
        </a>
        <div className="flex min-w-0 flex-col">
          <h1 className="truncate text-sm font-semibold" title={id}>{chatName(info?.title, info?.lastTs)}</h1>
          <p className="flex items-center gap-1 text-xs text-muted-foreground"><Eye aria-hidden className="size-3.5" /> {SAY().note}</p>
        </div>
      </header>
      <ScrollPane scroll={scroll}>
        <ol aria-label={SAY().list}className={`${CHAT_COLUMN} flex flex-col gap-4 py-4`}>
          {before != null && <li className="flex justify-center"><Button size="sm" variant="ghost" className="max-sm:min-h-11" onClick={() => void loadEarlier()}>{SAY().earlier}</Button></li>}
          {items.map((m) => <li key={m.id}><TranscriptItem m={m} /></li>)}
        </ol>
      </ScrollPane>
      <div className="border-t pb-[env(safe-area-inset-bottom)]">
        <div className={`${CHAT_COLUMN} flex flex-col gap-2 py-3`}>
          {error && <p role="alert" className="text-xs break-words text-tone-danger-fg">{error}</p>}
          {cont.fail && <FailurePanel fail={cont.fail} busy={busy} onSuspend={(s) => void cont.run(target, { suspend: s })} onFork={() => void cont.run(target, { forceFork: true })} />}
          {readOnly ? (
            <p className="text-sm text-muted-foreground">{SAY().readOnly} <code className="font-mono">{RUN_HINT}</code></p>
          ) : (
            <>
              <Button disabled={busy} onClick={() => void cont.run(target)} className="max-sm:min-h-11 sm:w-fit">{busy ? SAY().working : continueOf(target).label}</Button>
              <p className="text-xs text-muted-foreground">{continueOf(target).help}</p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
