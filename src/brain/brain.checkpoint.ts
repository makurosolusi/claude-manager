import { CliError } from "../cli.error.ts";
import { loadConfigSync } from "../config/config.store.ts";
import { MANAGERS_DEFAULTS, type ManagersSettings } from "../config/config.managers.ts";
import { applyOps } from "./brain.ops.ts";
import * as realStore from "./brain.store.ts";
import { BRAIN_STALE_CODE } from "./brain.store.ts";
import type { BrainHistoryLine, BrainItemSrc, BrainMeta, BrainOp, BrainView } from "./brain.types.ts";

export type CheckpointTrigger = "turn_end" | "context" | "exit" | "compact" | "stop" | "session_end" | "manual";

/** Forced triggers of the same kind for one session within this window are one checkpoint. */
export const COALESCE_WINDOW_MS = 30_000;
/** Minutes to wait before retry 1, 2 and 3 of a failed checkpoint (PLAN/10 §7.4 step 5). */
export const RETRY_DELAYS_MIN = [1, 5, 30] as const;
const MS_PER_MIN = 60_000;
const DELTA_MAX_BYTES = 24 * 1024;
const SESSION_TAG_CHARS = 8;
const DEFAULT_CLAUDE_BIN = "claude";

/** What this file needs of summarize-07's modules, injected so they can be faked. */
export interface DeltaResult {
  text: string;
  nextOffset: number;
  changed: boolean;
  lastAssistantText: string | null;
}
export interface CheckpointDeps {
  summarize: (args: { brain: BrainView; delta: string; model: string; claudeBin: string; timeoutMs?: number }) => Promise<{ ops: BrainOp[]; costUsd: number; model: string }>;
  readDelta: (path: string, offset: number, opts: { maxBytes: number; showUserText?: boolean }) => DeltaResult;
  parseBrainUpdate: (text: string) => BrainOp[] | null;
  store?: Pick<typeof realStore, "readBrain" | "writeBrain" | "appendHistory" | "readMeta" | "writeMeta">;
  /** Epoch ms. */
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  settings?: Pick<ManagersSettings, "brainCheckpointMinIntervalMin">;
  showUserText?: boolean;
  claudeBin?: string;
  /** Defaults to the `basic` tier model of config.json. */
  model?: string;
  log?: (level: "info" | "warn" | "error", message: string) => void;
}

export interface EnqueueInput {
  key: string;
  session: string;
  transcriptPath: string;
  trigger: CheckpointTrigger;
  forced?: boolean;
  lastAssistantText?: string;
}
export interface EnqueueResult {
  queued: boolean;
  reason?: "throttled" | "coalesced";
}
export interface CheckpointStatus {
  running: boolean;
  lastCheckpointAt?: string;
  failure?: BrainMeta["failure"];
  costWeek: BrainMeta["costWeek"];
}
export interface AppliedEvent {
  key: string;
  session: string;
  trigger: CheckpointTrigger;
  source: "checkpoint" | "brain-update";
  applied: BrainOp[];
  view: BrainView;
}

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
}

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const isStale = (err: unknown) => err instanceof CliError && err.exitCode === BRAIN_STALE_CODE;

/** Serial, throttled, diff-based brain checkpoints per project key (PLAN/10 §7.4). */
export class Checkpointer {
  private readonly states = new Map<string, KeyState>();
  private readonly listeners: ((e: AppliedEvent) => void)[] = [];
  private readonly store;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private readonly settings: Pick<ManagersSettings, "brainCheckpointMinIntervalMin">;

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
    this.dispatch(state, { ...input, attempt: 0 });
    return { queued: true };
  }

  /** The owner's "Checkpoint now": a forced run that skips the turn-end throttle. */
  checkpointNow(key: string, session: string, transcriptPath: string): EnqueueResult {
    return this.enqueue({ key, session, transcriptPath, trigger: "manual", forced: true });
  }

  /** Resolves when everything queued for `key` so far has run. */
  whenIdle(key: string): Promise<void> {
    return this.state(key).chain;
  }

  status(key: string): CheckpointStatus {
    const meta = this.store.readMeta(key);
    return { running: this.state(key).running, lastCheckpointAt: meta.lastCheckpointAt, failure: meta.failure, costWeek: meta.costWeek };
  }

  private state(key: string): KeyState {
    let s = this.states.get(key);
    if (!s) this.states.set(key, (s = { chain: Promise.resolve(), running: false, forcedAt: new Map(), retries: new Map() }));
    return s;
  }

  private dispatch(state: KeyState, job: Job): void {
    state.chain = state.chain.then(() => this.run(state, job));
  }

  /** One checkpoint; never rejects, so a failure can't break the key's queue. */
  private async run(state: KeyState, job: Job): Promise<void> {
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
    const delay = RETRY_DELAYS_MIN[job.attempt];
    this.deps.log?.("warn", `brain checkpoint for ${job.key} failed (attempt ${job.attempt + 1}): ${cause}`);
    if (delay !== undefined) {
      this.clearRetry(state, job.session);
      state.retries.set(job.session, this.setTimer(() => this.dispatch(state, { ...job, attempt: job.attempt + 1 }), delay * MS_PER_MIN));
      return;
    }
    state.retries.delete(job.session);
    try {
      this.store.writeMeta(job.key, { ...this.store.readMeta(job.key), failure: { at: new Date(this.now()).toISOString(), cause } });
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
      if (delta.nextOffset !== (meta.offsets[session] ?? 0)) this.store.writeMeta(key, { ...meta, offsets: { ...meta.offsets, [session]: delta.nextOffset } });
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
          model = await this.deps.summarize({ brain: current, delta: delta.text, model: this.deps.model ?? loadConfigSync().tiers.basic, claudeBin: this.deps.claudeBin ?? DEFAULT_CLAUDE_BIN });
        } catch (err) {
          spent.usd = Number((err as { costUsd?: unknown }).costUsd) || 0; // SummarizeError carries what the failed run cost
          throw err;
        }
        spent.usd = model.costUsd;
      }
      const res = applyOps(current, fast ?? model?.ops ?? [], { source, session: session.slice(0, SESSION_TAG_CHARS), now: when() });
      for (const r of res.rejected) this.deps.log?.("warn", `brain op rejected for ${key}: ${r.reason}`);
      try {
        view = res.applied.length ? this.store.writeBrain(key, res.brain, current.etag) : current;
      } catch (err) {
        if (!isStale(err) || tries === 1) throw new Error(`brain checkpoint ${key}: write failed: ${msg(err)}`, { cause: err });
        continue; // 412: the brain changed while the model ran; re-read and re-apply once
      }
      applied = res.applied;
      if (applied.length || model) {
        const line: BrainHistoryLine = { ts: when(), source: fast ? "brain-update" : "checkpoint", session, trigger: job.trigger, ops: applied, inverse: res.inverse };
        if (res.rolled.length) line.rolled = res.rolled;
        if (model) Object.assign(line, { model: model.model, cost_usd: model.costUsd });
        this.store.appendHistory(key, line);
      }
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

  /** Advances the offset, stamps the checkpoint, adds the cost to this week's total and clears any failure. */
  private finish(job: Job, nextOffset: number, costUsd: number): void {
    const meta = this.store.readMeta(job.key);
    const next: BrainMeta = {
      ...meta,
      offsets: { ...meta.offsets, [job.session]: nextOffset },
      lastCheckpointAt: new Date(this.now()).toISOString(),
      costWeek: this.costWeekWith(meta, costUsd),
    };
    delete next.failure;
    this.store.writeMeta(job.key, next);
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
