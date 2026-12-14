import { hostLog } from "../host/host.state.ts";
import { backoffDelay } from "../nodes/nodes.supervisor.stream.ts";
import { isConflict, isDeadToken } from "./telegram.api.ts";
import type { PollerDeps, TelegramPoller } from "./telegram.contracts.ts";
import { TgApiError, type TgUpdate } from "./telegram.types.ts";

// One getUpdates long-poll loop per process. The offset is saved before each update is handled (M5), so a crash while
// handling drops that one update instead of replaying it (a replayed "approve" is worse than a lost one).

/** Seconds Telegram holds a getUpdates open when nothing arrives. */
export const POLL_TIMEOUT_S = 50;
/** Network margin on top of the long poll before the call is treated as hung. */
export const POLL_MARGIN_MS = 10_000;
/** Updates whose message is older than this are dropped unhandled (a backlog after downtime, M5). */
export const STALE_UPDATE_MS = 10 * 60_000;
/** How long 409s are retried before they count as a real conflict (sleep/wake overlap of the old poll, M6). */
export const CONFLICT_RETRY_MS = 60_000;
/** Pause after the retry window when another consumer still holds the bot. */
export const CONFLICT_PAUSE_MS = 5 * 60_000;
/** Ceiling of the short 409 retries inside the window. */
export const CONFLICT_STEP_MAX_MS = 15_000;
/** Wait while there is no usable token. */
export const POLL_PARKED_MS = 30_000;

const ALLOWED_UPDATES = ["message", "callback_query"];

/** Test seams and the extra hook for skipped updates. */
export interface PollerOptions {
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  log?: (line: string) => void;
  /** `n` stale or non-private updates were dropped from one batch; the host tells the owner (M5). */
  onSkipped?: (n: { stale: number; notPrivate: number }) => void;
}

let active: TelegramPoller | null = null;

/** The chat an update came from; callbacks without their message are judged by the user alone. */
const chatType = (u: TgUpdate): string | null => u.message?.chat.type ?? u.callback_query?.message?.chat.type ?? null;

