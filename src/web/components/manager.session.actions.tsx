import type { AttachmentRef } from "../../attachments/attachments.types.ts";
import { useRef, useState } from "react";
import { words } from "../../lang/lang.ts";
import type { ManagerRecord, RecoverHow } from "../../host/host.types.ts";
import type { UiMessage } from "../../managers/transcript.read.ts";
import { brainApi, type CheckpointResult } from "@/lib/brain.client.ts";
import type { Loaded } from "@/lib/chat.locate.ts";
import { continueAs, restartConnection, restartText, type ContinueMode, type RestartOutcome } from "@/lib/health.action.ts";
import { fetchTranscript, forget, interrupt, ManagersApiError, NotConfirmedError, pin, recover, rename, sendMessage, sendUntilLanded, stop, whyOf } from "@/lib/managers.client.ts";
import { setMode, type Mode } from "@/lib/managers.term.ts";

/** A message sent from this tab, shown with "sending…" until the host replays it (same uuid) to every client. */
export interface PendingSend {
  key: string;
  text: string;
  /** What he pointed at, without the brackets; shown, never part of `text`. */
  context?: string;
  uuid?: string;
  /** Only listed on the page, nothing is with the manager: judged by the quick agent, or waiting behind one that is. */
  held?: true;
  /** The quick agent took the words: it is doing them on screen. */
  screen?: true;
  /** When he sent it from here, in ms since the epoch; unset for one only listed by the host. */
  at?: number;
  error?: string;
  /** The send's outcome is unknown (nobody answered, even when asked again): the list says "Not confirmed", not "Not sent". */
  unconfirmed?: boolean;
  /** He asked for it back before it was read: no answer yet, gone for sure, read already (it stays), or nobody answered (he may ask again). */
  back?: "asking" | "done" | "read" | "failed";
  /** While it waits for a free place: how many messages start before it. */
  before?: number;
  /** Listed from the host's line (after a reload): its pictures are only there, so it cannot be changed or sent again. */
  bare?: true;
  /** How many images go with it (shown until the host answers) and, once it did, their stored refs (names included). */
  imageCount?: number;
  images?: AttachmentRef[];
}

/** Older messages from the transcript; `before` undefined = not fetched yet, null = start of the conversation reached. */
export interface Earlier {
  items: UiMessage[];
  before: number | null | undefined;
  loading: boolean;
  error: string | null;
}

export interface SessionActions {
  send: (text: string) => void;
  dismissPending: (key: string) => void;
  interrupt: () => void;
  stop: () => void;
  pin: (on: boolean) => void;
  /** Sets (null clears) the display name. */
  rename: (name: string | null) => void;
  /** Removes the manager from the list, then goes back to the Managers page (or does what the caller passed as `onForgot`). */
  forget: () => void;
  recover: (how: RecoverHow, note?: boolean) => void;
  continueFrom: (sessionId: string, mode: ContinueMode) => void;
  loadEarlier: () => void;
  /** "Checkpoint now": asks the host to update the project brain from this session. */
  checkpoint: () => void;
  /** Health action "Restart when idle" / "Restart with <next>": the session picks its connection again once quiet. */
  restartConnection?: () => void;
  /** Restarts the manager in chat or terminal mode; the status frame then switches the view. `force` = Switch anyway. */
  mode: (mode: Mode, force?: boolean) => void;
}

/** A mode switch the host refused with 409 (the manager is working): the message to show and the mode to retry with `force`. */
export interface SwitchBlock {
  mode: Mode;
  text: string;
}

const CONFLICT = 409;

/** A catch-up reads at most this many transcript pages of this many rows; what is older stays behind "Load earlier". */
export const CATCH_UP_PAGE = 50;
export const CATCH_UP_PAGES = 10;

/** How long the "Queued" note stays up, in ms. */
export const NOTE_MS = 5000;

const SAY = words({ queued: "Queued", nothing: "Nothing to checkpoint" }, { queued: "Masuk antrean", nothing: "Tidak ada yang perlu disimpan" });

