import { CliError } from "../cli.error.ts";
import { recordDelivered } from "../policy/policy.orders.delivered.ts";
import { loadConfigSync } from "../config/config.store.ts";
import { applySavedTitle, mergeTitle, TITLE_RANK, type SavedTitle } from "../server/chat.title.ts";
import { promptLine } from "../server/session.title.ts";
import type { Approval } from "./approvals.ts";
import type { UiEvent } from "./chat.events.ts";
import type { PermissionRequest } from "./chat.permission.ts";
import type { ChatProcess, Exit } from "./chat.process.ts";
import { writeOwned } from "./host.owned.ts";
import { flushState, hostLog, saveStateDebounced } from "./host.state.ts";
import type { HostState, ManagerRecord, ManagerStatus } from "./host.types.ts";
import { WriterLocks } from "./host.writer.ts";
import type { ChildExitHook, ExitInfo, LiveChild as Live, ModLaunch, RegistryDeps, TermLive } from "./manager.types.ts";
import { saveCarried } from "./workers.carry.ts";
import { WorkerRegistry } from "./workers.registry.ts";

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * The registry's shared state and plumbing (PLAN/10 §4): the records, the live children, hooks, persistence and guarded
 * side jobs. `RegistryCore` (manager.lifecycle.ts) adds boot and the child lifecycle on top.
 */
export abstract class RegistryBase {
  /** Delivers one app message to a manager (the delivery `managers message` uses). */
  abstract send(id: string, text: string, uuid: string): Promise<void>;

  readonly locks = new WriterLocks();
  /** Status each record had when the previous host run ended (crash recovery reads `working` ones). */
  readonly bootStatus = new Map<string, ManagerStatus>();
  protected state!: HostState;
  protected readonly live = new Map<string, Live>();
  /** Terminal-mode (PTY) children; they count toward the cap with `live`. */
  protected readonly terms = new Map<string, TermLive>();
  protected readonly exitHooks = new Set<ChildExitHook>();
  protected readonly cancelHooks = new Set<(id: string) => void>();
  /**
   * Workers of each manager's latest child; kept after it exits (all stopped then) so they still list. A new child's
   * registry carries over the resumable ones (`carryFrom`).
   */
  protected readonly lastWorkers = new Map<string, WorkerRegistry>();
  protected readonly now: () => Date;
  protected readonly log: (line: string) => void;
  /** Set by `stopAll`: no new child may start. */
  protected closing = false;

  // Message turns (manager.message.ts, #294) plug into the child lifecycle and delivery below them through these.
  /** Resolves once no message turn runs; `owner`: his words are next, so it is ended at once. */
  protected async leaveMessageTurn(_id: string, _owner: boolean): Promise<void> {}
  protected clearStaleLock(_id: string): void {}
  protected onMessageEvent(_rec: ManagerRecord, _live: Live, _e: UiEvent): void {}
  /** True when the child ended while it answered a message. */
  protected onMessageExit(_rec: ManagerRecord, _live: Live): boolean { return false; }
  protected adoptMessage(_rec: ManagerRecord, _live: Live): void {}
  /** True when the request was answered here, for a message turn. */
  protected answerInMessage(_live: Live, _child: ChatProcess, _req: PermissionRequest): boolean { return false; }

  constructor(protected readonly d: RegistryDeps) {
    this.now = d.now ?? (() => new Date());
    this.log = d.log ?? hostLog;
  }

  protected get(id: string): ManagerRecord {
    const rec = this.state.managers.find((m) => m.id === id);
    if (!rec) throw new CliError(`manager ${id} not found`, 1, "not_found");
    return rec;
  }

  protected pendingFor(id: string): Approval[] {
    return this.d.approvals.pending().filter((a) => a.managerId === id);
  }

  /** The mod for the next spawn of `id` (`RegistryDeps.mod`); a failure is logged and the child starts without it. */
  protected async modFor(id: string): Promise<ModLaunch | null> {
    try {
      return (await this.d.mod?.()) ?? null;
    } catch (err) {
      this.log(`manager ${id}: starting without the claude-manager mod: ${msg(err)}`);
      return null;
    }
  }

