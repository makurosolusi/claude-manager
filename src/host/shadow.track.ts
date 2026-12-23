import { within } from "./chat.lines.ts";
import type { HostEvent, ManagerRecord } from "./host.types.ts";
import { APP_MARK } from "../policy/policy.orders.delivered.ts";
import type { ToolUse, UiEvent } from "./chat.events.ts";
import type { Begun, EntryMeta, Project, Projects } from "./shadow.project.ts";
import type { ChangeEntry } from "./shadow.types.ts";

/** How long a turn waits for its first snapshot before it is recorded as untracked. */
export const FIRST_SNAPSHOT_WAIT_MS = 3000;
/** How long shutdown waits for snapshots still running git. */
export const SETTLE_TIMEOUT_MS = 5000;
const msg =(err: unknown) => (err instanceof Error ? err.message : String(err));

export interface TrackerDeps {
  projects: Projects;
  /** Sends a closed entry to the manager's subscribers as a `changes` event. */
  emit: (managerId: string, entry: ChangeEntry) => void;
  log: (m: string) => void;
  waitMs?: number;
}

interface Opened { project: Project; begun: Begun | null }
/** A running turn: `sending` = its tool calls that send a message and have no result yet, `messages` = those that went out. */
interface OpenTurn { meta: EntryMeta; opened: Promise<Opened | null>; sending: Set<string>; messages: number }
type TaskEv = Extract<UiEvent, { type: "task" }>;

/** The label of a turn Claude started by itself. */
const OWN_TURN_LABEL = "Claude's follow-up";
/** A command that runs one of claude-manager's own senders (not one that only mentions it). */
const SENDER = /(?:^|&&|;|\n)\s*claude-manager\s+(?:telegram\s+(?:send|photo|video)|nodes\s+(?:send|ask|reply))\b(?!.*--help)/;
const sendsMessage = (t: ToolUse): boolean => t.name === "Bash" && SENDER.test(String((t.input as { command?: unknown } | null)?.command ?? ""));

/**
 * One open Undo entry per chat turn and per background worker. A turn opens just before its message is written
 * (`beforeTurn`), or when claude starts one by itself, and closes on `turn_end`; a worker opens on `task started` and closes on its notification.
 * Everything here is best effort: a failure is logged and the turn goes on untracked.
 */
export class ChangeTracker {
  private readonly turns = new Map<string, OpenTurn>();
  /** Per manager: the owner message its current reply answers. */
  private readonly replies = new Map<string, string>();
  private readonly workers = new Map<string, Promise<{ project: Project; begun: Begun } | null>>();
  private readonly cwds = new Map<string, string>();
  /** Snapshots and closings still running git; shutdown waits for them (`settled`) so no git outlives the host. */
  private readonly inflight = new Set<Promise<unknown>>();
  constructor(private readonly d: TrackerDeps) {}

  private track<T>(p: Promise<T>): Promise<T> {
    this.inflight.add(p);
    const done = () => void this.inflight.delete(p);
    p.then(done, done);
    return p;
  }

  /**
   * Resolves once every snapshot and entry closing started so far has finished (each one logs its own failure), or after
   * `timeoutMs` with a log of how many are left: a hung git in a big repo must not stall the host's shutdown.
   */
  async settled(timeoutMs = SETTLE_TIMEOUT_MS): Promise<void> {
    const drain = async () => { while (this.inflight.size) await Promise.allSettled([...this.inflight]); };
    if ((await within(drain(), timeoutMs)) === "timeout") this.d.log(`changes: ${this.inflight.size} snapshot(s) still running after ${timeoutMs} ms; shutting down anyway`);
  }

  /**
   * Snapshots the project before the user's message `uuid` reaches claude. Waits at most `waitMs`; a slower snapshot
   * (a big tree) carries on in the shadow repo, but the turn is then recorded as untracked. Never throws.
   */
  async beforeTurn(rec: ManagerRecord, uuid: string): Promise<void> {
    this.cwds.set(rec.id, rec.cwd);
    await this.openTurn(rec.id, rec.cwd, { id: uuid, kind: "turn", managerId: rec.id, turnId: uuid });
  }

  /** Takes the manager's slot at once (so an event meanwhile starts no second turn), then snapshots once the turn before it is closed. */
  private async openTurn(managerId: string, cwd: string, meta: EntryMeta): Promise<void> {
    const closing = this.closeTurn(managerId); // a turn that never ended (child killed) must not hide the next one
    const opened = closing.then(() => this.snapshot(cwd, meta)).catch((err: unknown) => {
      this.d.log(`changes: tracking turn ${meta.id} of ${managerId} failed: ${msg(err)}`);
      return null;
    });
    this.turns.set(managerId, { meta, opened, sending: new Set(), messages: 0 });
    await opened;
  }

