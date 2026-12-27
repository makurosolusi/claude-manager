import { closeSync, fstatSync, openSync, readSync, statSync } from "node:fs";
import { appendAlert } from "../alerts/alerts.queue.ts";
import { runNotify } from "../host/notify.ts";
import { watchText, watchTitle } from "../host/workers.text.ts";
import type { WorkerView } from "../host/workers.types.ts";
import { writeWatchDrain, type WatchDrain } from "../host/workers.unsafe.ts";
import { entries } from "../managers/subagent.read.ts";
import { findTranscript } from "../managers/transcript.read.ts";
import { BEAT_SWEEP_MS, beatSessions, readBeats, workerHealth, type Beat } from "../policy/heartbeat.ts";
import { ridOf } from "../verify/verify.types.ts";
import { BudgetMonitor } from "./budget.monitor.ts";
import { appendEpisode } from "./episodes.log.ts";
import { resetLoopAck } from "../policy/policy.drain.ts";
import { loopFindings } from "./loop.guard.ts";
import { declarePlan } from "./plan.declare.ts";
import { appendWaste, dailyReport, type WasteLine } from "./waste.report.ts";
import { waitGraph } from "./wait.graph.ts";
import { detect, newWatchState, noteShellOutput, observe, type Finding, type WatchState } from "./watchdog.detect.ts";
import { expectedMs, type DeclaredPlan } from "./watchdog.expect.ts";
import { ShellWatch } from "./shells.watch.ts";
import type { ShellInfo } from "../host/shells.types.ts";
import { WatchLadder, type LadderDeps, type WatchTarget } from "./watchdog.ladder.ts";
import { readTrace, TRACE_READ_MAX_BYTES } from "./worker.trace.ts";

// The host's watchdog tick (replaces the stall tick): every WATCH_INTERVAL_MS it reads each running worker's and each
// live manager's transcript from its last offset (in memory), runs the detectors and the wait graph, and steps the
// ladder. What it found is kept for the dashboard (`watchOf`). Network bytes per process are not available cheaply:
// long-cmd (an open command far past its class expectation) and the polling detector cover slow downloads.

/** The beat dirs are swept at most this often from the tick. */
export const SWEEP_INTERVAL_MS = 3_600_000;
/** Most bytes of the manager's transcript one acknowledgement check reads. */
const ACK_READ_MAX_BYTES = 2 * 1024 * 1024;
const RUNNING = new Set(["running", "stopping"]);
const MANAGER_AGENT = "manager";
const MIN = 60_000;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

export interface WatchManager { id: string; working: boolean; transcript: string | null }

export interface TickDeps extends Omit<LadderDeps, "log"> {
  /** Live managers: id, mid-turn, and the path of its own transcript (null while unknown). */
  managers(): WatchManager[];
  workers(managerId: string): WorkerView[];
  /** Agent ids of the workers whose permission request still waits for an answer. */
  asking?(managerId: string): Set<string>;
  /** The manager's running background shells; absent: none watched. */
  shells?(managerId: string): ShellInfo[];
  /** The worker's brief, for its `time cap:`; null when unknown. */
  brief(managerId: string, taskId: string): string | null;
  /** The worker's declared PLAN/EXPECT (`declarePlan`); null while undeclared. */
  plan?(managerId: string, agentId: string, transcriptPath: string | null, role: string, brief: string | null): DeclaredPlan | null;
  beats?(managerId: string): Map<string, Beat>;
  /** Removes beat dirs idle for over 24 h; called at most once per SWEEP_INTERVAL_MS. */
  sweep?(now: number): void;
  log(line: string): void;
  now?(): number;
  /** The manager's project key, for the waste report. */
  project?(managerId: string): string;
  /** Records an ended worker's token totals (`appendWaste`). */
  waste?(line: WasteLine, now: number): void;
  /** Publishes the daily waste report: notification title and text. */
  publish?(title: string, text: string): Promise<unknown>;
}

/** What the dashboard shows of a session, by `${managerId}/${agentId}`. Written by the host's tick. */
const board = new Map<string, { alert?: string; escalated?: boolean; waitsOn?: string; budget?: { used: number; limit: number } }>();

/** The watchdog's view of one worker (open alert, escalation, what it waits on), or undefined. */
export const watchOf = (managerId: string, agentId: string) => board.get(`${managerId}/${agentId}`);

