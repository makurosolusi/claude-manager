import { useEffect, useState } from "react";
import { ChevronLeft, Eye } from "lucide-react";
import type { OutsideSession } from "../../managers/outside.sessions.ts";
import type { UiMessage } from "../../managers/transcript.read.ts";
import { RUN_HINT } from "@/components/approval.parts.tsx";
import { TranscriptItem } from "@/components/manager.chat.list.tsx";
import { CHAT_COLUMN, SESSION_FRAME, useStickToEnd } from "@/components/manager.session.view.tsx";
import { Button } from "@/components/ui/button.tsx";
import { fmtProject } from "@/lib/format.ts";
import { fetchTranscript, recover, startManager } from "@/lib/managers.client.ts";
import { continueOf } from "@/lib/managers.list.ts";

/** How often the transcript of a session outside the host is re-read. */
export const OUTSIDE_POLL_MS = 3000;

/** Appends the items not seen yet (by id), keeping order. */
const mergeItems = (have: readonly UiMessage[], page: readonly UiMessage[]) => {
  const ids = new Set(have.map((m) => m.id));
  return [...have, ...page.filter((m) => !ids.has(m.id))];
};

async function outsideInfo(id: string): Promise<OutsideSession | null> {
  const res = await fetch("/api/managers/outside", { cache: "no-store" });
  if (!res.ok) throw new Error(`GET /api/managers/outside failed (${res.status})`);
  const { items } = (await res.json()) as { items: OutsideSession[] };
  return items.find((o) => o.sessionId === id) ?? null;
}

/** A session the host doesn't own: its transcript, re-read every few seconds, and **Continue here** (a CLI hint when read-only). */
export function OutsideSessionView({ id, readOnly, onContinued }: { id: string; readOnly: boolean; onContinued: () => void }) {
  const [items, setItems] = useState<UiMessage[]>([]);
  const [before, setBefore] = useState<number | null | undefined>(undefined);
  const [info, setInfo] = useState<OutsideSession | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scroll = useStickToEnd();

  useEffect(() => {
    let alive = true;
    const poll = () =>
      fetchTranscript(id).then(
        (p) => { if (!alive) return; setItems((have) => mergeItems(have, p.items)); setBefore((b) => (b === undefined ? p.before : b)); },
        (e: unknown) => alive && setError((e as Error).message),
      );
    void poll();
    outsideInfo(id).then((o) => alive && setInfo(o), (e: unknown) => console.warn(`outside session info: ${(e as Error).message}`));
    const t = setInterval(() => void poll(), OUTSIDE_POLL_MS);
    return () => { alive = false; clearInterval(t); };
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

  const c = info ? continueOf(info) : { how: "resume" as const, label: "Continue here" };
  const onContinue = async () => {
    setBusy(true);
    setError(null);
    try {
      if (c.how === "resume") {
        await recover(id, "resume");
        onContinued();
      } else if (info?.cwd) {
        const m = await startManager({ cwd: info.cwd, separate: true });
        location.hash = `#/managers/${encodeURIComponent(m.id)}`;
      } else throw new Error("This session has no known folder to continue in.");
    } catch (e) {
      setError(`Couldn't continue the session. ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={SESSION_FRAME}>
      <header className="flex min-w-0 items-center gap-2 border-b px-3 py-2 sm:px-4">
        <a href="#/managers" aria-label="Back to managers" className="inline-flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11">
          <ChevronLeft aria-hidden className="size-4" />
        </a>
        <div className="flex min-w-0 flex-col">
          <h1 className="truncate text-sm font-semibold">{info?.title ?? fmtProject(info?.cwd)}</h1>
          <p className="flex items-center gap-1 text-xs text-muted-foreground"><Eye aria-hidden className="size-3.5" /> Read-only · running outside the host</p>
        </div>
      </header>
      <div ref={scroll.ref} onScroll={scroll.onScroll} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
        <ol aria-label="Conversation" className={`${CHAT_COLUMN} flex flex-col gap-4 py-4`}>
          {before != null && <li className="flex justify-center"><Button size="sm" variant="ghost" onClick={() => void loadEarlier()}>Load earlier</Button></li>}
          {items.map((m) => <li key={m.id}><TranscriptItem m={m} /></li>)}
        </ol>
      </div>
      <div className="border-t pb-[env(safe-area-inset-bottom)]">
        <div className={`${CHAT_COLUMN} flex flex-col gap-1 py-3`}>
          {error && <p role="alert" className="text-xs break-words text-tone-danger-fg">{error}</p>}
          {readOnly ? (
            <p className="text-sm text-muted-foreground">Read-only dashboard. Continue from the terminal: <code className="font-mono">{RUN_HINT}</code></p>
          ) : (
            <Button disabled={busy} onClick={() => void onContinue()} className="max-sm:min-h-11 sm:w-fit">{busy ? "Working…" : c.label}</Button>
          )}
        </div>
      </div>
    </div>
  );
}
