import { existsSync, statSync } from "node:fs";
import { markTick } from "./host.lag.ts";
import { Checkpointer, type CheckpointDeps, type CheckpointTrigger } from "../brain/brain.checkpoint.ts";
import { readDelta } from "../brain/brain.delta.ts";
import { writeMirror } from "../brain/brain.mirror.ts";
import { brainQueueFile } from "../brain/brain.paths.ts";
import { drainQueue, type QueueLine } from "../brain/brain.queue.ts";
import * as store from "../brain/brain.store.ts";
import { summarize } from "../brain/brain.summarize.ts";
import { parseBrainUpdate } from "../brain/brain.update.ts";
import { CliError } from "../cli.error.ts";
import type { ManagersSettings } from "../config/config.managers.ts";
import type { InstallRecord } from "../install/install.manifest.ts";
import type { UiEvent } from "./chat.events.ts";
import { brainDirFor, hooksCover, recordInjected, takeoverTurn, withSummary, type TakeoverWhy } from "./host.brain.inject.ts";
import { hookRequest } from "./host.brain.queue.ts";
import { brainHandlers } from "./host.brain.verbs.ts";
import type { HostHandlers } from "./host.socket.ts";
import type { HostEvent, ManagerRecord } from "./host.types.ts";
import type { BrainStatus } from "./manager.types.ts";

// The project brain inside the host (PLAN/10 §7.4, fallbacks of PLAN/12 §6): checkpoints, injection, takeover, verbs.

/** How often the hook queue (`brain/queue.jsonl`) is drained. */
export const QUEUE_DRAIN_INTERVAL_MS = 15_000;
/** A turn ending at or above this context fill forces one checkpoint per crossing (§7.4 trigger table); health warns later, at 90. */
export const CONTEXT_CHECKPOINT_PCT = 80;
/** Tools whose use means the turn may have changed the plan or the project. */
const CHANGE_TOOLS = new Set(["Agent", "Task", "Edit", "Write", "NotebookEdit", "Bash", "TaskCreate", "TaskUpdate", "TodoWrite"]);
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

export interface HostBrainDeps {
  /** Live records (the registry's `list`). */
  managers: () => ManagerRecord[];
  /** Fan-out to subscribers. */
  emit: (e: HostEvent) => void;
  /** The host's `claude` argv prefix; the summarizer needs a single binary. */
  claudeBin: string[];
  settings: ManagersSettings;
  log: (line: string) => void;
  /** test-only: replaces the summarizer call. */
  summarize?: CheckpointDeps["summarize"];
  /** Install records (manifest); a matching one with `hooks` means SessionStart injects. Refreshed by the host. */
  installs?: () => InstallRecord[];
  queueFile?: string;
  now?: () => number;
}

/**
 * Checkpoints per project (turn end, context ≥ 80 %, child exit, hook queue), first-turn injection, the takeover turn
 * of `recover how:"brain"` and the `brain.*` / `checkpoint` verbs.
 */
export class HostBrain {
  readonly checkpointer: Checkpointer;
  private readonly contextPct = new Map<string, number>();
  /** Managers whose current ≥ 80 % crossing already forced a checkpoint; re-armed when the fill drops or on compact. */
  private readonly contextFired = new Set<string>();
  /** Set by `beginClose()`: the host is stopping its children, so their exits must not start model runs. */
  private closing = false;
  private readonly memoryDirs = new Map<string, string>();
  private readonly changed = new Map<string, string | null>();
  /** Children whose SessionStart hook injects: `meta.injected` is recorded at their init (after the hook ran). */
  private readonly awaitInit = new Set<string>();
  /** Managers whose first turn already carries the summary (takeover). */
  private readonly preInjected = new Set<string>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private drainTimer: ReturnType<typeof setInterval> | undefined;
  private readonly now: () => number;

  constructor(private readonly d: HostBrainDeps) {
    this.now = d.now ?? Date.now;
    const single = d.claudeBin.length === 1;
    this.checkpointer = new Checkpointer({
      // ponytail: a multi-word prefix (tests, dev) can't be the summarizer's binary (it takes one path); such
      // checkpoints fail and retry. Upgrade: let brain.summarize take the argv prefix the registry spawns with.
      summarize: d.summarize ?? (single ? summarize : async () => { throw new Error("the summarizer needs a single claude binary, not a command prefix"); }),
      readDelta,
      parseBrainUpdate,
      claudeBin: d.claudeBin[0],
      // model and showUserText stay unset: the Checkpointer reads tiers.basic (haiku) and storePromptText fresh each run.
      settings: d.settings,
      now: this.now,
      setTimer: (fn, ms) => {
        const t = setTimeout(() => (this.timers.delete(t), fn()), ms);
        this.timers.add(t);
        return t;
      },
      clearTimer: (h) => (clearTimeout(h as ReturnType<typeof setTimeout>), this.timers.delete(h as ReturnType<typeof setTimeout>)),
      log: (level, m) => d.log(`brain ${level}: ${m}`),
    });
    this.checkpointer.onApplied((e) => {
      const ev: UiEvent = { type: "system", kind: "brain", text: `Brain updated · ${e.applied.length} changes` };
      const managerId = d.managers().find((m) => (m.sessionId ?? m.id) === e.session)?.id ?? e.session; // a checkpoint's session is Claude's, not the manager's, after /clear
      d.emit({ type: "ev", managerId, ev });
      const dir = this.memoryDirs.get(managerId);
      if (!dir) return;
      try {
        writeMirror(dir, e.key, e.view, { settings: d.settings });
      } catch (err) {
        d.log(`brain mirror for ${e.key} into ${dir} failed: ${msg(err)}`);
      }
    });
  }

