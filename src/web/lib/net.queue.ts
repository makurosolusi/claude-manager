// Every read of the API takes a turn here, so what the open page needs is asked before background reads and one of the
// browser's six connections stays free for writes (docs/plans/fast-dashboard.md D3, F6). Writes go straight through.

type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export const MAX_READS = 5;
export const MAX_LOW_READS = 2;
/** A read still open after this stops counting, so one that hangs cannot stall the page. */
export const SLOT_MS = 30_000;

/** Background news, which can wait for what is on screen. */
const LOW = ["/api/whatsnew", "/api/feedback", "/api/update", "/api/companion", "/api/usage"];
/** A write waits for the token, the sync tick keeps the page current, and the events stream never ends. */
const DIRECT = ["/api/session", "/api/meta", "/api/remotes/events"];
/** Answers that may stay open for good: their turn ends when the headers arrive. */
const STREAM_TYPE = /^(text\/event-stream|application\/x-ndjson)/i;

const under = (url: string, list: readonly string[]) => {
  const path = url.split("?", 1)[0]!;
  return list.some((p) => path === p || path.startsWith(`${p}/`));
};

export const priorityOf = (url: string): "high" | "low" => (under(url, LOW) ? "low" : "high");

/** The URL of a call that takes a turn: a read of our own API that the page does not need to outlive it. */
function queuedUrl(input: RequestInfo | URL, init?: RequestInit): string | undefined {
  if (typeof input !== "string" || !input.startsWith("/api/") || init?.keepalive) return undefined;
  return (init?.method ?? "GET") === "GET" && !under(input, DIRECT) ? input : undefined;
}

/** `send` with at most `max` reads at once, at most `maxLow` of them low priority; a waiting high one always goes first. */
export function createQueue(send: Fetch, o: { max: number; maxLow: number; slotMs?: number }): Fetch {
  const waiting = { high: [] as (() => void)[], low: [] as (() => void)[] };
  let active = 0;
  let activeLow = 0;

  function pump(): void {
    while (active < o.max) {
      const next = waiting.high.shift() ?? (activeLow < o.maxLow ? waiting.low.shift() : undefined);
      if (!next) return;
      next();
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
      const start = () => {
        signal?.removeEventListener("abort", leave);
        run(level === "low", input, init).then(resolve, reject);
      };
      const leave = () => {
        waiting[level].splice(waiting[level].indexOf(start), 1);
        reject(signal!.reason);
      };
      signal?.addEventListener("abort", leave, { once: true });
      waiting[level].push(start);
      pump();
    });
  };
}
