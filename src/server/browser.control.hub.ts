import { clearNeedsYou } from "../browser/browser.attention.ts";
import { setControl } from "../browser/browser.control.ts";
import type { BrowserDeps } from "../browser/browser.deps.ts";
import { noteOwnerUse } from "../browser/browser.profiles.ts";
import { reap } from "../browser/browser.reap.ts";
import { readSessions, updateSession, type StoredSession } from "../browser/browser.registry.ts";
import type { TerminalInput } from "../config/config.managers.ts";
import { anomaliesOf, isBlankUrl } from "../browser/browser.signals.ts";
import { sessionView } from "./browser.api.ts";
import { sendFrame } from "./browser.frames.ts";
import type { SeenState, SeenView } from "./browser.seen.hub.ts";
import { createStepTail, type StepBatch } from "./browser.steps.ts";
import { inputRefusal, type TermWs } from "./managers.term.ts";
import type { ServerFrame } from "./managers.types.ts";

// Who holds each browser, seen from the dashboard: take over / hand back (bcontrol), the 30 s hand-back once the
// owner's last tab is gone, the session list pushed as bevent, and the 60 s reap tick (which first marks every
// watched session active, so a session someone looks at is never reaped as idle).

/** How often the dashboard reaps idle and dead sessions. */
export const REAP_INTERVAL_MS = 60_000;
/** How often the session files are read for changes to push (CLI agents write them from other processes). */
export const SESSION_SCAN_MS = 1000;
/** With the owner in control and no tab of theirs left, control goes back to the agent after this. */
export const HAND_BACK_MS = 30_000;
export const DASHBOARD = "dashboard";
const STATUS = { badRequest: 400, forbidden: 403, notFound: 404, internal: 500 } as const;

export interface ControlHubOptions {
  deps: () => BrowserDeps;
  readOnly: boolean;
  terminalInput: () => TerminalInput;
  handBackMs?: number;
  reapMs?: number;
  scanMs?: number;
  /** Every session the broker has a feed for, how many viewers it has now, and how many of them watch it full size (stage). */
  feeds(): Iterable<{ id: string; viewers: number; stage: number }>;
  /** Browsers we did not start (browser.seen.hub.ts), pushed in bevent next to the sessions. */
  seen?(): SeenState;
  /** The most browsers at once, sent in bevent as `cap`. */
  cap?(): number;
  /** Every scan: the sessions and detected browsers as they are now (the new-browser chime watches this). */
  onList?(sessions: readonly StoredSession[], seen: readonly SeenView[]): void;
  /** The sockets watching this session now (they get its bstep frames). */
  viewersOf(id: string): Iterable<TermWs>;
  /** A session's file is gone: end its views. */
  gone(id: string): void;
  /** Some socket with input rights watches this session now: the owner is still there. */
  present(id: string): boolean;
  /** A session the owner held changed hands: "owner" on take-over, "agent" on hand-back, null once closed. Seen on any write, from any process. */
  onControl?(id: string, control: "owner" | "agent" | null): void;
  /** Another dashboard runs on this home: a hold whose owner tab was never seen here may be theirs. */
  otherDashboard?(): boolean;
}

type Send = (ws: TermWs, frame: ServerFrame) => void;

/** Nobody waits for an owner-started session the owner holds while no agent is attached: no automatic hand-back. */
const handsBack = (s: StoredSession) => s.control === "owner" && !!s.controlBy?.startsWith(DASHBOARD) && !(s.startedBy === "owner" && !s.attached);