/** Returns the tick. One ladder and the transcript offsets live in its closure. */
export function watchdogTicker(d: TickDeps): () => Promise<void> {
  const ladder = new WatchLadder(d);
  const shellWatch = new ShellWatch(d);
  const states = new Map<string, WatchState>();
  const monitor = new BudgetMonitor();
  // Per worker that waited for an answer: it writes no beat while blocked, so silence starts at `last`, and `total` is no run time.
  // `run` = the worker's `resumedAt` then: a wait before a resume is not inside the clock that starts there.
  const asked = new Map<string, { last: number; total: number; open: boolean; run?: string }>();
  let sweptAt = -Infinity;
  const read = (k: string, path: string | null, now: number): WatchState => {
    const st = states.get(k) ?? newWatchState(now);
    states.set(k, st);
    if (!path) st.lastGrowthAt = now; // no transcript to judge growth by: only the beat can say hang
    else {
      try {
        // First sight of a long transcript: start at its tail, so the detectors judge recent work, not hours-old entries.
        if (st.fresh) st.offset = Math.max(0, sizeOf(path) - TRACE_READ_MAX_BYTES);
        observe(st, readTrace(path, st.offset, st.seq), now);
        noteShellOutput(st, sizeOrNull, now);
      } catch (err) {
        d.log(`watchdog: ${k}: ${msg(err)}`);
      }
    }
    return st;
  };
  const end = (k: string, now: number) => {
    const [managerId, agentId] = k.split("/") as [string, string];
    ladder.close(managerId, agentId, now);
    const total = monitor.close(k);
    if (total && total.used > 0 && d.waste) {
      const line: WasteLine = { at: new Date(now).toISOString(), project: d.project?.(managerId) ?? managerId, managerId, agentId, role: total.role, used: total.used, wasted: total.wasted };
      try {
        d.waste(line, now);
      } catch (err) {
        d.log(`watchdog: waste line of ${agentId}: ${msg(err)}`);
      }
    }
    states.delete(k);
    asked.delete(k);
    board.delete(k);
  };

  async function manager(m: WatchManager, now: number, seen: Set<string>): Promise<void> {
    const views = d.workers(m.id);
    await shellWatch.step(m.id, d.shells?.(m.id) ?? [], now); // late and very-late background shells
    const asking = d.asking?.(m.id);
    const runs = new Map(views.map((w) => [w.agentId, w.resumedAt]));
    for (const [id, run] of runs) if (asked.get(`${m.id}/${id}`)?.run !== run) asked.delete(`${m.id}/${id}`);
    for (const id of asking ?? []) {
      const a = asked.get(`${m.id}/${id}`);
      asked.set(`${m.id}/${id}`, { last: now, total: a ? a.total + (a.open ? now - a.last : 0) : 0, open: true, run: runs.get(id) });
    }
    const beats = new Map([...(d.beats ?? readBeats)(m.id)].map(([id, b]) => [id, { ...b, ts: Math.max(b.ts, asked.get(`${m.id}/${id}`)?.last ?? b.ts) }]));
    const g = waitGraph(m.id, views, beats, now);
    const dead = new Map(g.dead.map((x) => [x.target.agentId, x]));
    for (const w of views) {
      if (!w.agentId || !RUNNING.has(w.status)) continue;
      const k = `${m.id}/${w.agentId}`;
      seen.add(k);
      const st = read(k, w.transcriptPath, now);
      const b = beats.get(w.agentId);
      const health = b ? workerHealth(b, now).state : null;
      const brief = d.brief(m.id, w.taskId);
      const plan = d.plan?.(m.id, w.agentId, w.transcriptPath, w.type, brief) ?? null;
      const expected = expectedMs(w.type, brief, plan);
      const startedAt = Date.parse(w.resumedAt ?? w.startedAt); // the time it sat ended is no work
      const gone = dead.get(w.agentId);
      const bud = monitor.step(k, w.transcriptPath, w.type, plan?.tokens);
      const found: Finding[] = gone
        ? [{ kind: "wait-dead", clear: true, detail: `wait-dead: ended ${Math.floor((now - gone.endedAt) / MIN)}m ago, still listed running`, suggest: "TaskStop it and read its transcript" }]
        : health === "done" || health === "ended" ? [] : detect(st, { now, startedAt: startedAt + (asked.get(k)?.total ?? 0), expectedMs: expected, beat: health, waiting: g.waitsOn.has(w.agentId) });
      const live = !gone && health !== "done" && health !== "ended";
      // Waiting for an answer is no stall: no alert, drain or stop, and the wait does not count against it afterwards.
      const asks = asking?.has(w.agentId) ?? false;
      if (asks) {
        st.lastGrowthAt = st.lastProgressAt = now;
        for (const c of st.open.values()) c.at = now;
      } else if (asked.has(k)) asked.get(k)!.open = false;
      const findings = asks ? [] : [...found, ...(bud.finding && live ? [bud.finding] : []), ...(live ? loopFindings(st) : [])];
      const rid = ridOf(w.agentId);
      const target: WatchTarget = {
        managerId: m.id, agentId: w.agentId, taskId: w.taskId, role: w.type, rid, unsafe: w.unsafe, tokens: bud.used,
        line: (f) => watchText({ rid, type: w.type, elapsedMin: Math.floor((now - startedAt) / MIN), expectedMin: Math.round(expected / MIN), detail: f.detail, suggest: f.suggest }),
        title: (f) => watchTitle(f.kind, w.type, rid),
      };
      await ladder.step(target, findings, now);
      board.set(k, { ...ladder.alertOf(m.id, w.agentId), budget: { used: bud.used, limit: bud.budget }, ...(g.waitsOn.has(w.agentId) ? { waitsOn: g.waitsOn.get(w.agentId) } : {}) });
    }
    if (!m.transcript) return;
    // The manager's own session: the same detectors, no time cap; idle or waiting on a worker is never a hang.
    const k = `${m.id}/${MANAGER_AGENT}`;
    seen.add(k);
    const st = read(k, m.transcript, now);
    const waiting = !m.working || views.some((w) => RUNNING.has(w.status));
    const findings = detect(st, { now, startedAt: now, expectedMs: null, beat: null, waiting });
    await ladder.step({
      managerId: m.id, agentId: MANAGER_AGENT, taskId: m.id, role: MANAGER_AGENT, rid: m.id.slice(0, 8), unsafe: true, tokens: 0, manager: true,
      line: (f) => watchText({ rid: m.id.slice(0, 8), type: MANAGER_AGENT, elapsedMin: 0, expectedMin: null, detail: f.detail, suggest: f.suggest }),
      title: (f) => `${f.kind}: manager ${m.id.slice(0, 8)}`,
    }, findings, now);
  }

  return async () => {
    const now = (d.now ?? Date.now)();
    if (d.sweep && now - sweptAt >= SWEEP_INTERVAL_MS) {
      sweptAt = now;
      try {
        d.sweep(now);
      } catch (err) {
        d.log(`heartbeat sweep failed: ${msg(err)}`);
      }
    }
    if (d.publish) {
      try {
        await dailyReport(now, d.publish);
      } catch (err) {
        d.log(`watchdog: daily waste report: ${msg(err)}`);
      }
    }
    const seen = new Set<string>();
    const live = d.managers();
    shellWatch.keep(new Set(live.map((m) => m.id)));
    for (const m of live) {
      try {
        await manager(m, now, seen);
      } catch (err) {
        d.log(`watchdog: manager ${m.id}: ${msg(err)}`);
        for (const k of states.keys()) if (k.startsWith(`${m.id}/`)) seen.add(k); // a failed read is no end
      }
    }
    for (const k of [...states.keys()]) if (!seen.has(k)) end(k, now);
  };
}

