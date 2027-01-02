import type { PermissionMode } from "../policy/policy.types.ts";
import { markNoOrder, noOrderStands } from "../policy/message.lock.ts";
import { CliError } from "../cli.error.ts";
import { dropRows } from "../attachments/attachments.store.ts";
import { IMAGES_MAX } from "./chat.attachments.ts";
import { quotedImages, storeSent } from "./chat.images.ts";
import { chatArgv } from "./chat.argv.ts";
import { dropBrokeOff } from "./connection.goon.ts";
import { MANAGER_NAME_MAX, type ExitReason, type ManagerRecord, type ManagerStatus } from "./host.types.ts";
import { CONTINUE_PROBE_MS } from "./manager.continue.ts";
import { appendNote, noteOfEnd, type TurnFrom } from "./manager.delivery.ts";
import { setCallName } from "./manager.animals.ts";
import { nameAvoid } from "./manager.name.avoid.ts";
import { cleanManagerName } from "./manager.name.ts";
import { BYPASS_RISK, checkCwd, checkMessage, DEFAULT_AGENT } from "./manager.spawn.ts";
import { waitingText, withdrawWords } from "./manager.takeback.ts";
import { busyError, isBusy } from "./start.line.ts";
import { noConnectionMessage } from "./manager.connection.ts";
import { MANAGERS_BUSY } from "../managers/manager.live.ts";
import type { ChildExitHook, ManagerStatusView } from "./manager.types.ts";
import { RegistryLend } from "./manager.lend.ts";
import { senderLogLine } from "../control/peer.identity.ts";
import { keyFor, pinnedFor, setPin } from "./pins.ts";
import { publicEvent } from "./chat.events.ts";
import { forkTitle, mergeTitle, renameTitle, TITLE_RANK } from "../server/chat.title.ts";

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
/** How many (manager, uuid) sends the registry remembers to answer a resend. */
const SEND_LEDGER_MAX = 500;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Owns every manager child of the host (PLAN/10 §4, §5): start, send/resume, stop, pins, approvals, reaping. Every
 * spawn, send, stop and drop of one manager runs under its writer lock, so a record never loses a live child.
 */
export class ManagerRegistry extends RegistryLend {
  /** Starts a manager, or continues the project's pinned one unless `separate`. `ownerTry`: the owner's own start, which may try an exhausted connection (`ownerTries`). */
  async start(o: { cwd: string; agent?: string; prompt?: string; separate?: boolean; model?: string; effort?: string; unattended?: boolean; workspace?: boolean; ownerTry?: boolean }): Promise<ManagerRecord> {
    if (o.model) chatArgv({ id: crypto.randomUUID(), mode: "new", model: o.model }); // 400 on a bad model before anything is created
    const projectKey = keyFor(this.state, o.cwd);
    const pinned = pinnedFor(this.state, projectKey);
    if (pinned && !o.separate && !o.unattended) {
      await checkCwd(o.cwd); // `launch` checks it otherwise, once it holds a cap slot
      if (o.prompt) await this.send(pinned.id, o.prompt, crypto.randomUUID(), "owner", [], "owner", { ownerTry: o.ownerTry });
      return { ...pinned };
    }
    return { ...(await this.launch({ id: crypto.randomUUID(), cwd: o.cwd, projectKey, agent: o.agent ?? DEFAULT_AGENT, ...(o.model ? { model: o.model } : {}), ...(o.effort ? { effort: o.effort } : {}), ...(o.unattended ? { unattended: true } : {}), ...(o.workspace ? { workspace: true } : {}) }, "new", o.prompt, o.ownerTry === true && !o.unattended)) };
  }

