import type { PermissionMode } from "../policy/policy.types.ts";
import { CliError } from "../cli.error.ts";
import { signalGroup } from "../machine/process.group.ts";
import { within } from "./chat.lines.ts";
import { imageBlocks } from "./chat.attachments.ts";
import { chatArgv } from "./chat.argv.ts";
import { MANAGER_NAME_MAX, type ExitReason, type ManagerRecord, type ManagerStatus } from "./host.types.ts";
import { CONTINUE_PROBE_MS } from "./manager.continue.ts";
import { appendNote, type TurnFrom } from "./manager.delivery.ts";
import { cleanManagerName } from "./manager.name.ts";
import { BYPASS_RISK, checkCwd, checkMessage, DEFAULT_AGENT } from "./manager.spawn.ts";
import type { ChildExitHook, ManagerStatusView } from "./manager.types.ts";
import { RegistrySwitch } from "./manager.switch.ts";
import type { HandoffSummary } from "./host.handoff.types.ts";
import { handoffChildren, type HandoffOptions } from "./manager.reattach.ts";
import { pinnedFor, projectKeyOf, setPin } from "./pins.ts";
import { publicEvent } from "./chat.events.ts";

export type { ChildExitHook, ExitInfo, ManagerStatusView, RegistryDeps, UnansweredTurn } from "./manager.types.ts";
export { mcpConfigPath } from "./manager.spawn.ts";
export { SHUTTING_DOWN_MESSAGE, STOPPED_MESSAGE } from "./manager.lifecycle.ts";
export { NOTE_MAX_CHARS } from "./manager.delivery.ts";

const MINUTE_MS = 60_000;
/** Deny text for approvals pending when the owner switches a manager's mode. */
export const SWITCHING_MODE_MESSAGE = "switching mode, ask again";
/** `setMode` refusal while a turn or a worker runs, and the note a forced switch leaves. */
export const MID_TURN_MESSAGE = "manager is working; switch anyway?";
export const MODE_SWITCH_NOTE = "Switched mode mid-turn; check the last step.";
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Owns every manager child of the host (PLAN/10 §4, §5): start, send/resume, stop, pins, approvals, reaping. Every
 * spawn, send, stop and drop of one manager runs under its writer lock, so a record never loses a live child.
 */
export class ManagerRegistry extends RegistrySwitch {
  /** Starts a manager, or continues the project's pinned one unless `separate`. */
  async start(o: { cwd: string; agent?: string; prompt?: string; separate?: boolean; model?: string; unattended?: boolean; workspace?: boolean }): Promise<ManagerRecord> {
    checkCwd(o.cwd);
    if (o.model) chatArgv({ id: crypto.randomUUID(), mode: "new", model: o.model }); // 400 on a bad model before anything is created
    const pinned = pinnedFor(this.state, projectKeyOf(o.cwd));
    if (pinned && !o.separate && !o.unattended) {
      if (o.prompt) await this.send(pinned.id, o.prompt, crypto.randomUUID(), "owner");
      return { ...pinned };
    }
    return { ...(await this.launch({ id: crypto.randomUUID(), cwd: o.cwd, agent: o.agent ?? DEFAULT_AGENT, ...(o.model ? { model: o.model } : {}), ...(o.unattended ? { unattended: true } : {}), ...(o.workspace ? { workspace: true } : {}) }, "new", o.prompt)) };
  }

  /**
   * Continue here (§6.5): `resume` adopts an outside session under its own id, `fork` branches it under a new one.
   * The caller checked the transcript and `claude agents`. 409 when the host already runs the session, at the cap, or
   * when the resume is refused because the session runs in the background (spike F13).
   */
  async adopt(o: { sessionId: string; cwd: string; mode: "resume" | "fork"; agent?: string; workspace?: boolean }): Promise<ManagerRecord> {
    checkCwd(o.cwd);
    if (o.mode === "fork") return { ...(await this.launch({ id: crypto.randomUUID(), cwd: o.cwd, agent: o.agent ?? DEFAULT_AGENT, forkedFrom: o.sessionId, ...(o.workspace ? { workspace: true } : {}) }, { fork: o.sessionId })) };
    if (this.state.managers.some((m) => m.id === o.sessionId)) throw new CliError(`session ${o.sessionId} is already a host manager`, 1, "conflict");
    const rec = await this.launch({ id: o.sessionId, cwd: o.cwd, agent: o.agent ?? DEFAULT_AGENT, ...(o.workspace ? { workspace: true } : {}) }, "resume");
    const child = this.live.get(rec.id)?.child;
    // ponytail: fixed probe window; a refusal after it still ends as exit reason bg-session, which offers Fork.
    if (child) await Promise.race([child.exited, Bun.sleep(this.d.continueProbeMs ?? CONTINUE_PROBE_MS)]);
    if (rec.exit?.reason === "bg-session") {
      await this.drop(rec.id);
      throw new CliError(`session ${o.sessionId} is running in the background; use Fork`, 1, "conflict");
    }
    return { ...rec };
  }