  /** An empty worker registry for manager `id`. */
  protected newWorkers(id: string): WorkerRegistry {
    const retryStop = async (taskId: string) => {
      const live = this.live.get(id);
      if (!live) throw new Error(`manager ${id} has no child to stop ${taskId} on`);
      return live.child.stopTask(taskId);
    };
    return new WorkerRegistry({ managerId: id, now: () => this.now().getTime(), retryStop, log: this.log, ...(this.d.findTranscript ? { transcriptOf: this.d.findTranscript } : {}) });
  }

  /** Records a turn the host (not the owner) wrote, before it is delivered: the prompt hook ignores it. */
  protected recordApp(rec: ManagerRecord, text: string): void {
    this.guard(rec.id, "recording a delivered turn", () => recordDelivered(rec.id, text));
  }

  /** Saves the manager's resumable workers (`host/workers/<id>.carried.json`) for the next host run. */
  protected saveWorkers(id: string): void {
    const w = this.lastWorkers.get(id);
    if (w) this.guard(id, "saving carried workers", () => saveCarried(id, w.exportCarried()));
  }

  /** The child-exit hooks (crash recovery, vault copy, brain), each one guarded. */
  protected runExitHooks(rec: ManagerRecord, exit: Exit, info: ExitInfo): void {
    for (const cb of this.exitHooks) {
      try {
        cb({ ...rec }, exit, info);
      } catch (err) {
        this.log(`manager ${rec.id}: exit hook failed: ${msg(err)}`);
      }
    }
  }

  protected setStatus(rec: ManagerRecord, status: ManagerStatus, force = false): void {
    if (rec.status === status && !force) return;
    rec.status = status;
    this.persist();
    this.d.onEvent({ type: "status", managerId: rec.id, status, manager: { ...rec } });
  }

  /** Saves a title the dashboard sent for `id` (`applySavedTitle`: never empty, never lower-ranked unless a prompt title is dropped); pushes and logs a change with `by`. 404. */
  setTitle(id: string, next: SavedTitle, by: string): ManagerRecord {
    const rec = this.get(id);
    if (applySavedTitle(rec, next)) {
      this.setStatus(rec, rec.status, true);
      this.log(`manager ${id}: title set from source rank ${next.rank}${next.dropPrompt ? ", prompt title dropped" : ""} (by ${by})`); // never the text: it may be a prompt
    }
    return { ...rec };
  }

  /**
   * A chat without a better title than "<folder> · <day>" takes the owner's prompt as its title right away: the dashboard's
   * copy of the prompt waits for transcript ingest. Only with "Keep prompt text" on; an unreadable config counts as off.
   */
  protected titleFromPrompt(rec: ManagerRecord, text: string): void {
    if ((rec.titleRank ?? TITLE_RANK.fallback) < TITLE_RANK.fallback && rec.title?.trim()) return;
    if (text.trimStart().startsWith("/")) return; // a slash command is no topic (the DB side skips its stored form too)
    let keep = false;
    try {
      keep = (this.d.keepPromptText ?? (() => loadConfigSync().storePromptText))();
    } catch (err) {
      this.log(`manager ${rec.id}: no title from the prompt, "Keep prompt text" unreadable: ${msg(err)}`);
    }
    const title = keep ? promptLine(text, true) : "";
    if (title && mergeTitle(rec, { title, rank: TITLE_RANK.prompt })) {
      this.setStatus(rec, rec.status, true);
      this.log(`manager ${rec.id}: title set from its first prompt`); // never the text
    }
  }

  protected syncOwned(): void {
    writeOwned(Object.fromEntries(this.state.managers.map((m) => [m.id, process.pid])));
  }

  protected persist(): void {
    (this.d.save ?? saveStateDebounced)({ version: 1, managers: this.state.managers, pins: this.state.pins });
  }

  /** `persist`, then writes now: a new child's pid must be on disk before a host crash, so boot can reap the orphan. */
  protected persistNow(id: string): void {
    this.persist();
    if (!this.d.save) this.guard(id, "saving state", flushState); // the debounced save retries on the next change
  }

  /** Runs a side job whose failure must not stop event fan-out or exit handling; logs it with the manager id. */
  protected guard(id: string, what: string, fn: () => unknown): void {
    try {
      fn();
    } catch (err) {
      this.log(`manager ${id}: ${what} failed: ${msg(err)}`);
    }
  }
}