/** What the checkpoint route's answer reads as in the session view. */
export const checkpointNote = (r: CheckpointResult): string => (r.queued ? SAY().queued : r.reason ?? SAY().nothing);

/**
 * A manager whose live events are gone (the host restarted) but whose transcript exists: its newest page is loaded without
 * asking. Tried once: a failure leaves the "Load earlier" button, and its reason, to the owner.
 */
export const showsHistory = (o: { ready: boolean; hasTranscript: boolean; messages: number; earlier: Earlier }): boolean =>
  o.ready && o.hasTranscript && o.messages === 0 && o.earlier.before === undefined && !o.earlier.loading && o.earlier.error === null;

/** Runs `call`, then hands its result to `after`. Not `after?.(await call())`: an optional call skips its arguments, so `call` would never run. */
export async function runStep<T>(call: () => Promise<T>, after?: (r: T) => void): Promise<void> {
  const r = await call();
  after?.(r);
}

/** Owner actions on one manager plus the transcript pager; failures land in `error` with the server's text. */
export function useSessionActions(id: string, onForgot: () => void = () => { location.hash = "#/managers"; }, onSwitched?: () => Promise<unknown>) {
  const [pending, setPending] = useState<PendingSend[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [switchBlock, setSwitchBlock] = useState<SwitchBlock | null>(null);
  const [earlier, setEarlier] = useState<Earlier>({ items: [], before: undefined, loading: false, error: null });

  const patch = (key: string, p: Partial<PendingSend>) => setPending((list) => list.map((x) => (x.key === key ? { ...x, ...p } : x)));

  const run = async (name: string, call: () => Promise<unknown>, after?: (r: unknown) => void) => {
    setBusy(name);
    setError(null);
    try {
      await runStep(call, after);
    } catch (e) {
      setError(whyOf(e));
    } finally {
      setBusy(null);
    }
  };

  // The pager's cursor, read through a ref: Locate calls loadEarlier again and again from one render, whose `earlier` is stale.
  const cursor = useRef<{ before: number | null | undefined; coming: Promise<Loaded> | null }>({ before: undefined, coming: null });
  const fetchPage = async (): Promise<Loaded> => {
    const c = cursor.current;
    if (c.before === null) return false;
    setEarlier((e) => ({ ...e, loading: true, error: null }));
    try {
      const page = await fetchTranscript(id, c.before);
      c.before = page.before;
      setEarlier((e) => ({ items: [...page.items, ...e.items], before: page.before, loading: false, error: null }));
      return true;
    } catch (e) {
      // No transcript yet (a fresh manager) is the start of the conversation, not an error.
      if (e instanceof ManagersApiError && e.status === 404) {
        c.before = null;
        setEarlier((x) => ({ ...x, before: null, loading: false }));
        return false;
      }
      setEarlier((x) => ({ ...x, loading: false, error: whyOf(e) }));
      return "failed";
    }
  };
  const hold = (read: Promise<Loaded>): Promise<Loaded> => {
    const coming: Promise<Loaded> = read.finally(() => { if (cursor.current.coming === coming) cursor.current.coming = null; });
    return (cursor.current.coming = coming);
  };
  /** Loads the previous page. Whoever asks while one is on its way gets that one's outcome. */
  const loadEarlier = (): Promise<Loaded> => cursor.current.coming ?? hold(fetchPage());

  const latest = useRef(earlier);
  latest.current = earlier;
  /**
   * Reads the transcript again from its newest page until `until` has seen what it needs, then replaces `earlier` once, calling
   * `swap` in the same commit. Resolves to why it failed, else null; nothing changes on a failure or once `alive` is false.
   */
  const catchUp = async (until: (ids: Set<string>) => boolean, swap: () => void, alive: () => boolean): Promise<string | null> => {
    let failed: string | null = null;
    const read = async (): Promise<Loaded> => {
      let items: UiMessage[] = [];
      let before: number | null | undefined;
      let found = false;
      try {
        for (let n = 0; n < CATCH_UP_PAGES && !found && before !== null && alive(); n++) {
          const page = await fetchTranscript(id, before, CATCH_UP_PAGE).catch((e: unknown) => {
            if (e instanceof ManagersApiError && e.status === 404) return { items: [], before: null };
            throw e;
          });
          items = [...page.items, ...items];
          before = page.before;
          found = until(new Set(items.map((m) => m.id)));
        }
      } catch (e) {
        failed = whyOf(e);
        return "failed";
      }
      if (!alive()) return false;
      // Older pages he already loaded stay in front of the new ones, unless the read never reached them (that would leave a hole).
      const old = latest.current;
      const fetched = new Set(items.map((m) => m.id));
      const cut = old.items.findIndex((m) => fetched.has(m.id));
      const kept = found ? (cut < 0 ? old.items : old.items.slice(0, cut)) : [];
      const next = kept.length && old.before !== undefined ? old.before : before;
      cursor.current.before = next;
      setEarlier({ items: [...kept, ...items], before: next, loading: false, error: null });
      swap();
      return true;
    };
    await hold((cursor.current.coming ?? Promise.resolve()).then(read));
    return failed;
  };

  const actions: SessionActions = {
    send: (text) => {
      const key = crypto.randomUUID();
      setPending((list) => [...list, { key, text, at: Date.now() }]);
      const uuid = crypto.randomUUID(); // kept across asks: a send nobody answered is asked again under it, never sent twice
      sendUntilLanded(() => sendMessage(id, text, uuid)).then(
        (r) => patch(key, { uuid: r.uuid }),
        (e: unknown) => patch(key, e instanceof NotConfirmedError ? { uuid, error: whyOf(e), unconfirmed: true } : { error: whyOf(e) }),
      );
    },
    dismissPending: (key) => setPending((list) => list.filter((x) => x.key !== key)),
    interrupt: () => void run("interrupt", () => interrupt(id)),
    stop: () => void run("stop", () => stop(id)),
    pin: (on) => void run("pin", () => pin(id, on)),
    rename: (name) => void run("rename", () => rename(id, name)),
    forget: () => void run("forget", () => forget(id), onForgot),
    recover: (how, note) =>
      void run("recover", () => recover(id, how, note), (r) => {
        // `new` starts a different session: follow it.
        const next = (r as ManagerRecord | null)?.id;
        if (next && next !== id) location.hash = `#/managers/${encodeURIComponent(next)}`;
      }),
    continueFrom: (sessionId, mode) =>
      void run("recover", () => continueAs(sessionId, mode), (nextId) => { location.hash = `#/managers/${encodeURIComponent(nextId as string)}`; }),
    loadEarlier: () => void loadEarlier(),
    checkpoint: () =>
      void run("checkpoint", () => brainApi.checkpoint(id), (r) => {
        setNote(checkpointNote(r as CheckpointResult));
        setTimeout(() => setNote(null), NOTE_MS);
      }),
    restartConnection: () =>
      void run("recover", () => restartConnection(id), (r) => {
        setNote(restartText((r as { outcome: RestartOutcome }).outcome));
        setTimeout(() => setNote(null), NOTE_MS);
      }),
    mode: (mode, force) =>
      void run("mode", async () => {
        setSwitchBlock(null);
        try {
          await setMode(id, mode, force);
          await onSwitched?.(); // still busy until the caller has the new record, where no status frame brings it
        } catch (e) {
          // 409 = switching would stop live work: show the host's message with Switch anyway instead of a plain error.
          if (!force && e instanceof ManagersApiError && e.status === CONFLICT) setSwitchBlock({ mode, text: e.serverMessage });
          else throw e;
        }
      }),
  };
  return { pending, busy, error, note, switchBlock, clearError: () => setError(null), earlier, loadEarlier, catchUp, actions };
}