  /** Sends one user turn, the app's unless `from` is "owner"; a manager with no child is restored (vault) and resumed first. Never waits for `init`. */
  async send(id: string, text: string, uuid: string, from: TurnFrom = "app", imageIds: readonly string[] = []): Promise<void> {
    const rec = this.get(id);
    checkMessage(text, `message ${uuid}`);
    if (imageIds.length && rec.mode === "terminal") throw new CliError(`manager ${id} runs in a terminal; images need a chat manager`, 1, "invalid");
    await this.deliver(id, uuid, text, from, imageIds.length ? await imageBlocks(imageIds) : undefined); // 400/404 before anything is spawned
  }

  /** Sends the pending note alone as a turn (the automatic crash resume); no-op when none is pending. */
  async sendNote(id: string, uuid: string): Promise<void> {
    this.get(id);
    await this.deliver(id, uuid, null);
  }

  /** Restores (vault) and resumes a manager without a child; no-op when it has one. `restored`: the caller already did. */
  async resume(id: string, o: { restored?: boolean } = {}): Promise<ManagerRecord> {
    this.get(id);
    this.cancelResume(id);
    const rec = await this.locks.withWriter(id, async () => {
      const r = this.get(id);
      if (r.mode === "terminal") await this.ensureTerminal(r);
      else await this.ensureLive(r, o.restored);
      return r;
    });
    return { ...rec };
  }

  /**
   * Switches chat ↔ terminal under the lock: pending approvals are denied, a live child stops as `owner` (its stopped
   * workers carry on) and the new mode's child starts on the same session (`--resume` once a transcript exists). A
   * suspended manager only flips. `by` is logged. Mid-turn (a turn or a worker running) it is 409 unless `force`, which
   * leaves the manager a note to check its last step. 400 bad mode, 404, 409 mid-turn, cap or shutdown.
   */
  async setMode(id: string, mode: ManagerRecord["mode"], by: string, force = false): Promise<ManagerRecord> {
    if (mode !== "chat" && mode !== "terminal") throw new CliError('mode must be "chat" or "terminal"');
    this.get(id);
    this.cancelResume(id);
    const rec = await this.locks.withWriter(id, async () => {
      const r = this.get(id);
      if (r.mode === mode) return r;
      const midTurn = this.live.get(id)?.turnOpen || this.terms.get(id)?.working ||
        this.workerList(id).some((w) => w.status === "running" || w.status === "stopping");
      if (midTurn && !force) throw new CliError(MID_TURN_MESSAGE, 1, "conflict");
      if (midTurn) r.note = appendNote(r.note, MODE_SWITCH_NOTE);
      for (const a of this.pendingFor(id)) this.d.approvals.resolve(a.id, { decision: "deny", by: "host", message: SWITCHING_MODE_MESSAGE });
      const wasLive = this.live.has(id) || this.terms.has(id);
      await this.stopLocked(id, "owner");
      r.mode = mode;
      this.persist();
      this.log(`manager ${id}: mode ${mode} (by ${by})`);
      if (!wasLive) {
        this.setStatus(r, r.status, true); // sends the record with its new mode
        return r;
      }
      const release = await this.reserve();
      try {
        const [launch, mod] = [this.hasTranscript(r) ? "resume" : "new", await this.modFor(id)] as const;
        if (mode === "terminal") this.spawnTerminal(r, launch, mod);
        else this.spawn(r, launch, mod);
      } finally {
        release();
      }
      return r;
    });
    return { ...rec };
  }

  /**
   * Sets (null clears) the owner's model under the lock. A live chat child switches now (`set_model`; null sends
   * `roleModel`) and the record changes only once the ack came. A live terminal child or a suspended manager only
   * persists: the next spawn passes `--model` (a live terminal's mod, when loaded, pins it on each step). 404; 409 shutdown.
   */
  async setModel(id: string, model: string | null, roleModel: string, by: string): Promise<ManagerRecord> {
    this.get(id);
    return this.locks.withWriter(id, async () => {
      const r = this.get(id);
      const chat = this.live.get(id);
      if (chat) await chat.child.setModel(model ?? roleModel);
      if (model) r.model = model;
      else delete r.model;
      this.setStatus(r, r.status, true); // persists and pushes the record
      this.log(`manager ${id}: model ${model ?? "default"} (by ${by})`);
      return { ...r };
    });
  }