  private async snapshot(cwd: string, meta: EntryMeta): Promise<Opened | null> {
    const project = await this.d.projects.get(cwd);
    if (!project) return null;
    meta.turnId ??= project.rows().find((r) => r.kind === "turn" && r.managerId === meta.managerId)?.turnId ?? meta.id; // after a host restart: the chat's last reply
    const snap = this.track(project.begin(meta));
    snap.catch((err: unknown) => this.d.log(`changes: snapshot before turn ${meta.id} failed: ${msg(err)}`)); // a late failure must not go unhandled
    let timer: Timer | undefined;
    const late = new Promise<null>((r) => (timer = setTimeout(() => r(null), this.d.waitMs ?? FIRST_SNAPSHOT_WAIT_MS)));
    const begun = await Promise.race([snap, late]).catch(() => null);
    clearTimeout(timer);
    if (begun) project.open(begun);
    else project.untracked(meta);
    return { project, begun };
  }

  /** Feed every host event; a turn's start and end, `user`, `task` and a manager leaving (exited, suspended) matter. */
  onEvent(e: HostEvent): void {
    // The child is gone, so no `turn_end` will come: close the open turn, or Changes shows "still working" until the next message.
    if (e.type === "status" && (e.status === "exited" || e.status === "suspended")) void this.track(this.closeTurn(e.managerId));
    if (e.type !== "ev") return;
    const ev = e.ev as UiEvent;
    if (ev.type === "turn_end") void this.track(this.closeTurn(e.managerId));
    else if (ev.type === "task") this.task(e.managerId, ev);
    else if (ev.type === "user") this.said(e.managerId, ev.uuid, ev.text);
    else if (ev.type === "meta") this.ownTurn(e.managerId, ev.cwd);
    else if (ev.type === "message") {
      this.ownTurn(e.managerId);
      for (const t of ev.toolUses) if (sendsMessage(t)) this.turns.get(e.managerId)?.sending.add(t.id);
    } else if (ev.type === "tool_result") {
      const turn = this.turns.get(e.managerId);
      if (turn?.sending.delete(ev.toolUseId) && !ev.isError) turn.messages++;
    }
  }

  /** Claude works with no turn open: it started one by itself (a helper reported), so nothing called `beforeTurn`. It belongs to the chat's current reply. */
  private ownTurn(managerId: string, childCwd?: string): void {
    const cwd = this.cwds.get(managerId) ?? childCwd;
    if (this.turns.has(managerId) || !cwd) return;
    this.cwds.set(managerId, cwd);
    void this.track(this.openTurn(managerId, cwd, { id: crypto.randomUUID(), kind: "turn", managerId, turnId: this.replies.get(managerId) ?? null, label: OWN_TURN_LABEL }));
  }

  /** Claude read message `uuid`: the owner's starts a reply, a host note goes on with the one before (as the chat shows it: `repliesOf`). */
  private said(managerId: string, uuid: string, text: string): void {
    const turn = this.turns.get(managerId);
    if (!text.startsWith(APP_MARK)) this.replies.set(managerId, uuid);
    if (turn) turn.meta.turnId = this.replies.get(managerId) ?? turn.meta.turnId;
  }

  private async closeTurn(managerId: string): Promise<void> {
    const t = this.turns.get(managerId);
    if (!t) return;
    this.turns.delete(managerId);
    const o = await t.opened;
    const entry = o?.begun ? await o.project.finish(o.begun, t.messages) : o?.project.rows().find((r) => r.id === t.meta.id);
    if (entry) this.d.emit(managerId, entry);
  }

  private task(managerId: string, ev: TaskEv): void {
    const key = `${managerId}:${ev.taskId}`;
    const cwd = this.cwds.get(managerId);
    if (ev.phase === "started" && cwd && !this.workers.has(key)) {
      const turnId = this.turns.get(managerId)?.meta.turnId ?? this.replies.get(managerId) ?? null;
      this.workers.set(key, this.track(this.d.projects.get(cwd).then(async (project) => {
        if (!project) return null;
        const begun = await project.begin({ id: `task:${ev.taskId}`, kind: "worker", managerId, turnId });
        project.open(begun);
        return { project, begun };
      }).catch((err: unknown) => (this.d.log(`changes: tracking task ${ev.taskId} failed: ${msg(err)}`), null))));
    } else if (ev.phase === "notification") {
      const slot = this.workers.get(key);
      if (!slot) return;
      this.workers.delete(key);
      void this.track(slot.then(async (s) => {
        const entry = s && await s.project.finish(s.begun);
        if (entry?.files.length) this.d.emit(managerId, entry);
      }));
    }
  }
}