  /** Drains the hook queue now and every QUEUE_DRAIN_INTERVAL_MS, and takes up the saves the previous host left failed. */
  start(): void {
    this.drain();
    this.retryFailed();
    this.drainTimer = setInterval(() => this.drain(), QUEUE_DRAIN_INTERVAL_MS);
  }

  /**
   * A recorded failure outlives the host whose timers were retrying it: one run per failing project (no burst when several
   * managers share it), for the chat with unsaved activity, else the last one used. The run itself is queued, not awaited.
   */
  private retryFailed(): void {
    const projects = new Map<string, ManagerRecord[]>();
    for (const m of this.d.managers()) if (m.transcriptPath && existsSync(m.transcriptPath)) projects.set(m.brainKey, [...(projects.get(m.brainKey) ?? []), m]);
    for (const [key, recs] of projects) {
      if (!this.status(recs[0]!).failure) continue;
      try {
        const { offsets } = store.readMeta(key);
        const unsaved = (m: ManagerRecord) => Number(statSync(m.transcriptPath!).size > (offsets[m.sessionId ?? m.id] ?? 0));
        const [pick] = recs.sort((a, b) => unsaved(b) - unsaved(a) || (b.lastEventAt ?? "").localeCompare(a.lastEventAt ?? ""));
        this.checkpointer.enqueue({ key, session: pick!.sessionId ?? pick!.id, transcriptPath: pick!.transcriptPath!, trigger: "turn_end", forced: true });
      } catch (err) {
        this.d.log(`brain ${key}: the failed save could not be taken up again: ${msg(err)}`);
      }
    }
  }

  /**
   * The host is stopping: no checkpoint starts from now on (exit, turn end, hook queue), the drain and retry timers
   * stop and a model run in flight is killed. Queue lines not drained yet stay on disk for the next host. Idempotent.
   */
  beginClose(): void {
    this.closing = true;
    this.dispose();
    this.checkpointer.close();
  }

