import { wireContent } from "../attachments/picture.marks.ts";
import type { ImageBlock } from "./chat.attachments.ts";
import { ControlChannel, successAck } from "./chat.control.ts";
import { mapLine, newMapState, publicEvent, type ToolUse, type UiEvent } from "./chat.events.ts";
import { classifyExit, emit, signalGroup, within, type Exit } from "./chat.lines.ts";
import { parsePermissionRequest, permissionResponse, type PermissionRequest, type PermissionResult } from "./chat.permission.ts";
import { OpenCalls, Ring } from "./chat.ring.ts";
import { adoptFilePort, pipePort, spawnFilePort, type ChatSpawnOptions, type ChildPort } from "./chat.stdio.ts";
import type { ChildSnapshot } from "./host.handoff.types.ts";
import { restoreState, snapshotOf, type ChildState } from "./chat.handoff.ts";
import { CANCEL_MESSAGE_ACK_MS, INTERRUPT_ACK_MS, SET_MODEL_ACK_MS, SET_PERMISSION_MODE_ACK_MS, SETTINGS_ACK_MS, STDERR_TAIL_MAX, STOP_SIGINT_AFTER_MS, STOP_SIGKILL_AFTER_MS, STOP_SIGTERM_AFTER_MS, STOP_TASK_ACK_MS, USER_MESSAGE_MAX_BYTES, type ChatTimeouts } from "./chat.timeouts.ts";

export type { Exit } from "./chat.lines.ts";
export type { ChatSpawnOptions } from "./chat.stdio.ts";
export * from "./chat.timeouts.ts";

type Json = Record<string, any>;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** One `claude -p` stream-json child (spec §5): NDJSON in, UI events out, stdio approvals, interrupt and stop. */
export class ChatProcess {
  readonly ring = new Ring();
  readonly mapState = newMapState();
  /** Resolves once the child exited and stdout/stderr are drained (or `DRAIN_AFTER_EXIT_MS` passed). */
  readonly exited: Promise<Exit>;
  private readonly calls = new OpenCalls();
  private readonly t: ChatTimeouts;
  private readonly eventCbs = new Set<(e: UiEvent) => void>();
  private readonly exitCbs = new Set<(exit: Exit, openCalls: ToolUse[]) => void>();
  private readonly permCbs = new Set<(req: PermissionRequest) => void>();
  private readonly pending = new Map<string, PermissionRequest>();
  private readonly control = new ControlChannel((m) => this.write(m), (p, ms) => this.race(p, ms));
  private capabilities: string[] | null = null;
  private sessionId = "";
  private permissionMode = "";
  private stdinOpen = true;
  private stopping = false;
  private interruptSignalled = false;
  private stopPromise: Promise<Exit> | null = null;
  /** The child's last stderr (capped), read for a turn error nothing else explains. */
  stderrTail = "";
  private result: { exit: Exit; openCalls: ToolUse[] } | null = null;
  /** User-message uuids written to the child and not yet echoed (`--replay-user-messages`), with their text. */
  private readonly unechoed = new Map<string, string>();
  private readonly adopted: boolean;
  /** It echoes what it reads (`yes`), or it worked without an echo (`no`: a Claude Code that never does); unset while neither was seen. */
  private echoes?: "yes" | "no";

  static spawn(cmd: string[], opts: ChatSpawnOptions): ChatProcess {
    const files = opts.id && process.platform !== "win32";
    return new ChatProcess(files ? spawnFilePort(opts.id!, cmd, opts.cwd, opts.env) : pipePort(cmd, opts.cwd, opts.env), opts.timeouts);
  }

  /**
   * Takes over a child the previous host handed off (`snap` from its `handoff()` or `checkpoint()`); `alive` false drains it
   * and reports the exit. Approvals in `answered` (the old host already wrote their answer) are never raised again.
   */
  static reattach(id: string, pid: number, snap: ChildSnapshot, alive: boolean, timeouts?: Partial<ChatTimeouts>, answered?: ReadonlySet<string>): ChatProcess {
    return new ChatProcess(adoptFilePort(id, pid, { out: snap.offset, err: snap.errOffset }, alive), timeouts, snap, answered);
  }