  /**
   * Sets the owner's permission mode under the lock. A live chat child switches now (`set_permission_mode`, 5 s ack); with no
   * child, or none that acked, the mode is only kept and the next spawn passes it (`--permission-mode`). Persisted either way.
   * `bypassPermissions` needs `confirm` (409 without it).
   */
  async setPermissionMode(id: string, mode: PermissionMode, by: string, confirm = false): Promise<{ manager: ManagerRecord; applied: "live" | "next-start"; reason?: string }> {
    this.get(id);
    return this.locks.withWriter(id, async () => {
      const r = this.get(id);
      // Bypass lifts every approval: only on an explicit confirm, as the policy presets ask (preset.service.ts). It then stays for
      // this chat (restarts and idle resumes pass it again) but is never adopted from the CLI nor saved as a project default.
      if (mode === "bypassPermissions" && r.permissionMode !== mode && !confirm) throw new CliError(`Not changed. ${BYPASS_RISK} Confirm to use it (confirm: true).`, 1, "conflict");
      const out = await this.live.get(id)?.child.setPermissionMode(mode);
      // Claude Code refused the mode itself: the next start would refuse it too, so nothing is kept and the owner sees why.
      if (out?.applied === false && out.refused) {
        this.log(`manager ${id}: permission mode ${mode} refused (by ${by}): ${out.reason}`);
        throw new CliError(`Claude Code would not switch to ${mode}: ${out.refused}`, 1, "conflict");
      }
      r.permissionMode = mode;
      this.setStatus(r, r.status, true); // persists and pushes the record
      this.log(`manager ${id}: permission mode ${mode} (by ${by}${out?.applied === false ? `; next start only: ${out.reason}` : ""})`);
      return { manager: { ...r }, applied: out?.applied ? "live" : "next-start", ...(out?.applied === false ? { reason: out.reason } : {}) };
    });
  }

  /** Sets (null clears) the owner's display name, stripped of control and bidi override characters and trimmed to 1-60 chars; persisted and pushed like the model. 400 bad name, 404. */
  async rename(id: string, name: string | null, by: string): Promise<ManagerRecord> {
    const clean = name === null ? null : cleanManagerName(name);
    if (clean !== null && (clean.length < 1 || clean.length > MANAGER_NAME_MAX)) throw new CliError(`name: use 1-${MANAGER_NAME_MAX} characters`);
    this.get(id);
    return this.locks.withWriter(id, async () => {
      const r = this.get(id);
      if (clean) r.name = clean;
      else delete r.name;
      this.setStatus(r, r.status, true);
      this.log(`manager ${id}: ${clean ? "renamed" : "name cleared"} (by ${by})`);
      return { ...r };
    });
  }

  /**
   * Crash recovery's verdict on an ended (or, at boot, interrupted) manager: its exit, restarts, status and note. The
   * note is appended to a pending one, so an owner note queued for the next turn survives the crash.
   */
  recordExit(id: string, patch: { exit: ManagerRecord["exit"]; restarts?: string[]; status?: ManagerStatus; note?: string; resumeAt?: string }): ManagerRecord {
    const rec = this.get(id);
    const { restarts, note, resumeAt } = patch;
    Object.assign(rec, { exit: patch.exit, ...(restarts ? { restarts } : {}), ...(note ? { note: appendNote(rec.note, note) } : {}), ...(resumeAt ? { resumeAt } : {}) });
    this.setStatus(rec, patch.status ?? rec.status, true);
    return { ...rec };
  }

  /** Clears a pending automatic resume (`resumeAt`) without touching the child, e.g. when the budget skipped it. */
  dropResume(id: string): void {
    this.cancelResume(id);
  }

  /** Interrupts the running turn; no-op without a child. */
  async interrupt(id: string): Promise<void> {
    this.get(id);
    await this.live.get(id)?.child.interrupt();
  }

  /** Suspends: stops the child (spec §5.3 sequence), keeps the record. */
  async stop(id: string, reason: ExitReason = "owner"): Promise<ManagerRecord> {
    const rec = this.get(id);
    this.cancelResume(id);
    await this.locks.withWriter(id, () => this.stopLocked(id, reason));
    return { ...rec };
  }

