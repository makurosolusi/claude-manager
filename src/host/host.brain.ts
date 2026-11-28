import { Checkpointer, type CheckpointDeps, type CheckpointTrigger } from "../brain/brain.checkpoint.ts";
import { readDelta } from "../brain/brain.delta.ts";
import { writeMirror } from "../brain/brain.mirror.ts";
import { BRAIN_KEY_RE, brainQueueFile, ensureBrainDir } from "../brain/brain.paths.ts";
import { checkQueueLine, drainQueue, type QueueLine } from "../brain/brain.queue.ts";
import * as store from "../brain/brain.store.ts";
import { summarize } from "../brain/brain.summarize.ts";
import { parseBrainUpdate } from "../brain/brain.update.ts";
import { CliError } from "../cli.error.ts";
import type { ManagersSettings } from "../config/config.managers.ts";
import type { InstallRecord } from "../install/install.manifest.ts";
import type { UiEvent } from "./chat.events.ts";
import { hooksCover, takeoverTurn, withSummary } from "./host.brain.inject.ts";
import { brainHandlers } from "./host.brain.verbs.ts";
import type { HostHandlers } from "./host.socket.ts";
import type { HostEvent, ManagerRecord } from "./host.types.ts";
import type { BrainStatus } from "./manager.types.ts";
import { projectRootOf } from "./pins.ts";

// The project brain inside the host (PLAN/10 §7.4, fallbacks of PLAN/12 §6): checkpoints, injection, takeover, verbs.

/** How often the hook queue (`brain/queue.jsonl`) is drained. */
export const QUEUE_DRAIN_INTERVAL_MS = 15_000;
/** A turn ending at or above this context fill forces one checkpoint per crossing (§7.4 trigger table); health warns later, at 90. */
export const CONTEXT_CHECKPOINT_PCT = 80;
/** Tools whose use means the turn may have changed the plan or the project. */
const CHANGE_TOOLS = new Set(["Agent", "Task", "Edit", "Write", "NotebookEdit", "Bash", "TaskCreate", "TaskUpdate", "TodoWrite"]);
const HOOK_TRIGGERS: Record<string, CheckpointTrigger> = { "pre-compact": "compact", stop: "stop", "session-end": "session_end" };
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
      d.emit({ type: "ev", managerId: e.session, ev });
      const dir = this.memoryDirs.get(e.session);
      if (!dir) return;
      try {
        writeMirror(dir, e.key, e.view, { settings: d.settings });
      } catch (err) {
        d.log(`brain mirror for ${e.key} into ${dir} failed: ${msg(err)}`);
      }
    });
  }

  /** Drains the hook queue now and every QUEUE_DRAIN_INTERVAL_MS. */
  start(): void {
    this.drain();
    this.drainTimer = setInterval(() => this.drain(), QUEUE_DRAIN_INTERVAL_MS);
  }

  /** Call before the host stops its children: `onExit` checkpoints are skipped from now on. */
  beginClose(): void {
    this.closing = true;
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

  /** Validates one hook line (it is outside input) and enqueues it; true when the checkpointer accepted it. */
  private acceptLine(l: QueueLine & { key?: unknown }): boolean {
    const trigger = HOOK_TRIGGERS[l.trigger];
    if (typeof l.key !== "string" || !BRAIN_KEY_RE.test(l.key) || !trigger) {
      this.d.log(`brain queue: skipped a line for session ${l.session} (bad key or trigger ${JSON.stringify(l.trigger)})`);
      return false;
    }
    const checked = checkQueueLine(l);
    if ("reason" in checked) {
      this.d.log(`brain queue: rejected a line for session ${JSON.stringify(l.session).slice(0, 60)}: ${checked.reason}`);
      return false;
    }
    if (trigger === "compact") this.contextFired.delete(l.session);
    return this.checkpointer.enqueue({ key: l.key, session: l.session, transcriptPath: checked.path, trigger, forced: trigger !== "stop" }).queued;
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

  /** The `checkpoint` verb: a forced run for the manager's project. */
  checkpoint(managerId: string): { queued: boolean; reason?: string } {
    const rec = this.find(managerId);
    if (!rec) throw new CliError(`manager ${managerId} not found`, 1, "not_found");
    if (!rec.transcriptPath) return { queued: false, reason: "no transcript yet" };
    return this.checkpointer.checkpointNow(rec.brainKey, rec.id, rec.transcriptPath);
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
      const dir = ensureBrainDir(rec.brainKey);
      const meta = store.readMeta(rec.brainKey);
      if (!meta.cwd) store.writeMeta(rec.brainKey, { ...meta, cwd: projectRootOf(rec.cwd) });
      return [dir];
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
  takeover(old: ManagerRecord, newId: string): string {
    const turn = takeoverTurn(old);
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
    this.checkpointer.enqueue({ key: rec.brainKey, session: rec.id, transcriptPath: rec.transcriptPath, trigger, ...(lastAssistantText ? { lastAssistantText } : {}) });
  }

  private recordInjected(key: string, etag?: string): void {
    try {
      const meta = store.readMeta(key);
      store.writeMeta(key, { ...meta, injected: { etag: etag ?? store.readBrain(key).etag, at: new Date(this.now()).toISOString() } });
    } catch (err) {
      this.d.log(`brain ${key}: could not record the injection: ${msg(err)}`);
    }
  }
}
