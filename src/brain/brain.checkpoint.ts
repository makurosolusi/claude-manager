import { CliError } from "../cli.error.ts";
import { claudeCmd, DEFAULT_CLAUDE_BIN } from "../claude/claude.bin.ts";
import { loadConfigSync } from "../config/config.store.ts";
import { MANAGERS_DEFAULTS, type ManagersSettings } from "../config/config.managers.ts";
import { savedLine } from "./brain.fit.ts";
import { globalCandidates, suggestGlobal } from "./brain.global.store.ts";
import { applyOps } from "./brain.ops.ts";
import * as realStore from "./brain.store.ts";
import { BRAIN_STALE_CODE } from "./brain.store.ts";
import type { AppliedEvent, CheckpointDeps, CheckpointStatus, EnqueueInput, EnqueueResult } from "./brain.checkpoint.types.ts";
import type { BrainHistoryLine, BrainItemSrc, BrainMeta, BrainOp, BrainView } from "./brain.types.ts";

export type { AppliedEvent, CheckpointDeps, CheckpointStatus, CheckpointTrigger, DeltaResult, EnqueueInput, EnqueueResult } from "./brain.checkpoint.types.ts";

/** Forced triggers of the same kind for one session within this window are one checkpoint. */
export const COALESCE_WINDOW_MS = 30_000;
/** Minutes to wait before retry 1, 2 and 3 of a failed checkpoint (PLAN/10 §7.4 step 5); the last repeats while it fails. */
export const RETRY_DELAYS_MIN = [1, 5, 30] as const;
const MS_PER_MIN = 60_000;
const DELTA_MAX_BYTES = 24 * 1024;
const SESSION_TAG_CHARS = 8;

interface Job extends EnqueueInput {
  attempt: number;
}
interface KeyState {
  chain: Promise<void>;
  running: boolean;
  lastAcceptedAt?: number;
  forcedAt: Map<string, number>;
  /** Pending retry timer per session, so one session's success never cancels another's retry. */
  retries: Map<string, unknown>;
  /** Abandoned sessions: a run of one still in flight records nothing and is not retried. */
  abandoned: Set<string>;
}

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const isStale = (err: unknown) => err instanceof CliError && err.exitCode === BRAIN_STALE_CODE;
const isGone = (err: unknown, path: string) => (err as NodeJS.ErrnoException).code === "ENOENT" && (err as NodeJS.ErrnoException).path === path;
/** Removes the failure from `meta` when it is `session`'s (or names none): another session's stays unsaved. */
const clearFailure = (meta: BrainMeta, session: string) => {
  if ((meta.failure?.session ?? session) === session) delete meta.failure;
};

/** Serial, throttled, diff-based brain checkpoints per project key (PLAN/10 §7.4). */
export class Checkpointer {
  private readonly states = new Map<string, KeyState>();
  private readonly listeners: ((e: AppliedEvent) => void)[] = [];
  private readonly store;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private readonly settings: Pick<ManagersSettings, "brainCheckpointMinIntervalMin">;
  /** Set by `close()`: nothing new runs and the running model call is killed. */
  private closed = false;
  private readonly abort = new AbortController();

  constructor(private readonly deps: CheckpointDeps) {
    this.store = deps.store ?? realStore;
    this.now = deps.now ?? Date.now;
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
    this.settings = deps.settings ?? MANAGERS_DEFAULTS;
  }

  /** Registers a callback fired after a checkpoint changed the brain. */
  onApplied(cb: (e: AppliedEvent) => void): void {
    this.listeners.push(cb);
  }

  /** Accepts a checkpoint request, or drops it when it is throttled (turn_end) or coalesced (forced). */
  enqueue(input: EnqueueInput): EnqueueResult {
    if (this.closed) return { queued: false, reason: "closing" };
    const state = this.state(input.key);
    const at = this.now();
    const forced = input.forced ?? input.trigger !== "turn_end";
    if (forced) {
      const tag = `${input.session}:${input.trigger}`;
      const last = state.forcedAt.get(tag);
      if (last !== undefined && at - last < COALESCE_WINDOW_MS) return { queued: false, reason: "coalesced" };
      state.forcedAt.set(tag, at);
    } else if (state.lastAcceptedAt !== undefined && at - state.lastAcceptedAt < this.settings.brainCheckpointMinIntervalMin * MS_PER_MIN) {
      return { queued: false, reason: "throttled" };
    }
    state.lastAcceptedAt = at;
    state.abandoned.delete(input.session);
    if (input.trigger === "manual") this.clearRetry(state, input.session); // his Retry takes the pending one's place
    this.dispatch(state, { ...input, attempt: 0 });
    return { queued: true };
  }

  /** The owner's "Checkpoint now": a forced run that skips the turn-end throttle. */
  checkpointNow(key: string, session: string, transcriptPath: string): EnqueueResult {
    return this.enqueue({ key, session, transcriptPath, trigger: "manual", forced: true });
  }