/** The getUpdates long-polling loop. Only one may run per process: a second `start` throws. */
export function createPoller(deps: PollerDeps, opts: PollerOptions = {}): TelegramPoller {
  const random = opts.random ?? Math.random;
  const log = opts.log ?? hostLog;
  let running = false;
  let gen = 0; // a restart after stop() must not leave the abandoned loop polling too
  let handling: Promise<void> | null = null;
  let abort: AbortController | null = null; // the running loop's long poll, aborted by stop()
  let loop: Promise<void> | null = null; // the running loop, awaited by stop()
  let lastPoll: number | null = null;
  let conflicted = false;
  let conflictSince: number | null = null;
  let failures = 0;
  let wake: (() => void) | null = null;
  const self: TelegramPoller = { start, stop, lastPollAt: () => lastPoll, conflict: () => conflicted };

  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => {
    const timer = setTimeout(() => { wake = null; resolve(); }, ms);
    wake = () => { clearTimeout(timer); wake = null; resolve(); };
  }));

  /** Saves the offset past each update, then hands it on; stale and non-private updates are dropped and counted. */
  async function handle(batch: TgUpdate[], alive: () => boolean): Promise<void> {
    const skipped = { stale: 0, notPrivate: 0 };
    for (const u of batch) {
      if (!alive()) return; // stopped mid-batch: the rest stays on Telegram for the next start
      if (u.update_id < deps.store.offset()) continue;
      deps.store.setOffset(u.update_id + 1);
      const type = chatType(u);
      if (type !== null && type !== "private") { skipped.notPrivate++; continue; }
      if (u.message && deps.now() - u.message.date * 1000 > STALE_UPDATE_MS) { skipped.stale++; continue; }
      try {
        await deps.onUpdate(u);
      } catch (err) {
        log(`telegram poller: update ${u.update_id} handler failed: ${(err as Error).message}`);
      }
    }
    if (skipped.stale || skipped.notPrivate) opts.onSkipped?.(skipped);
  }

  /** Decides the wait after a failed call; false = stop polling. */
  async function failed(err: unknown, signal: AbortSignal): Promise<boolean> {
    if (isDeadToken(err)) {
      log("telegram poller: token rejected (401); polling stopped");
      deps.onDead();
      return false;
    }
    if (isConflict(err)) {
      const now = deps.now();
      conflictSince ??= now;
      if (now - conflictSince < CONFLICT_RETRY_MS) {
        await sleep(Math.min(backoffDelay(failures++, random) / 2, CONFLICT_STEP_MAX_MS));
      } else {
        if (!conflicted) { conflicted = true; deps.onConflict(true); }
        log("telegram poller: another getUpdates consumer holds the bot (409); pausing 5 min");
        conflictSince = null;
        await sleep(CONFLICT_PAUSE_MS);
      }
      await dropWebhook(signal); // a webhook set meanwhile also answers 409
      return true;
    }
    if (err instanceof TgApiError && err.code === 429 && err.retryAfter !== undefined) {
      await sleep(err.retryAfter * 1000);
      return true;
    }
    log(`telegram poller: getUpdates failed: ${(err as Error).message}`);
    await sleep(backoffDelay(failures++, random));
    return true;
  }

  async function dropWebhook(signal: AbortSignal): Promise<void> {
    const api = deps.api();
    if (!api || signal.aborted) return;
    try {
      await api.call("deleteWebhook", { drop_pending_updates: false }, undefined, signal);
    } catch (err) {
      if (signal.aborted) return; // stopped: nothing left to report
      log(`telegram poller: deleteWebhook failed: ${(err as Error).message}`); // getUpdates reports what still matters
    }
  }

  async function run(my: number, signal: AbortSignal): Promise<void> {
    const alive = () => running && my === gen && !signal.aborted;
    await dropWebhook(signal); // M6: a webhook makes every getUpdates answer 409
    while (alive()) {
      const api = deps.api();
      if (!api) { await sleep(POLL_PARKED_MS); continue; }
      let batch: TgUpdate[];
      try {
        batch = await api.call<TgUpdate[]>("getUpdates", { offset: deps.store.offset(), timeout: POLL_TIMEOUT_S, allowed_updates: ALLOWED_UPDATES }, POLL_TIMEOUT_S * 1000 + POLL_MARGIN_MS, signal);
      } catch (err) {
        if (!alive()) return;
        if (!(await failed(err, signal))) { running = false; return; }
        continue;
      }
      if (!alive()) return; // the reply of a poll that outlived stop(): left unconfirmed for the next start
      failures = 0;
      conflictSince = null;
      if (conflicted) { conflicted = false; deps.onConflict(false); }
      lastPoll = deps.now();
      deps.store.set("lastPollAt", String(lastPoll));
      handling = handle(batch, alive);
      await handling;
      handling = null;
    }
  }

  function start(): void {
    if (running) return;
    if (active && active !== self) throw new Error("telegram poller: another poller is already running in this process");
    active = self;
    running = true;
    const my = ++gen;
    abort = new AbortController();
    loop = run(my, abort.signal)
      .catch((err: unknown) => log(`telegram poller: loop stopped: ${(err as Error).message}`))
      .finally(() => {
        if (my !== gen) return;
        running = false;
        if (active === self) active = null;
      });
  }

  /**
   * Stops the loop at once: the in-flight long poll is aborted (nothing it carried is handled), handling in progress is
   * awaited, and it resolves once the loop has returned, so no getUpdates of this poller is open any more.
   */
  async function stop(): Promise<void> {
    running = false;
    abort?.abort();
    abort = null;
    wake?.();
    if (active === self) active = null;
    await handling;
    await loop;
  }

  return self;
}