  /**
   * Continue here (§6.5): `resume` adopts an outside session under its own id, `fork` branches it under a new one.
   * The caller checked the transcript and `claude agents`. 409 when the host already runs the session, at the cap, or
   * when the resume is refused because the session runs in the background (spike F13).
   */
  async adopt(o: { sessionId: string; cwd: string; mode: "resume" | "fork"; agent?: string; workspace?: boolean }): Promise<ManagerRecord> {
    if (o.mode === "fork") {
      const fork = await this.launch({ id: crypto.randomUUID(), cwd: o.cwd, projectKey: keyFor(this.state, o.cwd), agent: o.agent ?? DEFAULT_AGENT, forkedFrom: o.sessionId, ...forkTitle(this.state.managers, o.sessionId), ...(o.workspace ? { workspace: true } : {}) }, { fork: o.sessionId });
      // The copied conversation holds the message too, so the copy keeps the source's no-order sign.
      const source = this.state.managers.find((m) => m !== fork && (m.sessionId ?? m.id) === o.sessionId);
      if (source) this.guard(fork.id, "copying the message sign", () => { if (noOrderStands(source.id)) markNoOrder(fork.id); });
      return { ...fork };
    }
    if (this.state.managers.some((m) => m.id === o.sessionId)) throw new CliError(`session ${o.sessionId} is already a host manager`, 1, "conflict");
    const rec = await this.launch({ id: o.sessionId, cwd: o.cwd, projectKey: keyFor(this.state, o.cwd), agent: o.agent ?? DEFAULT_AGENT, ...(o.workspace ? { workspace: true } : {}) }, "resume");
    const child = this.live.get(rec.id)?.child;
    // ponytail: fixed probe window; a refusal after it still ends as exit reason bg-session, which offers Fork.
    if (child) await Promise.race([child.exited, Bun.sleep(this.d.continueProbeMs ?? CONTINUE_PROBE_MS)]);
    if (rec.exit?.reason === "bg-session") {
      await this.drop(rec.id);
      throw new CliError(`session ${o.sessionId} is running in the background; use Fork`, 1, "conflict");
    }
    return { ...rec };
  }

  /**
   * Sends one user turn, the app's unless `from` is "owner"; a manager with no child is restored (vault) and resumed first. Never
   * waits for `init`. Staged images are copied into the durable store under `uuid` first (rows dropped again if the send fails).
   * `o.ownerTry`: the owner's own message (dashboard, owner CLI, Telegram), which may try an exhausted connection (`ownerTries`).
   * `o.same`: an app turn that carries the owner's answer or goes on with his request; any other app turn ends a lent "Don't ask" first.
   */
  async send(id: string, text: string, uuid: string, from: TurnFrom = "app", imageIds: readonly string[] = [], by = "owner", o: { ownerTry?: boolean; same?: boolean } = {}): Promise<void> {
    this.get(id); // 404 for a forgotten manager, even for a uuid the ledger knows
    // A resend under the same uuid (the client got no answer and asked again) joins the first send, even a slow one still running: one turn, never two.
    const key = `${id}:${uuid}`;
    const known = this.sendLedger.get(key);
    if (known) return known;
    const run = this.sendOnce(id, text, uuid, from, imageIds, by, o);
    this.sendLedger.set(key, run);
    for (const old of this.sendLedger.keys()) { if (this.sendLedger.size <= SEND_LEDGER_MAX) break; this.sendLedger.delete(old); }
    try {
      await run;
    } catch (err) {
      this.sendLedger.delete(key); // refused: the same uuid may try again
      throw err;
    }
  }

  /** `send`, once per uuid: the sends this host took, in flight or done (the oldest drop out past SEND_LEDGER_MAX). */
  private readonly sendLedger = new Map<string, Promise<void>>();

  private async sendOnce(id: string, text: string, uuid: string, from: TurnFrom, imageIds: readonly string[], by: string, o: { ownerTry?: boolean; same?: boolean }): Promise<void> {
    const rec = this.get(id);
    checkMessage(text, `message ${uuid}`);
    const senderLine = senderLogLine(id, uuid, text); if (senderLine) this.log(senderLine);
    if (imageIds.length && rec.mode === "terminal") throw new CliError(`manager ${id} runs in a terminal; images need a chat manager`, 1, "invalid");
    const sent = imageIds.length ? await storeSent(imageIds, { uuid, managerId: id, sessionId: rec.sessionId ?? id, by }) : null; // 400 before anything is spawned
    if (o.ownerTry) delete rec.wentOnAt; // he is here again: the line did its work
    const his = from === "owner" && o.ownerTry === true;
    const quoted = his && rec.mode !== "terminal" ? this.quoted(rec, text, uuid, IMAGES_MAX - imageIds.length) : undefined;
    const blocks = quoted ? [...quoted, ...(sent?.blocks ?? [])] : sent?.blocks;
    const join = () => {
      this.cancelResume(id);
      this.keepOwnerWords(id, text, from, true, uuid);
      this.line.join(rec, { uuid, text, ...(blocks ? { images: true as const } : {}) });
    };
    try {
      // A chat without a place never passes those already in line; his message joins them.
      if (!this.live.has(id) && !this.terms.has(id) && (rec.line || this.line.ready().length)) {
        if (!his) throw this.heldByPause(id) ? new CliError(noConnectionMessage(null, true), 1, "conflict", MANAGERS_BUSY) : busyError(this.d.settings.hostMaxManagers);
        return join();
      }
      await this.deliver(id, uuid, text, from, blocks, o.ownerTry === true, o.same === true);
    } catch (err) {
      if (his && (isBusy(err) || this.heldByPause(id))) return join();
      if (blocks) dropRows(uuid);
      throw err;
    }
  }