  /** Drops a forgotten session's coalescing stamps from every key (a pending retry still runs and clears itself). */
  forgetSession(session: string): void {
    for (const s of this.states.values()) for (const tag of s.forcedAt.keys()) if (tag.startsWith(`${session}:`)) s.forcedAt.delete(tag);
  }

  /** Nothing can save this session's activity any more (chat deleted, transcript gone): no more retries, no failure. */
  abandon(key: string, session: string): void {
    const state = this.state(key);
    state.abandoned.add(session);
    this.clearRetry(state, session);
    const meta = this.store.readMeta(key);
    if (!meta.failure) return;
    const next = { ...meta };
    clearFailure(next, session);
    if (!next.failure) this.save(key, meta, next);
  }

  /**
   * The host is stopping: refuses new requests, drops queued and retry runs, and kills the model run in flight (its
   * process group). Their offsets stay put, so the next host's checkpoint covers the same activity.
   */
  close(): void {
    this.closed = true;
    for (const s of this.states.values()) {
      for (const h of s.retries.values()) this.clearTimer(h);
      s.retries.clear();
    }
    this.abort.abort();
  }

  /** Resolves when everything queued for `key` so far has run. */
  whenIdle(key: string): Promise<void> {
    return this.state(key).chain;
  }

  status(key: string): CheckpointStatus {
    const meta = this.store.readMeta(key);
    const failure = meta.failure && { ...meta.failure };
    delete failure?.transcriptPath; // goes to the page
    return { running: this.state(key).running, lastCheckpointAt: meta.lastCheckpointAt, failure, costWeek: meta.costWeek };
  }

  private state(key: string): KeyState {
    let s = this.states.get(key);
    if (!s) this.states.set(key, (s = { chain: Promise.resolve(), running: false, forcedAt: new Map(), retries: new Map(), abandoned: new Set() }));
    return s;
  }

  private dispatch(state: KeyState, job: Job): void {
    state.chain = state.chain.then(() => this.run(state, job));
  }

  /** One checkpoint; never rejects, so a failure can't break the key's queue. */
  private async run(state: KeyState, job: Job): Promise<void> {
    if (this.closed) return;
    state.running = true;
    try {
      await this.checkpoint(job);
      this.clearRetry(state, job.session);
    } catch (err) {
      this.failed(state, job, err);
    } finally {
      state.running = false;
    }
  }

  private clearRetry(state: KeyState, session: string): void {
    const h = state.retries.get(session);
    if (h !== undefined) this.clearTimer(h);
    state.retries.delete(session);
  }

  private failed(state: KeyState, job: Job, err: unknown): void {
    const cause = msg(err);
    if (this.closed) return void this.deps.log?.("info", `brain checkpoint for ${job.key} dropped, the host is stopping: ${cause}`);
    const delay = RETRY_DELAYS_MIN[Math.min(job.attempt, RETRY_DELAYS_MIN.length - 1)]!;
    this.deps.log?.("warn", `brain checkpoint for ${job.key} failed (attempt ${job.attempt + 1}): ${cause}`);
    if (state.abandoned.has(job.session)) return;
    if (isGone(err, job.transcriptPath)) {
      try {
        this.abandon(job.key, job.session);
      } catch (metaErr) {
        this.deps.log?.("error", `brain checkpoint failure for ${job.key} could not be cleared: ${msg(metaErr)}`);
      }
      return;
    }
    this.clearRetry(state, job.session);
    state.retries.set(job.session, this.setTimer(() => this.dispatch(state, { ...job, attempt: job.attempt + 1 }), delay * MS_PER_MIN));
    if (job.attempt < RETRY_DELAYS_MIN.length) return;
    try {
      const meta = this.store.readMeta(job.key);
      this.save(job.key, meta, { ...meta, failure: { at: meta.failure?.at ?? new Date(this.now()).toISOString(), cause, session: job.session, transcriptPath: job.transcriptPath } });
    } catch (metaErr) {
      this.deps.log?.("error", `brain checkpoint failure for ${job.key} could not be recorded: ${msg(metaErr)}`);
    }
  }

  /** One checkpoint; what the model run cost is counted even when the run or the write later fails. */
  private async checkpoint(job: Job): Promise<void> {
    const spent = { usd: 0, counted: false };
    try {
      await this.work(job, spent);
    } catch (err) {
      if (!spent.counted && spent.usd > 0) {
        try {
          this.addCost(job.key, spent.usd);
        } catch (costErr) {
          this.deps.log?.("error", `brain cost for ${job.key} could not be recorded: ${msg(costErr)}`);
        }
      }
      throw err;
    }
  }