  /** Host shutdown: refuses new spawns, then stops every child; a chat that was busy (`busyChats`) is recorded as `host-restart` (it was cut mid-work), a quiet one as `owner`. They load as `suspended` next time. Always settles. */
  async stopAll(): Promise<void> {
    this.closing = true;
    const busy = new Set(this.busyChats().map((c) => c.id)); // judged before any stop changes the picture
    const ids = this.state.managers.map((m) => m.id); // every record: a spawn in flight holds its lock, so its stop waits
    const done = await Promise.allSettled(ids.map((id) => this.locks.withWriter(id, () => this.stopLocked(id, busy.has(id) ? "host-restart" : "owner"))));
    done.forEach((r, i) => r.status === "rejected" && this.log(`stopping manager ${ids[i]} at shutdown failed: ${msg(r.reason)}`));
    for (const id of ids) this.saveWorkers(id);
  }

  /**
   * Host restart: refuses new spawns and hands every chat child to the next host (`handoff.json`, never a signal; see
   * manager.reattach.ts), giving busy terminal children up to `PTY_DRAIN_MAX_MS` to go quiet. Workers are saved.
   */
  async handoffAll(o: HandoffOptions = {}): Promise<HandoffSummary> {
    this.closing = true;
    const sum = await handoffChildren({ live: this.live, terms: () => [...this.terms.keys()], stopWhenQuiet: (id) => this.stopWhenQuiet(id, "owner"), log: this.log }, o);
    for (const m of this.state.managers) this.saveWorkers(m.id);
    return sum;
  }

  /** Forced stop: SIGKILL to every child's group (Windows: taskkill /T), up to `waitMs` for their exits to be recorded, then workers saved. */
  async killAll(waitMs = 2000): Promise<void> {
    this.closing = true;
    const exits: Promise<unknown>[] = [];
    for (const [id, l] of this.live) this.guard(id, "killing the chat child", () => (signalGroup(l.child.pid, "SIGKILL"), exits.push(l.child.stop())));
    for (const [id, t] of this.terms) this.guard(id, "killing the terminal child", () => (signalGroup(t.pty.pid, "SIGKILL"), exits.push(t.pty.stop())));
    await within(Promise.allSettled(exits), waitMs);
    for (const m of this.state.managers) this.saveWorkers(m.id);
  }

  /** Stops the child if any, then removes the record, its pin, its owned.json entry and its MCP config. */
  async forget(id: string): Promise<void> {
    this.get(id);
    this.cancelResume(id);
    await this.drop(id);
  }

  /** Sets or clears the pin; a manager that lost its pin (this one or the project's previous one) gets no automatic resume. */
  pin(id: string, on: boolean): ManagerRecord {
    const rec = this.get(id);
    setPin(this.state, rec, on);
    for (const m of this.state.managers) if (!m.pinned) this.cancelResume(m.id);
    this.setStatus(rec, rec.status, true); // persists and pushes the new pin
    return { ...rec };
  }

  /** Runs when a pending automatic resume is called off (the crash resumer clears its timer). */
  onResumeCancel(cb: (id: string) => void): () => void {
    this.cancelHooks.add(cb);
    return () => this.cancelHooks.delete(cb);
  }

  list(): ManagerRecord[] {
    return this.state.managers.map((m) => ({ ...m }));
  }

  status(id: string): ManagerStatusView {
    const rec = this.get(id);
    const child = this.live.get(id)?.child;
    return {
      manager: { ...rec, waitingOn: this.waitingOn(id) }, events: child?.ring.snapshot().map(publicEvent) ?? [], openCalls: child?.openToolCalls() ?? [], approvals: this.pendingFor(id),
      crashMax: this.d.settings.crashMaxResumes, workers: this.workerList(id),
    };
  }

  /** Runs after every child exit, once the record is updated (crash recovery hooks in here). */
  onChildExit(cb: ChildExitHook): () => void {
    this.exitHooks.add(cb);
    return () => this.exitHooks.delete(cb);
  }

  /** Suspends children quiet for `hostIdleSuspendMin` (`workspaceIdleStopMin` for a Workspace chat) (spec §5.4), re-checked under the lock. Returns the reaped ids. */
  async reapTick(now = this.now()): Promise<string[]> {
    const limitOf = (id: string) => (this.state.managers.find((m) => m.id === id)?.workspace ? this.d.settings.workspaceIdleStopMin : this.d.settings.hostIdleSuspendMin) * MINUTE_MS;
    const idle = (id: string) => {
      const l = this.live.get(id);
      return l ? this.isQuiet(id, l) && now.getTime() - l.activeAt >= limitOf(id) : this.terminalIdle(id, now.getTime());
    };
    const reaped = await Promise.all([...this.live.keys(), ...this.terms.keys()].filter(idle).map((id) =>
      this.locks.withWriter(id, async () => {
        if (!idle(id)) return null; // a send got the lock first and started a turn
        await this.stopLocked(id, "reaped");
        return id;
      })));
    return reaped.filter((id): id is string => id !== null);
  }
}