  private constructor(private readonly port: ChildPort, timeouts?: Partial<ChatTimeouts>, snap?: ChildSnapshot, private readonly answered: ReadonlySet<string> = new Set()) {
    this.t = {
      sigintAfterMs: STOP_SIGINT_AFTER_MS, sigtermAfterMs: STOP_SIGTERM_AFTER_MS, sigkillAfterMs: STOP_SIGKILL_AFTER_MS,
      interruptAckMs: INTERRUPT_ACK_MS, stopTaskAckMs: STOP_TASK_ACK_MS, setModelAckMs: SET_MODEL_ACK_MS, settingsAckMs: SETTINGS_ACK_MS,
      setPermissionModeAckMs: SET_PERMISSION_MODE_ACK_MS, cancelMessageAckMs: CANCEL_MESSAGE_ACK_MS, ...timeouts,
    };
    this.adopted = !!snap;
    if (snap) Object.assign(this, restoreState(this.state(), snap));
    for (const id of answered) this.pending.delete(id);
    this.exited = port.exited.then(({ code, signal }) => {
      const exit: Exit = { code, signal, reason: classifyExit(code, this.stderrTail, { stopping: this.stopping, interruptSignalled: this.interruptSignalled }), stderrTail: this.stderrTail, ...(this.mapState.garbled ? { garbled: this.mapState.garbled } : {}) };
      this.stdinOpen = false;
      this.pending.clear();
      this.result = { exit, openCalls: this.calls.list() };
      emit(this.exitCbs, exit, this.result.openCalls);
      return exit;
    });
    port.start((l) => this.onLine(l), (text) => (this.stderrTail = (this.stderrTail + text).slice(-STDERR_TAIL_MAX)));
  }

  get pid(): number {
    return this.port.pid;
  }

  /** The permission mode it last said it runs in; "" before it said one. */
  get mode(): string {
    return this.permissionMode;
  }

  /** Stdout bytes handled so far (file ports; 0 on pipes), for the out-file cap. */
  outBytes = (): number => this.port.files?.offsets().out ?? 0;

  /** Unechoed turn texts, adopted child only: what may be taken back is otherwise known from the sends themselves (manager.takeback.ts). */
  unechoedTurns = (): { uuid: string; text: string }[] => (this.adopted ? [...this.unechoed].map(([uuid, text]) => ({ uuid, text })) : []);

  /**
   * After the exit: the turns written to it that it never read, oldest first. The echo is the proof that one was read; a child that
   * answered without ever echoing cannot be asked, so it left none.
   */
  unreadTurns = (): { uuid: string; text: string }[] => (this.adopted || this.echoes !== "no" ? [...this.unechoed].map(([uuid, text]) => ({ uuid, text })) : []);

  /** Hands the child to the next host: awaits stdin writes (up to `ms`), stops reading, returns the state at that offset; null (kept) on pipes, after exit, or undrained. */
  async handoff(ms: number): Promise<ChildSnapshot | null> {
    const f = this.port.files;
    if (!f || this.result || !(await f.drain(ms)) || this.result) return null;
    f.detach();
    return snapshotOf(f.offsets(), this.state());
  }

  /** The state at the last handled line, reading on; null on pipes or after exit. Call between reads (not from an event callback): the offset then matches the state. */
  checkpoint(): ChildSnapshot | null {
    const f = this.port.files;
    return f && !this.result ? snapshotOf(f.offsets(), this.state()) : null;
  }

  /** Tool calls of the current turn without a result (survives ring eviction). */
  openToolCalls(): ToolUse[] {
    return this.calls.list();
  }

  onEvent(cb: (e: UiEvent) => void): () => void {
    this.eventCbs.add(cb);
    return () => this.eventCbs.delete(cb);
  }

  /** `cb` runs once on exit, with tool calls left without a result. Registered after exit, it runs on the next tick. */
  onExit(cb: (exit: Exit, openCalls: ToolUse[]) => void): () => void {
    const r = this.result;
    if (r) queueMicrotask(() => emit(new Set([cb]), r.exit, r.openCalls));
    else this.exitCbs.add(cb);
    return () => this.exitCbs.delete(cb);
  }

