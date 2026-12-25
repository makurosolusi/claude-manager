import { useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import { FOCUS } from "@/components/workspace.header.tsx";
import { dismissedKeys } from "@/lib/dismissed.ts";
import { hashHref, parseHash } from "@/lib/hash.route.ts";
import { UsualLine, useUsual } from "@/components/request.usual.tsx";
import { usePrivacy } from "@/lib/privacy.ts";
import { howItWent, similarRequest, type PastRequest } from "@/lib/request.similar.ts";
import { fetchTask, fetchTasks } from "@/lib/tasks.client.ts";
import { taskText } from "@/lib/workspace.team.ts";
import { taskRef, type TaskDetail } from "../../tasks/tasks.types.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { like: "Looks like:", open: "Open", dismiss: "Dismiss" },
  { like: "Mirip:", open: "Buka", dismiss: "Tutup" },
);

/** Looked for once he pauses, not at every key. */
const PAUSE_MS = 600;
/** The list of requests is read again after this long. */
const FRESH_MS = 60_000;
const READ_MAX = 200;
/** Requests he waved away, by id. */
const dismissed = dismissedKeys("page", "similar-request");
let requests: { at: number; list: Promise<PastRequest[]> } | null = null;

/** The newest requests and the newest finished ones, read at most once a minute and only while he writes. */
function pastRequests(now: number): Promise<PastRequest[]> {
  if (!requests || now - requests.at > FRESH_MS) {
    const page = (status?: string) => fetchTasks({ docs: "hide", limit: READ_MAX, status }).then((p) => p.items as PastRequest[]);
    const list = Promise.all([page(), page("done")]).then(([all, done]) => [...new Map([...all, ...done].map((r) => [r.id, r])).values()]);
    requests = { at: now, list };
    list.catch(() => { requests = null; }); // asked again at his next pause
  }
  return requests.list;
}

/** What the message box says, without drawing its page at every key: `type` goes to `onDraft`. */
export class Draft {
  private readonly listeners = new Set<(text: string) => void>();
  /** The box's last text, for a listener drawn again after it was told; null before the box spoke. */
  text: string | null = null;
  readonly type = (text: string): void => { this.text = text; for (const fn of this.listeners) fn(text); };
  listen(fn: (text: string) => void): () => void { this.listeners.add(fn); return () => void this.listeners.delete(fn); }
}
export const useDraftText = (): Draft => useMemo(() => new Draft(), []);

/**
 * One quiet line above the message box while he writes: the request that says the same, with how it went when it is finished, else what this
 * kind of work usually takes. Open shows that request beside the chat, so his text stays.
 */
export function PastWork({ draft, project }: { draft: Draft; project: string | undefined }) {
  const [hit, setHit] = useState<PastRequest | null>(null);
  // The record, not its words: they are read at drawing, so they follow the language.
  const [went, setWent] = useState<{ id: number; detail: TaskDetail } | null>(null);
  const usual = useUsual(draft, project);
  const hidePaths = usePrivacy();
  const finished = hit?.status === "done" ? hit.id : null;
  useEffect(() => {
    if (finished === null) return;
    let live = true;
    fetchTask(finished).then((d) => { if (live) setWent({ id: finished, detail: d }); }, (e: unknown) => console.warn(`how request ${finished} went was not read`, e));
    return () => { live = false; };
  }, [finished]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let asked = 0;
    const off = draft.listen((text) => {
      clearTimeout(timer);
      const n = ++asked;
      if (!text.trim()) { setHit(null); return; }
      timer = setTimeout(() => {
        pastRequests(Date.now()).then(
          (list) => { const gone = dismissed.all(); if (n === asked) setHit(similarRequest(text, list.filter((r) => !gone.has(String(r.id))),Date.now(), parseHash(location.hash).params.get("chat") ?? undefined)); },
          (e: unknown) => console.warn("similar requests not read", e),
        );
      }, PAUSE_MS);
    });
    return () => { off(); clearTimeout(timer); asked++; };
  }, [draft]);
  if (!hit) return usual && <UsualLine line={usual} />;
  const { params } = parseHash(location.hash);
  const href = hashHref("/workspace", { root: params.get("root") ?? undefined, chat: params.get("chat") ?? undefined, tasks: "1", scope: "all", task: taskRef(hit.id) });
  const story = went?.id === hit.id ? howItWent(went.detail) : null;
  return <SimilarLine request={hit} went={story ? taskText(story, hidePaths) : null}href={href} onDismiss={() => { dismissed.add(String(hit.id)); setHit(null); }} />;
}

export const SimilarLine = ({ request, went, href, onDismiss }: { request: Pick<PastRequest, "title">; went?: string | null; href: string; onDismiss: () => void }) => (
  // On a phone how it went stands on a line of its own, under the title.
  <p role="status" className="flex min-w-0 items-center gap-1 px-2 text-xs text-muted-foreground max-sm:flex-wrap">
    <span className="flex-none">{SAY().like}</span><span className="min-w-0 truncate max-sm:flex-1" title={request.title}>{request.title}</span>
    {went && <><span aria-hidden className="max-sm:hidden">·</span><span className="max-w-[60%] flex-none truncate max-sm:order-last max-sm:max-w-full max-sm:basis-full" title={went}>{went}</span></>}<span aria-hidden>·</span>
    <a href={href} className={`inline-flex flex-none items-center rounded font-medium text-foreground underline-offset-2 hover:underline max-sm:min-h-11 max-sm:px-2 ${FOCUS}`}>{SAY().open}</a>
    <button type="button" aria-label={SAY().dismiss}onClick={onDismiss} className={`inline-flex size-6 flex-none items-center justify-center rounded hover:bg-accent max-sm:size-11 ${FOCUS}`}><X aria-hidden className="size-3.5" /></button>
  </p>
);