/** Size of a file, null when it is missing (a background shell's output file that went away). */
function sizeOrNull(path: string): number | null {
  try {
    return statSync(path).size;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`stat shell output ${path}: ${msg(err)}`, { cause: err });
  }
}

/** Size of a file, 0 when it is missing. */
function sizeOf(path: string | null): number {
  if (!path) return 0;
  try {
    return statSync(path).size;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw new Error(`stat manager transcript ${path}: ${msg(err)}`, { cause: err });
  }
}

/** True when an assistant entry (a reply or a tool call, never injected context) of `path` past `from` names any of `tokens`. */
export function assistantCites(path: string | null, from: number, tokens: string[]): boolean {
  if (!path) return false;
  const fd = openSync(path, "r");
  let text: string;
  try {
    const len = Math.max(0, Math.min(ACK_READ_MAX_BYTES, fstatSync(fd).size - from));
    const buf = Buffer.alloc(len);
    text = buf.subarray(0, len ? readSync(fd, buf, 0, len, from) : 0).toString("utf8");
  } finally {
    closeSync(fd);
  }
  const want = tokens.filter(Boolean);
  return entries(text, false).some((e) => e.type === "assistant" && want.some((t) => JSON.stringify(e.message?.content ?? "").includes(t)));
}

/** What the tick needs of the manager registry (`ManagerRegistry`). */
export interface WatchHost {
  list(): { id: string; pid: number | null; status: string; projectKey?: string }[];
  workerList(id: string): WorkerView[];
  approvalsOf?(id: string): { agentId?: string }[];
  shellInfos?(id: string): ShellInfo[];
  managerIdle(id: string): boolean;
  workerControl(id: string): {
    workers: {
      brief(taskId: string): { prompt: string } | null | undefined;
      markControlled(taskId: string, status: "stopping", by: "host", stopTo: "stopped"): void;
    };
    stopTask(taskId: string): Promise<unknown>;
    note(text: string): Promise<void>;
  };
}