  onPermission(cb: (req: PermissionRequest) => void): () => void {
    this.permCbs.add(cb);
    return () => this.permCbs.delete(cb);
  }

  /** Approvals the CLI is waiting on. */
  pendingPermissions(): PermissionRequest[] {
    return [...this.pending.values()];
  }

  /** Sends one user turn, with `images` as labelled content blocks before the text (`wireContent`). Never waits for `init` (the CLI emits it only after this line, spike F2). */
  send(text: string, uuid: string, images: readonly ImageBlock[] = []): void {
    const bytes = Buffer.byteLength(text);
    if (bytes > USER_MESSAGE_MAX_BYTES) throw new Error(`chat: message ${uuid} is ${bytes} bytes; the limit is ${USER_MESSAGE_MAX_BYTES}`);
    const content = wireContent(text, images);
    this.unechoed.set(uuid, text);
    this.write({ type: "user", message: { role: "user", content }, parent_tool_use_id: null, uuid });
  }

  /** Answers a pending approval. False when it is not pending (already answered, or the child exited). */
  answerPermission(requestId: string, result: PermissionResult): boolean {
    const req = this.pending.get(requestId);
    if (!req) return false;
    this.write(permissionResponse(req, result));
    this.pending.delete(requestId);
    return true;
  }

  /** An interrupt fell back to SIGINT: this child is ending, and anything it still emits belongs to the interrupted run. */
  get signalled(): boolean { return this.interruptSignalled; }
  /**
   * Interrupts the running turn with the control message, or SIGINT when `init` lacked `interrupt_receipt_v1`
   * or no ack came within `interruptAckMs`.
   */
  async interrupt(): Promise<"ack" | "signal" | "exited"> {
    if (this.result || !this.stdinOpen) return "exited";
    if (!this.capabilities || this.capabilities.includes("interrupt_receipt_v1")) {
      const got = await this.control.request("interrupt", { subtype: "interrupt" }, this.t.interruptAckMs);
      if (got === "exited") return "exited";
      if (got !== "timeout") return "ack"; // any reply ends the wait, an error ack too
    }
    this.interruptSignalled = true;
    this.port.kill("SIGINT");
    return "signal";
  }

  /**
   * Asks the CLI to stop one background task (`stop_task {task_id}`, real shape in PLAN/13 §2.3). The CLI acks
   * `success` with `response:{}` for any task id, even an unknown or already stopped one (W-F2), so "ack" confirms
   * nothing: the stop is confirmed by the `task` event that follows (`task_updated`/`task_notification`, status
   * `stopped`). Throws with the session, the task and the cause on an error ack (kept for safety; 2.1.332 never sent
   * one), a timeout or a gone child; the host then falls back to its own stop.
   */
  async stopTask(taskId: string): Promise<"ack"> {
    const fail = (cause: string) => new Error(`chat: stop_task ${taskId} for session ${this.sessionId || "?"} (pid ${this.pid}) failed: ${cause}`);
    if (this.result || !this.stdinOpen) throw fail("the child exited");
    successAck(await this.control.request("stop-task", { subtype: "stop_task", task_id: taskId }, this.t.stopTaskAckMs), this.t.stopTaskAckMs, fail);
    return "ack";
  }

  /**
   * Switches the live child's model (`set_model {model}`, PLAN/14 §2.4); the next turn runs on it. Resolves with the
   * resolved model id from the ack. Throws with the session, the model and the cause on an error ack, a timeout or a gone child.
   */
  async setModel(model: string): Promise<string> {
    const fail = (cause: string) => new Error(`chat: set_model ${model} for session ${this.sessionId || "?"} (pid ${this.pid}) failed: ${cause}`);
    if (this.result || !this.stdinOpen) throw fail("the child exited");
    const got = successAck(await this.control.request("set-model", { subtype: "set_model", model }, this.t.setModelAckMs), this.t.setModelAckMs, fail);
    const resolved = got.response?.model;
    if (typeof resolved !== "string" || !resolved) throw fail("the ack carried no model id");
    return resolved;
  }