export function createControlHub(send: Send, sockets: Iterable<TermWs>, o: ControlHubOptions) {
  const handBackMs = o.handBackMs ?? HAND_BACK_MS;
  /** Sockets that took control, per session: when the last one goes, the hand-back countdown starts. */
  const owners = new Map<string, Set<TermWs>>();
  const handBacks = new Map<string, { at: number; timer: ReturnType<typeof setTimeout> }>();
  /** Sessions last seen held by the owner, for onControl. */
  const held = new Set<string>();
  const tail = createStepTail();
  /** Since when each session's page is blank, for the "blank" badge. */
  const blank = new Map<string, number>();
  /** Sessions whose last bstep a socket could not take (backed up): its next one is a reset. */
  const lost = new WeakMap<TermWs, Set<string>>();
  /** Held sessions this dashboard has seen its own owner at. */
  const mine = new Set<string>();
  let lastList: string | null = null;
  let reaping = false;
  let stopped = false;
  const refuse = (ws: TermWs, id: string, status: number, error: string) => send(ws, { type: "berror", id, error, status });
  const here = (id: string) => !!owners.get(id)?.size || o.present(id);

  function cancelHandBack(id: string) {
    const h = handBacks.get(id);
    if (h) clearTimeout(h.timer);
    handBacks.delete(id);
  }

  /** Starts the countdown back to the agent; bevent carries its end (`handBackAt`) for the tile. */
  function startHandBack(id: string) {
    if (handBacks.has(id) || o.readOnly) return;
    const timer = setTimeout(() => {
      handBacks.delete(id);
      if (here(id)) return;
      setControl(id, "agent", `${DASHBOARD}:auto`)
        .then((rec) => rec && clearNeedsYou(id))
        .catch((err: Error) => console.warn(`dashboard: hand ${id} back to the agent: ${err.message}`))
        .finally(push);
    }, handBackMs);
    handBacks.set(id, { at: Date.now() + handBackMs, timer });
  }

  async function control(ws: TermWs, id: string, take: unknown) {
    const why = inputRefusal(o.readOnly, ws.data.by, o.terminalInput);
    if (why) return refuse(ws, id, STATUS.forbidden, why);
    if (typeof take !== "boolean") return refuse(ws, id, STATUS.badRequest, "bcontrol: take must be a boolean");
    try {
      const rec = await setControl(id, take ? "owner" : "agent", `${DASHBOARD}:${ws.data.by}`);
      if (!rec) return refuse(ws, id, STATUS.notFound, `no browser session ${id}`);
      cancelHandBack(id);
      if (take) noteOwnerUse(rec);
      if (take) owners.set(id, (owners.get(id) ?? new Set()).add(ws));
      else (owners.delete(id), clearNeedsYou(id)); // the owner dealt with what the agent needed them for
    } catch (err) {
      console.error(`dashboard: ${take ? "take over" : "hand back"} ${id}: ${(err as Error).message}`);
      return refuse(ws, id, STATUS.internal, `${take ? "take over" : "hand back"} ${id}: ${(err as Error).message}`);
    }
    push();
  }

  /** Sends a session's new rows to the sockets watching it; one that could not take the last batch gets `reset` instead. */
  function sendSteps(id: string, step: StepBatch) {
    for (const ws of o.viewersOf(id)) {
      const lostBefore = lost.get(ws)?.has(id) ?? false;
      const frame: ServerFrame = lostBefore || step.reset ? { type: "bstep", id, from: step.from + step.rows.length, rows: [], reset: true } : { type: "bstep", id, from: step.from, rows: step.rows };
      const sent = sendFrame(ws, JSON.stringify(frame));
      const set = lost.get(ws) ?? new Set<string>();
      if (sent) set.delete(id);
      else set.add(id);
      lost.set(ws, set);
    }
  }

  /** Reads the sessions, ends views of closed ones, starts orphaned countdowns, and sends bevent when the list changed. */
  function push() {
    if (stopped) return; // a late scan, a closing socket or a take-over still in flight
    const live = readSessions();
    const ids = new Set(live.map((s) => s.id));
    const found = o.seen?.();
    // A detected browser's live view lasts while the scan still finds it.
    const watchable = new Set([...ids, ...(found?.seen.map((s) => s.id) ?? [])]);
    for (const { id } of [...o.feeds()]) if (!watchable.has(id)) o.gone(id);
    for (const id of [...owners.keys(), ...handBacks.keys()]) if (!ids.has(id)) (owners.delete(id), cancelHandBack(id));
    // The owner took over from a dashboard that has since restarted or lost every tab: count down from now.
    // The owner is there while a tab of theirs took control or watches with input rights (an owner-started session is
    // held from the start, with no bcontrol): only once none is left does the countdown run.
    for (const s of live) {
      if (s.control !== "owner") mine.delete(s.id);
      else if (here(s.id)) mine.add(s.id);
      if (handsBack(s) && !here(s.id) && (mine.has(s.id) || !o.otherDashboard?.())) startHandBack(s.id);
    }
    for (const s of live) if (!handsBack(s) || here(s.id)) cancelHandBack(s.id);
    for (const s of live) {
      const owner = s.control === "owner";
      if (owner === held.has(s.id)) continue;
      if (owner) held.add(s.id);
      else held.delete(s.id);
      o.onControl?.(s.id, owner ? "owner" : "agent");
    }
    for (const id of [...held]) if (!ids.has(id)) (held.delete(id), o.onControl?.(id, null));
    tail.keep(ids);
    const now = o.deps().now();
    for (const id of [...blank.keys()]) if (!ids.has(id)) blank.delete(id);
    const sessions = live.map((s) => {
      const polled = tail.poll(s.id);
      if (polled.step) sendSteps(s.id, polled.step);
      if (!isBlankUrl(s.url)) blank.delete(s.id);
      else if (!blank.has(s.id)) blank.set(s.id, now);
      const signals = { ...polled.signals, blankSince: blank.get(s.id) ?? null };
      const anomalies = anomaliesOf(signals, { now, control: s.control, needsYou: !!(s.attention && s.needsYouAt), createdAt: s.createdAt });
      return sessionView(s, handBacks.get(s.id)?.at ?? null, { signals, anomalies });
    });
    const frame: ServerFrame = { type: "bevent", sessions, ...(found && { seen: found.seen, seenError: found.error }), ...(o.cap && { cap: o.cap() }) };
    o.onList?.(live, found?.seen ?? []);
    const json = JSON.stringify(frame);
    if (json === lastList) return;
    lastList = json;
    for (const ws of sockets) if (ws.data.hello) send(ws, frame);
  }

  function scan() {
    try {
      push();
    } catch (err) {
      console.warn(`dashboard: read browser sessions: ${(err as Error).message}`);
    }
  }

  function reapTick() {
    if (reaping) return;
    reaping = true;
    const now = o.deps().now();
    // Only a full-size (stage) view is someone using the page: a thumbnail on the dashboard must not keep it open forever.
    for (const { id } of [...o.feeds()].filter((f) => f.stage > 0)) updateSession(id, (r) => void (r.lastBeat = Math.max(r.lastBeat, now)));
    reap(o.deps())
      .then((r) => {
        for (const f of r.failed) console.warn(`dashboard: browser reap could not close ${f.id}: ${f.error}`);
        if (r.closed.length) scan();
      })
      .catch((err: Error) => console.warn(`dashboard: browser reap: ${err.message}`))
      .finally(() => (reaping = false));
  }

  const scanTimer = setInterval(scan, o.scanMs ?? SESSION_SCAN_MS);
  const reapTimer = o.readOnly ? null : setInterval(reapTick, o.reapMs ?? REAP_INTERVAL_MS);

  return {
    control,
    scan,
    /** A socket closed (its views already ended): if it was the owner's last presence for a session, the hand-back countdown starts. */
    leaveAll(ws: TermWs) {
      for (const [id, set] of owners) if (set.delete(ws) && !set.size) owners.delete(id);
      scan();
    },
    stop() {
      stopped = true;
      clearInterval(scanTimer);
      if (reapTimer) clearInterval(reapTimer);
      for (const id of [...handBacks.keys()]) cancelHandBack(id);
    },
  };
}
