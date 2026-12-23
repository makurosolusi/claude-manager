import { useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import { FOCUS } from "@/components/workspace.header.tsx";
import { hashHref, parseHash } from "@/lib/hash.route.ts";
import { similarRequest, type PastRequest } from "@/lib/request.similar.ts";
import { fetchTasks } from "@/lib/tasks.client.ts";
import { taskRef } from "../../tasks/tasks.types.ts";

/** Looked for once he pauses, not at every key. */
const PAUSE_MS = 600;
/** The list of requests is read again after this long. */
const FRESH_MS = 60_000;
const READ_MAX = 200;
/** Requests he waved away, until the page is loaded again. */
const dismissed = new Set<number>();
let requests: { at: number; list: Promise<PastRequest[]> } | null = null;

/** The newest requests, read at most once a minute and only while he writes. */
function recentRequests(now: number): Promise<PastRequest[]> {
  if (!requests || now - requests.at > FRESH_MS) {
    const list = fetchTasks({ docs: "hide", limit: READ_MAX }).then((p) => p.items as PastRequest[]);
    requests = { at: now, list };
    list.catch(() => { requests = null; }); // asked again at his next pause
  }
  return requests.list;
}

/** What the message box says, without drawing its page at every key: `type` goes to `onDraft`. */
export class Draft {
  private readonly listeners = new Set<(text: string) => void>();
  readonly type = (text: string): void => { for (const fn of this.listeners) fn(text); };
  listen(fn: (text: string) => void): () => void { this.listeners.add(fn); return () => void this.listeners.delete(fn); }
}
export const useDraftText = (): Draft => useMemo(() => new Draft(), []);

/** One quiet line above the message box when what he writes was asked before. Open shows that request beside the chat, so his text stays. */
export function SimilarRequest({ draft }: { draft: Draft }) {
  const [hit, setHit] = useState<PastRequest | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let asked = 0;
    const off = draft.listen((text) => {
      clearTimeout(timer);
      const n = ++asked;
      if (!text.trim()) { setHit(null); return; }
      timer = setTimeout(() => {
        recentRequests(Date.now()).then(
          (list) => { if (n === asked) setHit(similarRequest(text, list.filter((r) => !dismissed.has(r.id)), Date.now(), parseHash(location.hash).params.get("chat") ?? undefined)); },
          (e: unknown) => console.warn("similar requests not read", e),
        );
      }, PAUSE_MS);
    });
    return () => { off(); clearTimeout(timer); asked++; };
  }, [draft]);
  if (!hit) return null;
  const { params } = parseHash(location.hash);
  const href = hashHref("/workspace", { root: params.get("root") ?? undefined, chat: params.get("chat") ?? undefined, tasks: "1", scope: "all", task: taskRef(hit.id) });
  return <SimilarLine request={hit} href={href} onDismiss={() => { dismissed.add(hit.id); setHit(null); }} />;
}

export const SimilarLine = ({ request, href, onDismiss }: { request: Pick<PastRequest, "title">; href: string; onDismiss: () => void }) => (
  <p role="status" className="flex min-w-0 items-center gap-1 px-2 text-xs text-muted-foreground">
    <span className="flex-none">Looks like:</span><span className="min-w-0 truncate" title={request.title}>{request.title}</span><span aria-hidden>·</span>
    <a href={href} className={`inline-flex flex-none items-center rounded font-medium text-foreground underline-offset-2 hover:underline max-sm:min-h-11 max-sm:px-2 ${FOCUS}`}>Open</a>
    <button type="button" aria-label="Dismiss" onClick={onDismiss} className={`inline-flex size-6 flex-none items-center justify-center rounded hover:bg-accent max-sm:size-11 ${FOCUS}`}><X aria-hidden className="size-3.5" /></button>
  </p>
);