  /** The effort level Claude Code says it really uses (`get_settings`); null when it cannot or does not say. Never throws. */
  async appliedEffort(): Promise<string | null> {
    if (this.result || !this.stdinOpen) return null;
    try {
      const got = await this.control.request("get-settings", { subtype: "get_settings" }, this.t.settingsAckMs);
      const effort = typeof got !== "string" && got.subtype === "success" ? got.response?.applied?.effort : null;
      return typeof effort === "string" && effort ? effort : null;
    } catch (err) {
      console.error(`chat: get_settings for session ${this.sessionId || "?"} (pid ${this.pid}) failed: ${msg(err)}`);
      return null;
    }
  }

  /**
   * Switches the live child's permission mode (acked with `{mode}`). Never throws: a gone child or no ack in time is `applied: false`
   * with the cause (kept for the next start); an error ack also carries `refused`: Claude Code's own words (e.g. bypass disabled by settings).
   */
  async setPermissionMode(mode: string): Promise<{ applied: true; mode: string } | { applied: false; reason: string; refused?: string }> {
    const no = (cause: string) => ({ applied: false as const, reason: `set_permission_mode ${mode} for session ${this.sessionId || "?"} (pid ${this.pid}): ${cause}` });
    if (this.result || !this.stdinOpen) return no("the child exited");
    let got: Awaited<ReturnType<ControlChannel["request"]>>;
    try {
      got = await this.control.request("set-permission-mode", { subtype: "set_permission_mode", mode }, this.t.setPermissionModeAckMs);
    } catch (err) {
      return no(`write failed: ${msg(err)}`);
    }
    if (got === "exited") return no("the child exited");
    if (got === "timeout") return no(`no ack within ${this.t.setPermissionModeAckMs} ms`);
    if (got.subtype === "error") return { ...no(String(got.error ?? "error ack")), refused: String(got.error ?? "it gave no reason") };
    const acked = typeof got.response?.mode === "string" ? got.response.mode : mode;
    this.publish({ type: "mode", permissionMode: acked }); // clients learn it now; the CLI's own status line follows only for some changes
    return { applied: true, mode: acked };
  }

  /**
   * Overlays Claude Code's flag settings (`--settings`) on the live child, one top-level key at a time: null drops a key again.
   * "refused": it changed nothing (a Claude Code without this request, or a gone child); "unknown": no ack within `ms`. Checked on claude 2.1.345.
   */
  async applyFlagSettings(settings: Json, ms: number): Promise<"applied" | "refused" | "unknown"> {
    if (this.result || !this.stdinOpen) return "refused";
    const got = await this.control.request("flag-settings", { subtype: "apply_flag_settings", settings }, ms);
    return got === "timeout" ? "unknown" : got !== "exited" && got.subtype === "success" ? "applied" : "refused";
  }

  /**
   * Asks Claude Code to drop a message it has not read (`cancel_async_message {message_uuid}`). True only when it answers
   * `cancelled: true`: the message was still queued and will not run. Everything else (read already, an error ack, no ack in time, a gone
   * child) is false: it stays. `late` runs when the "yes" comes after the wait, so the caller can put right what it said.
   * Read from the text of claude 2.1.345, not tried on a live one.
   */
  async cancelMessage(uuid: string, late: () => void): Promise<boolean> {
    if (this.result || !this.stdinOpen) return false;
    const dropped = (r: Json): boolean => {
      if (r.subtype !== "success" || r.response?.cancelled !== true) return false;
      this.unechoed.delete(uuid); // else a host restart would send it after all
      this.publish({ type: "lifecycle", commandUuid: uuid, state: "cancelled" });
      return true;
    };
    const got = await this.control.request("cancel-message", { subtype: "cancel_async_message", message_uuid: uuid }, this.t.cancelMessageAckMs, (r) => void (dropped(r) && late()));
    return typeof got !== "string" && dropped(got);
  }