  /** The pictures of the messages his "Discussing again" block quotes; a store failure is logged and the message goes without them. */
  private quoted(rec: ManagerRecord, text: string, uuid: string, max: number) {
    try {
      return quotedImages(text, { uuid, managerId: rec.id, sessionId: rec.sessionId ?? rec.id }, max, this.log);
    } catch (err) {
      this.log(`manager ${rec.id}: reading the quoted pictures of message ${uuid} failed, sent without them: ${msg(err)}`);
      return undefined;
    }
  }

  /** Messages taken back, so asking again (an answer that got lost) says the same. The oldest drop out past SEND_LEDGER_MAX. */
  private readonly takenBack = new Set<string>();

  /**
   * Takes back the owner's message `uuid` while it waits behind a running turn. True only once Claude Code said it dropped it; false
   * leaves it as it is (read, or no clear answer). A "yes" that comes too late sends the message again, since he was told it stays.
   */
  async takeBack(id: string, uuid: string): Promise<boolean> {
    this.get(id);
    const key = `${id}:${uuid}`;
    return this.locks.withWriter(id, async () => {
      if (this.takenBack.has(key)) return true;
      const rec = this.get(id), live = this.live.get(id);
      const queued = rec.line?.find((t) => t.uuid === uuid);
      if (queued && this.line.leave(rec, uuid)) {
        this.takenBack.add(key);
        this.guard(id, "dropping the pictures of a message taken back", () => dropRows(uuid));
        this.guard(id, "withdrawing the words of a message taken back", () => withdrawWords(id, rec.sessionId ?? id, queued.text));
        this.log(`manager ${id}: message ${uuid} taken out of the line`);
        return true;
      }
      const text = live && !live.message ? waitingText(live, uuid) : null;
      if (!live || text === null) return false;
      const late = () => {
        this.log(`manager ${id}: Claude Code dropped message ${uuid} after the wait; sending it again`);
        const again = crypto.randomUUID();
        this.deliver(id, again, text, "owner", this.resent(rec, [uuid], again, { earlier: 0 }), true)
          .catch((err: unknown) => this.log(`manager ${id}: sending message ${uuid} again failed: ${msg(err)}`));
      };
      if (!(await live.child.cancelMessage(uuid, late))) return false;
      live.waits?.delete(uuid);
      this.takenBack.add(key);
      if (this.takenBack.size > SEND_LEDGER_MAX) this.takenBack.delete(this.takenBack.values().next().value!);
      this.guard(id, "dropping the pictures of a message taken back", () => dropRows(uuid));
      this.guard(id, "withdrawing the words of a message taken back", () => withdrawWords(id, rec.sessionId ?? id, text));
      this.log(`manager ${id}: message ${uuid} taken back before it was read`);
      return true;
    });
  }

  /** Sends the pending note alone as a turn (the automatic crash resume); no-op when none is pending. */
  async sendNote(id: string, uuid: string): Promise<void> {
    this.get(id);
    await this.deliver(id, uuid, null);
  }

  /**
   * Sends the note of the budget cut at `cutAt` as a turn, so the chat goes on by itself (budget.go.on.ts). The cut is marked first: a try
   * that fails is not made again. Nothing happens when the chat moved on since (a send, a Resume, his Stop).
   */
  async goOn(id: string, cutAt: string): Promise<void> {
    const rec = this.get(id);
    if (rec.pid !== null || rec.exit?.at !== cutAt || rec.exit.reason !== "budget" || rec.exit.wentOn) return;
    this.recordExit(id, { exit: { ...rec.exit, wentOn: true } });
    const uuid = crypto.randomUUID();
    await this.sendNote(id, uuid);
    if (this.live.get(id)?.first?.uuid !== uuid) return; // his own message got there first and took the note along
    rec.wentOnAt = this.now().getTime();
    this.setStatus(rec, rec.status, true);
  }