/** The tick's deps on the live host: alert queue, drain file, notifier, episode log and the registry. */
export function hostWatchDeps(reg: WatchHost, notifyCommand: string[] | null, log: (line: string) => void): TickDeps {
  const drains = new Map<string, Map<string, string>>();
  const transcripts = new Map<string, string>();
  const transcript = (id: string) => transcripts.get(id) ?? (() => {
    const p = findTranscript(id);
    if (p) transcripts.set(id, p);
    return p;
  })();
  const writeDrains = (managerId: string) =>
    writeWatchDrain(managerId, [...(drains.get(managerId) ?? new Map())].map(([id, kind]): WatchDrain => ({ id, kind })));
  return {
    managers: () => reg.list().filter((m) => m.pid !== null).map((m) => ({ id: m.id, working: m.status === "working", transcript: transcript(m.id) })),
    workers: (id) => reg.workerList(id),
    asking: (id) => new Set((reg.approvalsOf?.(id) ?? []).flatMap((a) => a.agentId ?? [])),
    shells: (id) => reg.shellInfos?.(id) ?? [],
    brief: (id, taskId) => reg.workerControl(id).workers.brief(taskId)?.prompt ?? null,
    alert: (id, agentId, text) => appendAlert(id, { kind: "watch", agentId, text }).id,
    idle: (id) => reg.managerIdle(id),
    note: (id, text) => reg.workerControl(id).note(text),
    drain: (id, agentId, kind) => (resetLoopAck(id, agentId, kind), drains.set(id, (drains.get(id) ?? new Map()).set(agentId, kind)), writeDrains(id)),
    undrain: (id, agentId) => void (drains.get(id)?.delete(agentId) && writeDrains(id)),
    // Marked as the host's stop (not the owner's) so the dashboard and list_workers say who stopped it.
    stopTask: (id, taskId) => {
      const c = reg.workerControl(id);
      c.workers.markControlled(taskId, "stopping", "host", "stopped");
      return c.stopTask(taskId);
    },
    project: (id) => reg.list().find((m) => m.id === id)?.projectKey ?? id,
    waste: appendWaste,
    plan: (id, agentId, path, role, brief) => {
      try {
        return declarePlan(id, agentId, path, role, brief);
      } catch (err) {
        log(`watchdog: declared plan of ${agentId}: ${msg(err)}`); // no plan = the role's defaults
        return null;
      }
    },
    // The notice carries the whole report (the notifier cuts it); a failure throws so the day stays open for the next tick.
    publish: async (_title, text) => {
      const r = await runNotify(notifyCommand, { kind: "supervise", managerId: "supervise", title: text });
      if (!r.ok) throw new Error(`notify waste report: ${r.error}`);
    },
    notifyOwner: async (id, title) => {
      const r = await runNotify(notifyCommand, { kind: "supervise", managerId: id, title });
      if (!r.ok) log(`notify supervise: ${r.error}`);
    },
    mark: (id) => sizeOf(transcript(id)),
    acted: (id, from, tokens) => assistantCites(transcript(id), from, tokens),
    episode: (line) => appendEpisode(line, Date.parse(line.at)),
    sweep: (now) => void beatSessions(BEAT_SWEEP_MS, now, true),
    log,
  };
}