  /** Closes stdin, then signals the group SIGINT, SIGTERM, SIGKILL, each after its wait (a FIFO stdin never ends: SIGINT at once). Idempotent; always settles. */
  stop(): Promise<Exit> {
    this.stopPromise ??= (async () => {
      this.stopping = true;
      this.closeStdin();
      const steps = [["SIGINT", this.t.sigintAfterMs], ["SIGTERM", this.t.sigtermAfterMs], ["SIGKILL", this.t.sigkillAfterMs]] as const;
      for (const [sig, ms] of steps) {
        if ((await this.race(null, sig === "SIGINT" && !this.port.eofStops ? 0 : ms)) === "exited") return this.exited;
        signalGroup(this.port.pid, sig);
      }
      return this.exited;
    })();
    return this.stopPromise;
  }

  /** Resolves with "exited", `p`'s value, or "timeout" after `ms`, whichever is first. */
  private race<T>(p: Promise<T> | null, ms: number): Promise<T | "exited" | "timeout"> {
    const ended = this.exited.then(() => "exited" as const);
    return within(p ? Promise.race([p, ended]) : ended, ms);
  }

  private write(m: Json): void {
    if (!this.stdinOpen) throw new Error(`chat: cannot write ${m.type} to pid ${this.port.pid}: stdin is closed`);
    this.port.write(JSON.stringify(m) + "\n");
  }

  private closeStdin(): void {
    if (!this.stdinOpen) return;
    this.stdinOpen = false;
    this.port.end();
  }

  private handle(line: string): void {
    let m: Json;
    try {
      m = JSON.parse(line);
    } catch {
      this.mapState.unknown++; // a non-JSON stdout line is dropped like an unknown type, and counted for the turn's error
      return void (this.mapState.garbled = (this.mapState.garbled ?? 0) + 1);
    }
    if (m.type === "user" && m.isReplay && typeof m.uuid === "string") {
      this.unechoed.delete(m.uuid);
      this.echoes = "yes";
    }
    const req = parsePermissionRequest(m);
    if (req) {
      if (this.answered.has(req.requestId)) return; // replayed after a forced restart: the child already has its answer
      this.pending.set(req.requestId, req);
      emit(this.permCbs, req);
      return;
    }
    if (this.control.handle(m, this.stdinOpen)) return;
    const ev = mapLine(m, this.mapState);
    if (ev) this.publish(ev);
  }

  /** Records one event: ring (replay), open tool calls and subscribers. Every event is stamped with `at` (ms); a `mode` event that repeats the current mode is dropped. */
  private publish(raw: UiEvent): void {
    const ev: UiEvent = Object.assign({}, raw, { at: Date.now() }); // the clock time every client shows and times tool calls from
    if (ev.type === "meta") {
      this.capabilities = ev.capabilities;
      this.sessionId = ev.sessionId;
      this.permissionMode = ev.permissionMode ?? this.permissionMode;
    }
    if (ev.type === "message" || ev.type === "turn_end") this.echoes ??= "no";
    if (ev.type === "turn_end" && ev.userMessageUuid) this.unechoed.delete(ev.userMessageUuid); // answered, so read
    if (ev.type === "mode") {
      if (ev.permissionMode === this.permissionMode) return;
      this.permissionMode = ev.permissionMode;
    }
    this.ring.push(publicEvent(ev)); // the ring replays to clients; subscribers get the full event (host-only inputs)
    this.calls.track(ev);
    emit(this.eventCbs, ev);
  }

  private onLine(l: string): void {
    try {
      this.handle(l);
    } catch (err) { // a failed reply write (child gone) must not stop draining stdout; the exit report follows
      console.error(`chat: pid ${this.port.pid}: handling a stdout line failed: ${msg(err)}`);
    }
  }

  /** The state a handoff carries; its collections are this child's own (`restoreState` fills them). */
  private state(): ChildState {
    return { ring: this.ring, mapState: this.mapState, calls: this.calls, pending: this.pending, unechoed: this.unechoed,
      scalars: { capabilities: this.capabilities, sessionId: this.sessionId, permissionMode: this.permissionMode, stderrTail: this.stderrTail } };
  }
}