  private async work(job: Job, spent: { usd: number; counted: boolean }): Promise<void> {
    const { key, session } = job;
    const meta = this.store.readMeta(key);
    const delta = this.deps.readDelta(job.transcriptPath, meta.offsets[session] ?? 0, { maxBytes: DELTA_MAX_BYTES, showUserText: this.deps.showUserText });
    if (!delta.changed || !delta.text.trim()) {
      this.deps.log?.("info", `brain checkpoint for ${key} skipped: empty delta (${job.trigger})`);
      if (delta.nextOffset !== (meta.offsets[session] ?? 0) || meta.failure) {
        const next: BrainMeta = { ...meta, offsets: { ...meta.offsets, [session]: delta.nextOffset } };
        clearFailure(next, session); // nothing of this session is waiting to be saved
        this.save(key, meta, next);
      }
      return;
    }
    const fast = this.deps.parseBrainUpdate(job.lastAssistantText ?? delta.lastAssistantText ?? "");
    const source: BrainItemSrc = fast ? "update" : "model";
    let model: { ops: BrainOp[]; costUsd: number; model: string } | undefined;
    const when = () => new Date(this.now()).toISOString();
    let applied: BrainOp[] = [];
    let view: BrainView | undefined;
    for (let tries = 0; tries < 2 && !view; tries++) {
      const current = this.store.readBrain(key);
      if (!fast && !model) {
        try {
          model = await this.deps.summarize({ brain: current, delta: delta.text, model: this.deps.model ?? loadConfigSync().tiers.basic, claudeBin: claudeCmd(this.deps.claudeBin ?? DEFAULT_CLAUDE_BIN), signal: this.abort.signal });
        } catch (err) {
          spent.usd = Number((err as { costUsd?: unknown }).costUsd) || 0; // SummarizeError carries what the failed run cost
          throw err;
        }
        spent.usd = model.costUsd;
      }
      const res = applyOps(current, fast ?? model?.ops ?? [], { source, session: session.slice(0, SESSION_TAG_CHARS), now: when() });
      for (const r of res.rejected) this.deps.log?.("warn", `brain op rejected for ${key}: ${r.reason}`);
      const line: BrainHistoryLine = { ts: when(), source: fast ? "brain-update" : "checkpoint", session, trigger: job.trigger, ops: res.applied, inverse: res.inverse };
      if (res.rolled.length) line.rolled = res.rolled;
      if (model) Object.assign(line, { model: model.model, cost_usd: model.costUsd });
      try {
        view = res.applied.length ? this.store.writeBrain(key, res.brain, current.etag, line) : current;
      } catch (err) {
        if (!isStale(err) || tries === 1) throw new Error(`brain checkpoint ${key}: write failed: ${msg(err)}`, { cause: err });
        continue; // 412: the brain changed while the model ran; re-read and re-apply once
      }
      applied = res.applied;
      if (res.rolled.length) this.deps.log?.("info", `brain checkpoint for ${key}: ${savedLine(res.rolled.length)}`);
      if (!applied.length && model) this.store.appendHistory(key, line); // nothing changed, but the run cost something
    }
    const suggested = model ? globalCandidates(applied) : [];
    if (suggested.length) {
      await suggestGlobal(key, suggested, when()).catch((err: unknown) => this.deps.log?.("warn", `brain global suggestions for ${key} not filed: ${msg(err)}`));
    }
    this.finish(job, delta.nextOffset, model?.costUsd ?? 0);
    spent.counted = true;
    if (applied.length && view) this.emit({ key, session, trigger: job.trigger, source: fast ? "brain-update" : "checkpoint", applied, view });
  }

  private costWeekWith(meta: BrainMeta, costUsd: number): BrainMeta["costWeek"] {
    const week = realStore.weekStartOf(new Date(this.now()));
    const costWeek = meta.costWeek.weekStart === week ? meta.costWeek : { weekStart: week, usd: 0 };
    return { weekStart: week, usd: costWeek.usd + costUsd };
  }

  private addCost(key: string, costUsd: number): void {
    const meta = this.store.readMeta(key);
    this.store.writeMeta(key, { ...meta, costWeek: this.costWeekWith(meta, costUsd) });
  }

  private save(key: string, before: BrainMeta, next: BrainMeta): void {
    this.store.writeMeta(key, next);
    if (!!before.failure === !!next.failure && before.failure?.session === next.failure?.session) return;
    try {
      this.deps.onFailureChange?.(key);
    } catch (err) {
      this.deps.log?.("error", `brain failure listener failed for ${key}: ${msg(err)}`);
    }
  }

  /** Advances the offset, stamps the checkpoint, adds the cost to this week's total and clears this session's failure. */
  private finish(job: Job, nextOffset: number, costUsd: number): void {
    const meta = this.store.readMeta(job.key);
    const next: BrainMeta = {
      ...meta,
      offsets: { ...meta.offsets, [job.session]: nextOffset },
      lastCheckpointAt: new Date(this.now()).toISOString(),
      costWeek: this.costWeekWith(meta, costUsd),
    };
    clearFailure(next, job.session);
    this.save(job.key, meta, next);
  }

  private emit(e: AppliedEvent): void {
    for (const cb of this.listeners) {
      try {
        cb(e);
      } catch (err) {
        this.deps.log?.("error", `brain onApplied listener failed for ${e.key}: ${msg(err)}`);
      }
    }
  }
}
