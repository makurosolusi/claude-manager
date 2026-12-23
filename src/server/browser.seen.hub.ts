import { readSessions } from "../browser/browser.registry.ts";
import { detectSeen, ourBrowserDir, syncSeen, type SeenBrowser, type SeenKind } from "../browser/browser.seen.ts";
import { readSeenNotes } from "../browser/browser.seen.note.ts";
import { listPsRows, type RowsResult } from "../machine/process.scan.ts";
import { processStartOf } from "../system/proc.info.ts";
import { maskPaths } from "./privacy.state.ts";

// The dashboard's process scan for browsers we did not start (browser.seen.ts): every 5 s, read-only. Its list rides
// along in bevent next to the sessions; it never closes anything.

/** How often the process list is scanned for detected browsers. */
export const SEEN_SCAN_MS = 5000;

/** One detected browser as the dashboard sees it: no pid or command line; starter null = "Unknown". */
export interface SeenView {
  id: string;
  kind: SeenKind;
  starter: { agentType: string | null; cwd: string | null } | null;
  firstSeen: number;
}

export interface SeenState {
  seen: SeenView[];
  /** The last scan's failure, null when it worked. */
  error: string | null;
}

export interface SeenHubOptions {
  scanMs?: number;
  listRows?: () => Promise<RowsResult>;
  startOf?: (pid: number) => number | null;
  now?: () => number;
  /** The list changed: push it. */
  onChange(): void;
}

export const seenView = (s: SeenBrowser): SeenView => ({
  id: s.id, kind: s.kind, firstSeen: s.firstSeen,
  starter: s.starter.claudePid === null ? null : { agentType: s.starter.agentType, cwd: s.starter.cwd && maskPaths(s.starter.cwd) },
});

export function createSeenHub(o: SeenHubOptions) {
  const listRows = o.listRows ?? (() => listPsRows());
  const startOf = o.startOf ?? ((pid: number) => processStartOf(pid));
  const now = o.now ?? Date.now;
  let state: SeenState = { seen: [], error: null };
  let last = JSON.stringify(state); // an empty first scan is not news
  let running: Promise<void> | null = null;
  let stopped = false;

  /** One scan (a call during one joins it); never throws: a failure is kept as `error` and shown. */
  function scan(): Promise<void> {
    if (stopped) return Promise.resolve();
    running ??= once().finally(() => (running = null));
    return running;
  }

  async function once(): Promise<void> {
    try {
      const r = await listRows();
      if (stopped) return; // no write of the seen list and no push after stop
      if (r.error) {
        state = { seen: state.seen, error: r.error };
      } else if (r.supported) {
        const ourPids = new Set(readSessions().flatMap((s) => (s.daemonPid ? [s.daemonPid] : [])));
        const t = now();
        const hits = detectSeen(r.rows, { ourPids, ourDir: ourBrowserDir(), notes: readSeenNotes(t), now: t });
        state = { seen: syncSeen(hits, t, startOf).map(seenView), error: null };
      }
    } catch (err) {
      state = { seen: state.seen, error: `detected browsers: ${(err as Error).message}` };
    }
    // Only a change of who is there (or of the error) is news.
    const key = JSON.stringify(state);
    if (key !== last) (last = key, o.onChange());
  }

  const timer = setInterval(() => void scan(), o.scanMs ?? SEEN_SCAN_MS);
  void scan();
  return {
    scan,
    state: (): SeenState => state,
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