  dispose(): void {
    clearInterval(this.drainTimer);
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  /**
   * Every queued hook line becomes one checkpoint request with its trigger; returns how many were accepted. A queue
   * file is deleted only after its lines were handed to the checkpointer, so a failure leaves them for the next drain.
   */
  drain(): number {
    if (this.closing) return 0;
    markTick("brain.drain");
    let queued = 0;
    try {
      drainQueue((lines) => {
        for (const l of lines) if (this.acceptLine(l)) queued++;
      }, this.d.queueFile ?? brainQueueFile());
    } catch (err) {
      this.d.log(`brain queue drain failed (unprocessed lines stay queued): ${msg(err)}`);
    }
    return queued;
  }

  /** Validates one hook line (`hookRequest`) and enqueues it; true when the checkpointer accepted it. */
  private acceptLine(l: QueueLine): boolean {
    const req = hookRequest(l, this.d.log);
    if (!req) return false;
    if (req.trigger === "compact") this.contextFired.delete(req.session);
    return this.checkpointer.enqueue(req).queued;
  }

  /** Host event tap: tracks change, context fill and auto memory dir, and triggers turn-end / context checkpoints. */
  onEvent(e: HostEvent): void {
    if (e.type !== "ev") return;
    const ev = e.ev as UiEvent;
    const id = e.managerId;
    if (ev.type === "meta") {
      if (ev.memoryDir) this.memoryDirs.set(id, ev.memoryDir);
      const rec = this.awaitInit.delete(id) ? this.find(id) : undefined;
      if (rec) this.recordInjected(rec.brainKey);
    } else if (ev.type === "message") {
      const write = ev.toolUses.some((t) => CHANGE_TOOLS.has(t.name)) || ev.text.includes("```BRAIN-UPDATE");
      if (write || this.changed.has(id)) this.changed.set(id, ev.text || this.changed.get(id) || null);
    } else if (ev.type === "system" && ev.kind === "compact") {
      this.contextFired.delete(id);
    } else if (ev.type === "turn_end") {
      let crossed = false;
      if (ev.contextPct !== undefined) {
        this.contextPct.set(id, ev.contextPct);
        if (ev.contextPct < CONTEXT_CHECKPOINT_PCT) this.contextFired.delete(id);
        else if (!this.contextFired.has(id)) {
          this.contextFired.add(id);
          crossed = true;
        }
      }
      const last = this.changed.get(id);
      const changed = this.changed.delete(id);
      if (crossed || changed) this.request(id, crossed ? "context" : "turn_end", last ?? undefined);
    }
  }

  /** Child exit: a forced `exit` checkpoint, unless the host is closing. */
  onExit(rec: ManagerRecord): void {
    this.changed.delete(rec.id);
    this.contextFired.delete(rec.id);
    if (this.closing) return;
    this.request(rec.id, "exit");
  }

  /** A forgotten manager: drops everything kept per manager id, so these maps shrink back. */
  forget(id: string): void {
    const sessionId = this.find(id)?.sessionId;
    for (const m of [this.contextPct, this.memoryDirs, this.changed]) m.delete(id);
    for (const s of [this.contextFired, this.awaitInit, this.preInjected]) s.delete(id);
    this.checkpointer.forgetSession(id);
    if (sessionId) this.checkpointer.forgetSession(sessionId);
  }

  /** The `checkpoint` verb: a forced run for the manager's project. */
  checkpoint(managerId: string): { queued: boolean; reason?: string } {
    const rec = this.find(managerId);
    if (!rec) throw new CliError(`manager ${managerId} not found`, 1, "not_found");
    if (!rec.transcriptPath) return { queued: false, reason: "no transcript yet" };
    return this.checkpointer.checkpointNow(rec.brainKey, rec.sessionId ?? rec.id, rec.transcriptPath);
  }

  /** Checkpoint state of the manager's project; a broken meta.json comes back as the failure. */
  status(rec: ManagerRecord): BrainStatus {
    try {
      return this.checkpointer.status(rec.brainKey);
    } catch (err) {
      return { running: false, costWeek: store.defaultMeta().costWeek, failure: { at: new Date(this.now()).toISOString(), cause: msg(err) } };
    }
  }

  /** What `health()` needs from the brain. */
  healthFacts(rec: ManagerRecord): { contextPct: number | null; brainFailure: string | null } {
    return { contextPct: this.contextPct.get(rec.id) ?? null, brainFailure: this.status(rec).failure?.cause ?? null };
  }

  /** `--add-dir` for a child: its brain dir (created 0700), so the manager can read brain.md in full. */
  addDirs(rec: ManagerRecord): string[] {
    try {
      return [brainDirFor(rec)];
    } catch (err) {
      this.d.log(`brain dir for ${rec.id} unavailable, no --add-dir: ${msg(err)}`);
      return [];
    }
  }

  /**
   * First turn of a new child. With the lifecycle hooks installed SessionStart injects and the turn is unchanged;
   * otherwise (and as the fallback while F9 is unverified) the summary is prepended. `meta.injected` is written here only.
   */
  firstTurn(rec: ManagerRecord, text: string): string {
    return this.summaryTurn(rec, text);
  }

  private summaryTurn(rec: ManagerRecord, text: string): string {
    if (this.preInjected.delete(rec.id)) return text;
    if (hooksCover(this.d.installs?.() ?? [], rec.cwd)) {
      this.awaitInit.add(rec.id);
      return text;
    }
    try {
      const out = withSummary(rec, text);
      if (!out) return text;
      this.recordInjected(rec.brainKey, out.etag);
      return out.text;
    } catch (err) {
      this.d.log(`brain inject for ${rec.id} skipped: ${msg(err)}`);
      return text;
    }
  }

  /** The takeover turn for a new manager replacing `old`; marks `newId` as injected so its first turn stays as is. */
  takeover(old: ManagerRecord, newId: string, why: TakeoverWhy): string {
    const turn = takeoverTurn(old, why);
    this.preInjected.add(newId);
    if (turn.etag) this.recordInjected(old.brainKey, turn.etag);
    return turn.text;
  }

  /** `checkpoint` and the `brain.*` verbs. */
  handlers(): HostHandlers {
    return brainHandlers({ now: this.now, checkpoint: (id) => this.checkpoint(id) });
  }

  private find(id: string): ManagerRecord | undefined {
    return this.d.managers().find((m) => m.id === id);
  }

  private request(id: string, trigger: CheckpointTrigger, lastAssistantText?: string): void {
    const rec = this.find(id);
    if (!rec?.transcriptPath) return;
    this.checkpointer.enqueue({ key: rec.brainKey, session: rec.sessionId ?? rec.id, transcriptPath: rec.transcriptPath, trigger, ...(lastAssistantText ? { lastAssistantText } : {}) });
  }

  private recordInjected(key: string, etag?: string): void {
    try {
      recordInjected(key, new Date(this.now()), etag);
    } catch (err) {
      this.d.log(`brain ${key}: could not record the injection: ${msg(err)}`);
    }
  }
}
