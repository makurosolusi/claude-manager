// Every read of the API takes a turn here, so what the open page needs is asked before background reads and one of the
// browser's six connections stays free for writes (docs/plans/fast-dashboard.md D3, F6). Writes go straight through.

type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export const MAX_READS = 5;
export const MAX_LOW_READS = 2;
/** A read still open after this stops counting, so one that hangs cannot stall the page. */
export const SLOT_MS = 30_000;

/** A low read that waited this long goes before the high ones, so a busy page cannot hold it back for good. */
export const LOW_WAIT_MS = 5_000;

/** What the rest of the Workspace hangs on: each is one short read. */
const FIRST = ["/api/workspace/roots", "/api/workspace/sidebar"];
/** Then the chats, the open one, and the teams that Send of a new chat waits for. */
const NEXT = /^\/api\/(divisions|managers(\/(?!outside$)[^/]+(\/transcript)?)?)$/;
/** Background news, and slow counts over every project: they can wait for what is on screen. */
const LOW = ["/api/whatsnew", "/api/feedback", "/api/update", "/api/companion", "/api/usage", "/api/projects", "/api/workspace/git"];
/** A write waits for the token, the sync tick keeps the page current, and the events stream never ends. */
const DIRECT = ["/api/session", "/api/meta", "/api/remotes/events"];
/** Answers that may stay open for good: their turn ends when the headers arrive. */
const STREAM_TYPE = /^(text\/event-stream|application\/x-ndjson)/i;

const pathOf = (url: string) => url.split("?", 1)[0]!;
const under = (url: string, list: readonly string[]) => {
  const path = pathOf(url);
  return list.some((p) => path === p || path.startsWith(`${p}/`));
};

export const priorityOf = (url: string): "first" | "next" | "high" | "low" =>
  under(url, FIRST) ? "first" : NEXT.test(pathOf(url)) ? "next" : under(url, LOW) ? "low" : "high";

/** The URL of a call that takes a turn: a read of our own API that the page does not need to outlive it. */
function queuedUrl(input: RequestInfo | URL, init?: RequestInit): string | undefined {
  if (typeof input !== "string" || !input.startsWith("/api/") || init?.keepalive) return undefined;
  return (init?.method ?? "GET") === "GET" && !under(input, DIRECT) ? input : undefined;
}

interface Waiting { since: number; go: () => void }

/** `send` with at most `max` reads at once, at most `maxLow` of them low priority; waiting ones go by priority, then in turn. */
export function createQueue(send: Fetch, o: { max: number; maxLow: number; slotMs?: number; lowWaitMs?: number }): Fetch {
  const waiting = { first: [] as Waiting[], next: [] as Waiting[], high: [] as Waiting[], low: [] as Waiting[] };
  let active = 0;
  let activeLow = 0;

  function next(): Waiting | undefined {
    const low = activeLow < o.maxLow ? waiting.low : [];
    const overdue = !!low[0] && Date.now() - low[0].since >= (o.lowWaitMs ?? LOW_WAIT_MS);
    return waiting.first.shift() ?? waiting.next.shift() ?? (overdue ? low.shift() : waiting.high.shift() ?? low.shift());
  }

  function pump(): void {
    while (active < o.max) {
      const read = next();
      if (!read) return;
      read.go();
    }
  }

  function run(low: boolean, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    active++;
    if (low) activeLow++;
    let held = true;
    const free = () => {
      if (!held) return;
      held = false;
      clearTimeout(timer);
      active--;
      if (low) activeLow--;
      pump();
    };
    const timer = setTimeout(free, o.slotMs ?? SLOT_MS);
    return send(input, init).then(
      (res) => {
        // The copy is read to see the body end; a body that fails also fails for the caller, who reports it.
        if (!res.body || STREAM_TYPE.test(res.headers.get("content-type") ?? "")) free();
        else void res.clone().arrayBuffer().then(free, free);
        return res;
      },
      (err: unknown) => {
        free();
        throw err; // the caller's own request failing, as fetch would report it
      },
    );
  }

  return (input, init) => {
    const url = queuedUrl(input, init);
    if (url === undefined) return send(input, init);
    const signal = init?.signal;
    if (signal?.aborted) return Promise.reject(signal.reason);
    const level = priorityOf(url);
    return new Promise((resolve, reject) => {
      const read: Waiting = {
        since: Date.now(),
        go: () => {
          signal?.removeEventListener("abort", leave);
          run(level === "low", input, init).then(resolve, reject);
        },
      };
      const leave = () => {
        waiting[level].splice(waiting[level].indexOf(read), 1);
        reject(signal!.reason);
      };
      signal?.addEventListener("abort", leave, { once: true });
      waiting[level].push(read);
      pump();
    });
  };
}