  /** Restores (vault) and resumes a manager without a child; no-op when it has one. `restored`: the caller already did. */
  async resume(id: string, o: { restored?: boolean } = {}): Promise<ManagerRecord> {
    this.get(id);
    this.cancelResume(id);
    const rec = await this.locks.withWriter(id, async () => {
      const r = this.get(id);
      this.noteCut(r);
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
      if (midTurn && !this.inMessageTurn(id)) r.note = appendNote(r.note, MODE_SWITCH_NOTE);
      for (const a of this.pendingFor(id)) this.d.approvals.resolve(a.id, { decision: "deny", by: "host", message: SWITCHING_MODE_MESSAGE });
      const wasLive = this.live.has(id) || this.terms.has(id);
      await this.stopLocked(id, "restart");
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
      if (chat) this.askEffort(r, chat);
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
    if (this.endLoan(id, "picked")) await this.finishLoan(id); // his new pick starts from the chat's own mode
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
      delete r.modeBack;
      this.setStatus(r, r.status, true); // persists and pushes the record
      this.log(`manager ${id}: permission mode ${mode} (by ${by}${out?.applied === false ? `; next start only: ${out.reason}` : ""})`);
      return { manager: { ...r }, applied: out?.applied ? "live" : "next-start", ...(out?.applied === false ? { reason: out.reason } : {}) };
    });
  }

  /** Sets (null clears) the owner's display name, stripped of control and bidi override characters and trimmed to 1-60 chars; persisted and pushed like the model. 400 bad name, 404. */
  async rename(id: string, name: string | null, by: string, owner = true): Promise<ManagerRecord> {
    const clean = name === null ? null : cleanManagerName(name);
    if (clean !== null && (clean.length < 1 || clean.length > MANAGER_NAME_MAX)) throw new CliError(`name: use 1-${MANAGER_NAME_MAX} characters`);
    this.get(id);
    return this.locks.withWriter(id, async () => {
      const r = this.get(id);
      if (owner || !clean) renameTitle(r, clean || null);
      else mergeTitle(r, { title: clean, rank: TITLE_RANK.prompt }); // an agent's name is only a title: the owner's request or rename replaces it
      this.setStatus(r, r.status, true);
      this.log(`manager ${id}: ${clean ? (owner ? "renamed" : "titled") : "name cleared"} (by ${by})`);
      return { ...r };
    });
  }

  /** Sets the call name (null = a new animal); with `from`, takes that manager's name and gives it a new one. 400 bad name, 409 taken on this device, 404. */
  async callName(id: string, name: string | null, by: string, from?: string): Promise<ManagerRecord> {
    const donor = from ? this.get(from) : undefined;
    return this.locks.withWriter(id, async () => {
      const r = this.get(id);
      setCallName(r, this.state.managers, name, donor, this.d.settings.nameStyle, name === null ? nameAvoid(this.log) : undefined);
      for (const x of donor ? [r, donor] : [r]) this.setStatus(x, x.status, true);
      this.log(`manager ${id}: call name ${r.callName} (by ${by})`);
      return { ...r };
    });
  }

  /**
   * Crash recovery's verdict on an ended (or, at boot, interrupted) manager: its exit, restarts, status and note. The
   * note joins a pending one (`noteOfEnd`), so an owner note queued for the next turn survives the crash. `other`: the note is somebody
   * else's work (`otherWork`).
   */
  recordExit(id: string, patch: { exit: ManagerRecord["exit"]; restarts?: string[]; hostResume?: string; status?: ManagerStatus; note?: string; other?: true; resumeAt?: string }): ManagerRecord {
    const rec = this.get(id);
    const { restarts, note, resumeAt } = patch;
    Object.assign(rec, { exit: patch.exit, ...(restarts ? { restarts } : {}), ...(note ? { note: noteOfEnd(rec, note) } : {}), ...(patch.other ? { otherWork: true } : {}), ...(resumeAt ? { resumeAt } : {}) });
    if (restarts || patch.hostResume) {
      // `hostResumes` only ever names entries still in `restarts` (the crash window prunes both together).
      const kept = [...(rec.hostResumes ?? []), ...(patch.hostResume ? [patch.hostResume] : [])].filter((t) => rec.restarts.includes(t));
      if (kept.length || rec.hostResumes) rec.hostResumes = kept;
    }
    this.setStatus(rec, patch.status ?? rec.status, true);
    return { ...rec };
  }

  /** Clears a pending automatic resume (`resumeAt`) without touching the child, e.g. when the budget skipped it. */
  dropResume(id: string): void {
    this.cancelResume(id);
  }

  /** Suspends: stops the child (spec §5.3 sequence), keeps the record. */
  async stop(id: string, reason: ExitReason = "owner"): Promise<ManagerRecord> {
    const rec = this.get(id);
    this.cancelResume(id);
    if (reason === "owner") {
      this.endLoan(id, "stopped");
      dropBrokeOff(rec); // the stop below persists it
      this.line.leave(rec);
    }
    await this.locks.withWriter(id, async () => {
      // The owner's Stop on a manager already suspended (a host cut, a budget stop): it is the owner's now, so no watchdog alert follows.
      const idle = !this.live.has(id) && !this.terms.has(id);
      if (reason === "owner" && idle && rec.status === "suspended" && rec.exit && rec.exit.reason !== "owner") this.recordExit(id, { exit: { ...rec.exit, reason: "owner", problem: undefined } });
      await this.stopLocked(id, reason);
    });
    if (reason === "owner") await this.finishLoan(id);
    return { ...rec };
  }

  /** Host shutdown: refuses new spawns, then stops every child; a chat that was busy (`busyChats`) is recorded as `host-restart` (it was cut mid-work), a quiet one as `host-stop` (one without a child keeps its record, so the owner's own stop stays his). They load as `suspended` next time. Always settles. */
  async stopAll(): Promise<void> {
    this.closing = true;
    const busy = new Set(this.busyChats().map((c) => c.id).filter((id) => !this.inMessageTurn(id))); // judged before any stop changes the picture
    const ids = this.state.managers.map((m) => m.id); // every record: a spawn in flight holds its lock, so its stop waits
    const done = await Promise.allSettled(ids.map((id) => this.locks.withWriter(id, () => this.stopLocked(id, busy.has(id) ? "host-restart" : "host-stop"))));
    done.forEach((r, i) => r.status === "rejected" && this.log(`stopping manager ${ids[i]} at shutdown failed: ${msg(r.reason)}`));
    for (const id of ids) this.saveWorkers(id);
  }

  /** Stops the child if any, then removes the record, its pin, its owned.json entry and its MCP config. */
  async forget(id: string): Promise<void> {
    this.get(id);
    this.cancelResume(id);
    await this.drop(id);
    this.line.renumber();
  }

  /** Sets or clears the pin; a manager that lost its pin (this one or the project's previous one) gets no automatic resume. */
  pin(id: string, on: boolean): ManagerRecord {
    const rec = this.get(id);
    setPin(this.state, rec, on);
    for (const m of this.state.managers) if (!m.pinned) this.cancelResume(m.id);
    this.setStatus(rec, rec.status, true); // persists and pushes the new pin
    return { ...rec };
  }

  /** Links a chat and the one it goes on in (chat.next.ts); null takes the link back. On disk when it returns, so a host that dies before `handedOver` leaves a trace. Throws when a new link can't be saved. 404. */
  linkChats(id: string, next: string | null): void {
    const old = this.get(id);
    const fresh = next === null ? null : this.get(next);
    if (fresh) Object.assign(fresh, { takesOver: old.id, continuedFrom: { session: old.sessionId ?? old.id, ...(old.name ?? old.title ? { title: old.name ?? old.title } : {}) } });
    if (fresh) old.continuedIn = fresh.id;
    else delete old.continuedIn;
    for (const r of fresh ? [old, fresh] : [old]) this.setStatus(r, r.status, true);
    if (fresh) this.saveNow();
    else this.guard(id, "saving that its hand-over is taken back", () => this.saveNow());
  }

  /**
   * The new chat was told: the old one's note (`taken`) is not read a second time there, and what came to it since goes on to the new
   * chat's next turn. A lent "Don't ask" of the old one counts as over from here on. Call under the old chat's writer lock. 404.
   */
  async handedOver(id: string, next: string, taken: string | undefined): Promise<void> {
    const [old, fresh] = [this.get(id), this.get(next)];
    const late = taken && old.note?.startsWith(taken) ? old.note.slice(taken.length).trim() : old.note;
    if (late) this.recordExit(next, { exit: fresh.exit, note: late, ...(old.otherWork ? { other: true as const } : {}) });
    for (const k of ["note", "ownerNote", "otherWork", "unread"] as const) delete old[k];
    delete fresh.takesOver;
    this.guard(id, "saving the end of its hand-over", () => this.saveNow());
    await this.returnLocked(old, "unclear");
  }

  /** T-854: makes `id` the host's only Central (flag and pin; any other record loses the flag), persisted and pushed. 404. */
  async markCentral(id: string): Promise<ManagerRecord> {
    this.get(id);
    return this.locks.withWriter(id, async () => {
      this.get(id); // forgotten while waiting for the lock: 404 before any flag moves
      for (const m of this.state.managers) if (m.id === id) m.central = true; else delete m.central;
      return this.pin(id, true);
    });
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
    this.line.pump(); // also covers a place freed by something that sends no event, and an archive that was undone
    return reaped.filter((id): id is string => id !== null);
  }
}
