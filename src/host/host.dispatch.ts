import { CliError } from "../cli.error.ts";
import { sentRefs } from "./chat.images.ts";
import type { Approvals } from "./approvals.ts";
import type { Warning } from "./health.ts";
import type { HostHandler, HostHandlers } from "./host.socket.ts";
import { SHUTDOWN_SAFE_VERBS, suspendedSince, type HostEvent, type HostVerb, type ManagerRecord, type RecoverHow } from "./host.types.ts";
import { continueCwd, type ContinueDeps } from "./manager.continue.ts";
import { SHUTTING_DOWN_MESSAGE } from "./manager.lifecycle.ts";
import type { ManagerRegistry } from "./manager.registry.ts";
import type { BrainStatus } from "./manager.types.ts";
import type { WaitingOn } from "./waiting.on.ts";
import type { ApprovalAuditLine } from "./approvals.audit.ts";
import { termHandlers } from "./host.term.verbs.ts";
import { workersHandlers } from "./workers.control.ts";
import type { HostBudget } from "./host.budget.ts";
import { modelHandlers, permissionModeHandlers } from "./host.model.verbs.ts";
import type { HostGrants } from "./host.grants.ts";
import { detectOrder } from "../policy/policy.orders.detect.ts";
import { recordHostOrder } from "./host.orders.ts";
import { hostLog } from "./host.state.ts";
import type { PolicySnapshot } from "../policy/policy.types.ts";
import type { Config } from "../config/config.store.ts";
import { resolveStartAgent } from "./manager.spawn.ts";
import { managerAnswer } from "./approvals.manager.ts";
import { loadSnapshot } from "../commands/hook.snapshot.blocks.ts";
import { switchNote, switchTarget } from "./manager.switch.ts";
import { kickJobTick } from "./job.tick.ts";
import { kickPeople } from "../people/people.host.ts";
import type { BoardSummary } from "../board/board.types.ts";
import { titleArgs } from "../server/chat.title.ts";
import { recordSpoken } from "../voice/voice.spoken.ts";
import { VoiceKeep } from "./voice.keep.ts";
import type { ModeAnchor } from "./task.mode.ts";

// Socket verbs → the manager registry (PLAN/10 §12). Args are validated here; errors are CliErrors (400/404/409).

type Push = (e: HostEvent) => void;

/** `subscribe` id of the host-wide feed (voice and the other all-subscriber events, no manager). */
export const GLOBAL_FEED = "*";

/** Per-manager subscriber connections; `inbox` and policy `resolved` events go to every subscriber. */
export class Subscribers {
  /** Per manager each connection's push, and whether it is quiet. */
  private readonly by = new Map<string, Map<Push, boolean>>();
  private readonly spoken = new VoiceKeep();

  /** `quiet`: gets every event, but nobody looks at the chat through it (`has`). */
  add(managerId: string, push: Push, quiet = false): () => void {
    const set = this.by.get(managerId) ?? new Map<Push, boolean>();
    this.by.set(managerId, set.set(push, quiet));
    if (managerId === GLOBAL_FEED) for (const e of this.spoken.lately()) push(e);
    return () => {
      set.delete(push);
      if (!set.size) this.by.delete(managerId);
    };
  }

  /** True when at least one client that is not quiet watches this manager (notifications are skipped then). */
  has(managerId: string): boolean {
    return [...(this.by.get(managerId)?.values() ?? [])].includes(false);
  }

  emit(e: HostEvent): void {
    if (e.type === "messages") return; // goes to `messages.follow` connections only
    if (e.type === "ears") return [...(this.by.get(GLOBAL_FEED)?.keys() ?? [])].forEach((push) => push(e));
    const all = e.type === "inbox" || e.type === "budget" || e.type === "grants" || e.type === "sleep" || e.type === "voice" || e.type === "voiceMode" || e.type === "show" || e.type === "peerMessage" || e.type === "sound" || e.type === "peopleChat" || e.type === "peerDirectory" || e.type === "work" || e.type === "drive" || e.type === "remotes" || (e.type === "resolved" && e.kind === "policy");
    const targets = all ? new Set([...this.by.values()].flatMap((s) => [...s.keys()])) : (this.by.get(e.managerId)?.keys() ?? []);
    for (const push of targets) push(e);
    if (e.type === "voice") this.spoken.put(e);
  }
}

export interface DispatchDeps extends ContinueDeps {
  registry: ManagerRegistry;
  approvals: Approvals;
  /** Drive's next-nudge timer, shown as what an idle manager waits on. */
  drive?: { waitingOn: (id: string) => WaitingOn | null };
  subscribers: Subscribers;
  /** Vault restore (`recover { how: "vault" }`). */
  restore: (id: string) => "noop" | "restored" | "restored-truncated" | "missing";
  /** Current warnings for one manager. */
  health: (rec: ManagerRecord) => Warning[];
  /** Crash note for `recover { note: true }`; null = none recorded. */
  crashNote: (id: string) => string | null;
  /** Project brain: checkpoint state for `status`, and the takeover turn of `recover { how: "brain" }`. */
  brain?: { status: (rec: ManagerRecord) => BrainStatus; takeover: (old: ManagerRecord, newId: string) => string; forget?: (id: string) => void };
  /** Worker-control audit; defaults to `appendApprovalAudit`. */
  workerAudit?: (line: ApprovalAuditLine) => string | null;
  /** `term.subscribe` viewers (they get `pty.keyboard`); defaults to a fresh set. */
  termSubscribers?: Subscribers;
  /** Budget gate (409 while paused) for `send`, `start`, `recover` and `continue`, and the `budget.state` verb. */
  budget?: Pick<HostBudget, "gate" | "handlers">;
  /** Manager grants: the `grants.*` verbs, and `forget` deletes the manager's grants file. */
  grants?: Pick<HostGrants, "handlers" | "forget">;
  /** The `changes.*` verbs (Undo history). */
  changes?: { handlers: () => HostHandlers };
  /** The Work board's one-line summary of a manager; `list` rows carry it as `board`. */
  board?: { summary(id: string): BoardSummary | undefined };
  /** `recover { how: "next" }` (chat.next.ts); unset without a task database. */
  goOn?: (id: string) => Promise<ManagerRecord>;
  /** Forgets a message the owner took back: its request nobody filed yet, and the question it answered. Must not throw. */
  unfile?: (managerId: string, uuid: string) => void;
  /** The request "Don't ask" for one task is given for; unset without a task database (it is refused then). */
  taskAnchor?: (id: string) => ModeAnchor;
  /** True once the host shuts down (the term verbs label relay approvals the socket close cut off). */
  stopping?: () => boolean;
  /** Config for `start { division }` (resolves to the division's manager agent); without it a division is refused. */
  loadConfig?: () => Config | Promise<Config>;
  /** The policy snapshot `approval.manager` checks against; defaults to the one on disk. */
  loadSnapshot?: () => PolicySnapshot | null;
  /** Host log for owner-order write failures; defaults to `hostLog`. */
  log?: (m: string) => void;
  /** The owner's own dashboard message (`send` with `owner: true`), for voice replies; never agent or peer text. `dictated`: spoken into the chat mic. `aloud`: he called the manager, the answer is read. */
  voiceOwner?: (managerId: string, text: string, dictated: boolean, aloud?: boolean) => void;
}

/** While `stopping()`, every verb outside `SHUTDOWN_SAFE_VERBS` is a 409, so nothing starts work the shutdown would cut. */
export function guardHandlers(handlers: HostHandlers, stopping: () => boolean): HostHandlers {
  const out: Record<string, HostHandler<HostVerb>> = {};
  for (const [verb, h] of Object.entries(handlers) as [HostVerb, HostHandler<HostVerb>][]) {
    out[verb] = SHUTDOWN_SAFE_VERBS.has(verb) ? h : (args, ctx) => {
      if (stopping()) throw new CliError(SHUTTING_DOWN_MESSAGE, 1, "conflict");
      return h(args, ctx);
    };
  }
  return out as HostHandlers;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** A required non-empty string arg, else 400 naming it. */
function str(args: unknown, key: string): string {
  const v = isRecord(args) ? args[key] : undefined;
  if (typeof v !== "string" || !v) throw new CliError(`${key} must be a non-empty string`);
  return v;
}
const bad = (message: string): never => { throw new CliError(message); };
const optStr = (args: Record<string, unknown>, key: string): string | undefined => (args[key] === undefined ? undefined : str(args, key));
/** `owner: true` = an owner channel (dashboard owner, owner CLI, Telegram) sent it: a spawn may try an exhausted connection. */
const ownerArg = (args: Record<string, unknown>): boolean => (args.owner === undefined ? false : typeof args.owner === "boolean" ? args.owner : bad("owner must be true or false"));
const HOW: Record<RecoverHow, RecoverHow> = { vault: "vault", resume: "resume", new: "new", brain: "brain", next: "next" };

/** Handlers for every manager verb. `ping`, `shutdown` are the daemon's; policy verbs come from `policyHandlers`. */
export function buildHandlers(d: DispatchDeps): HostHandlers {
  const { registry: reg } = d;
  const gate = (id: string | null, action: "send" | "start") => d.budget?.gate(id, action);
  /** Live subscriptions per connection, so `unsubscribe` can end one without closing the connection. */
  const held = new WeakMap<object, Map<string, () => void>>();

  const recover: HostHandler<"recover"> = async (args) => {
    const id = str(args, "managerId");
    const how = HOW[args.how as RecoverHow];
    if (!how) throw new CliError(`how must be one of: ${Object.keys(HOW).join(", ")}`);
    const old = reg.status(id).manager; // 404 first
    gate(id, "start");
    if (how === "next") {
      if (!d.goOn) throw new CliError("The task list is not available, so open requests could not be moved", 1, "conflict");
      return d.goOn(id);
    }
    if (how === "new" || how === "brain") {
      const started = await reg.start({ cwd: old.cwd, agent: old.agent, separate: true });
      await reg.leaveLoan(id);
      // The new session is the same manager to the owner: it takes the call name and animal, the old record gets a new pair.
      const named = old.callName ? await reg.callName(started.id, old.callName, "recover", id) : started;
      const fresh = old.central ? await reg.markCentral(named.id) : named; // T-854: Central stays Central (flag and pin move over)
      if (how === "new" || !d.brain) return old.pinned ? reg.pin(fresh.id, true) : fresh;
      const pinned = reg.pin(fresh.id, true); // the brain takeover always replaces the project's pin
      await reg.send(fresh.id, d.brain.takeover(old, fresh.id), crypto.randomUUID(), "app", [], "owner", { same: true });
      return pinned;
    }
    const restored = how === "vault" ? d.restore(id) : "noop";
    if (restored === "missing") throw new CliError(`no vault copy for manager ${id}`, 1, "conflict");
    const rec = await reg.resume(id, { restored: restored.startsWith("restored") });
    // Read under the chat's lock, so a second tap, or his next message, never brings the same note twice.
    if (args.note && d.crashNote(id)) await reg.sendNote(id, crypto.randomUUID());
    return rec;
  };

  return {
    ...termHandlers(reg, d.termSubscribers ?? new Subscribers(), d.stopping),
    ...workersHandlers({ live: (id) => reg.workerControl(id), list: (id) => reg.workerList(id), audit: d.workerAudit }),
    ...d.budget?.handlers(),
    ...modelHandlers(reg),
    ...permissionModeHandlers(reg, d.taskAnchor),
    ...d.grants?.handlers(),
    ...d.changes?.handlers(),
    list: () => ({ managers: reg.list().map((m) => ({ ...m, suspendedSince: suspendedSince(m), waitingOn: reg.waitingOn(m.id) ?? d.drive?.waitingOn(m.id) ?? null, board: d.board?.summary(m.id) })) }),
    busy: () => ({ chats: reg.busyChats() }),
    "jobs.kick": async () => ({ ran: await kickJobTick() }),
    "people.kick": () => ({ ran: kickPeople() }),
    start: async (args) => {
      const a = args as Record<string, unknown>;
      const o = { cwd: str(a, "cwd"), prompt: optStr(a, "prompt"), agent: optStr(a, "agent"), separate: a.separate === true, model: optStr(a, "model"), ...(a.workspace === true ? { workspace: true } : {}), ownerTry: ownerArg(a) };
      const division = optStr(a, "division");
      if (division) {
        if (!d.loadConfig) throw new CliError("this host cannot resolve divisions", 1, "conflict");
        o.agent = resolveStartAgent(await d.loadConfig(), { agent: o.agent, division, cwd: o.cwd });
      }
      gate(null, "start");
      const rec = await reg.start(o);
      const note = reg.takeRoomNote();
      // A pinned manager may hold an order, and the hook skips a prompt that a note or the brain summary rides ahead of.
      if (o.prompt && !detectOrder(o.prompt).length) recordHostOrder(rec.sessionId ?? rec.id, o.prompt, "loopback", d.log ?? hostLog);
      return note ? { ...rec, note } : rec;
    },
    send: async (args) => {
      const [id, text, uuid] = [str(args, "managerId"), str(args, "text"), str(args, "uuid")];
      const by = optStr(args as Record<string, unknown>, "by") ?? "loopback";
      gate(id, "send");
      const { manager } = reg.status(id); // 404 before any order is written for an unknown id
      // Written before the turn is delivered, so the manager's first tool call already sees it. Keyed by the live Claude session
      // (after /clear it is `sessionId`): the policy hook looks orders up by the session id it is given.
      recordHostOrder(manager.sessionId ?? id, text, by, d.log ?? hostLog);
      const a = args as Record<string, unknown>;
      const imageIds = a.imageIds === undefined ? undefined : Array.isArray(a.imageIds) && a.imageIds.every((x) => typeof x === "string") ? (a.imageIds as string[]) : bad("imageIds must be an array of strings");
      if (a.now !== undefined && typeof a.now !== "boolean") bad("now must be true or false");
      if (a.dictated !== undefined && typeof a.dictated !== "boolean") bad("dictated must be true or false");
      if (a.aloud !== undefined && typeof a.aloud !== "boolean") bad("aloud must be true or false");
      const aloud = a.aloud === true && ownerArg(a);
      if (a.now) await reg.interrupt(id, { by: "send-now", rule: `a new message sent with "now"` });
      // Before delivery: the prompt hook reads it as the turn starts and tells the manager the text came from speech-to-text.
      if (a.dictated === true) recordSpoken(id, text, d.log ?? hostLog, Date.now(), aloud);
      await reg.send(id, text, uuid, "owner", imageIds, by, { ownerTry: ownerArg(a) });
      if (ownerArg(a)) d.voiceOwner?.(id, text, a.dictated === true, aloud);
      const images = imageIds?.length ? sentRefs(uuid) : [];
      return { accepted: true, ...(images.length ? { images } : {}) };
    },
    // The dashboard refuses an agent's call; the registry takes back only the owner's own words.
    takeBack: async (args) => {
      const [id, uuid] = [str(args, "managerId"), str(args, "uuid")];
      const takenBack = await reg.takeBack(id, uuid);
      if (takenBack) d.unfile?.(id, uuid);
      return { takenBack };
    },
    // Every caller of the verb is the owner's own action: the dashboard button, Telegram, Ctrl-C in `run`.
    interrupt: async (args) => (await reg.interrupt(str(args, "managerId"), { by: "owner" }), { accepted: true }),
    stop: (args) => reg.stop(str(args, "managerId")),
    forget: async (args) => {
      const id = str(args, "managerId");
      await reg.forget(id);
      d.brain?.forget?.(id);
      await d.grants?.forget(id);
      return { forgotten: true };
    },
    rename: (args) => {
      const name = (args as Record<string, unknown>).name;
      if (name !== null && typeof name !== "string") throw new CliError("name must be a string or null");
      const owner = (args as Record<string, unknown>).owner;
      return reg.rename(str(args, "managerId"), name, optStr(args as Record<string, unknown>, "by") ?? "loopback", owner !== false);
    },
    callname: (args) => {
      const name = (args as Record<string, unknown>).name;
      if (name !== null && typeof name !== "string") throw new CliError("name must be a string or null");
      return reg.callName(str(args, "managerId"), name, optStr(args as Record<string, unknown>, "by") ?? "loopback");
    },
    title: (args) => reg.setTitle(str(args, "managerId"), titleArgs(args as Record<string, unknown>), optStr(args as Record<string, unknown>, "by") ?? "loopback"),
    switch: async (args) => {
      const a = args as Record<string, unknown>;
      const id = str(a, "managerId");
      reg.status(id); // 404 first
      if (!d.loadConfig) throw new CliError("this host cannot resolve divisions", 1, "conflict");
      const t = switchTarget(await d.loadConfig(), str(a, "division"));
      gate(id, "start"); // the restart is a new child: refused while the budget is paused
      const note = switchNote(t);
      const res = await reg.switchAgent(id, t.agent, note, optStr(a, "by") ?? "loopback");
      return { ...res, division: t.division, label: t.label, note };
    },
    pin: (args) => reg.pin(str(args, "managerId"), args.pinned !== false),
    status: (args) => {
      const view = reg.status(str(args, "managerId"));
      return { ...view, manager: { ...view.manager, suspendedSince: suspendedSince(view.manager) }, health: d.health(view.manager), ...(d.brain ? { brain: d.brain.status(view.manager) } : {}) };
    },
    recover,
    subscribe: (args, ctx) => {
      const global = args.managerId === GLOBAL_FEED; // host-wide feed: no manager, no snapshot; only events sent to every subscriber
      const view = global ? null : reg.status(str(args, "managerId"));
      const id = view ? view.manager.id : GLOBAL_FEED;
      if (view) {
        ctx.push({ type: "snapshot", managerId: id, events: view.events });
        const warnings = d.health(view.manager);
        if (warnings.length) ctx.push({ type: "health", managerId: id, health: warnings });
      }
      const mine = held.get(ctx.conn) ?? new Map<string, () => void>();
      held.set(ctx.conn, mine);
      mine.get(id)?.(); // a re-subscribe on the same connection replaces the old subscription, never stacks it
      const off = d.subscribers.add(id, ctx.push, !global && args.quiet === true);
      mine.set(id, off);
      // A later unsubscribe (or re-subscribe) replaces the entry, which turns this closer into a no-op.
      ctx.onClose(() => mine.get(id) === off && off());
      return { subscribed: true };
    },
    unsubscribe: (args, ctx) => {
      const id = str(args, "managerId");
      held.get(ctx.conn)?.get(id)?.();
      held.get(ctx.conn)?.delete(id);
      return { subscribed: false };
    },
    approvals: (args) => ({ items: isRecord(args) && args.history === true ? d.approvals.history() : d.approvals.pending() }),
    continue: async (args) => {
      const a = args as Record<string, unknown>;
      const sessionId = str(a, "sessionId");
      const mode = a.mode;
      if (mode !== "resume" && mode !== "fork") throw new CliError('mode must be "resume" or "fork"');
      gate(sessionId, "start");
      const cwd = await continueCwd(sessionId, mode, optStr(a, "cwd"), d); // a real holder is a 409 here
      // Already a host manager with no child (a stale "outside" banner sent the owner here): open it, the next send resumes it. A live child stays a 409 from `adopt`.
      const own = mode === "resume" ? reg.list().find((m) => m.id === sessionId) : undefined;
      if (own && own.pid === null) return own;
      return reg.adopt({ sessionId, mode, cwd, ...(optStr(a, "agent") ? { agent: optStr(a, "agent")! } : {}), ...(a.workspace === true ? { workspace: true } : {}) });
    },
    "approval.manager": (args) => managerAnswer(args, {
      approvals: d.approvals, loadConfig: d.loadConfig ?? (() => { throw new CliError("no config loaded", 1, "server"); }), loadSnapshot: d.loadSnapshot ?? loadSnapshot,
      cwdOf: (id) => reg.list().find((m) => m.id === id)?.cwd, ...(d.log ? { log: d.log } : {}),
    }),
    "approval.answer": (args) => {
      // `manager:<id>` is what `approval.manager` writes after its own checks; this verb has none, so it never takes that name.
      if (typeof args.by === "string" && args.by.startsWith("manager:")) throw new CliError('by "manager:..." is set by approval.manager only');
      if (args.decision !== "allow" && args.decision !== "deny") throw new CliError('decision must be "allow" or "deny"');
      const a = args as Record<string, unknown>;
      const answers = isRecord(a.answers) ? (a.answers as Record<string, string>) : undefined;
      const message = optStr(a, "message") ?? optStr(a, "response");
      return d.approvals.answerChecked(str(a, "approvalId"), str(a, "by"), args.decision,{ ...(message ? { message } : {}), ...(answers ? { answers } : {}), ...(a.always === true ? { always: true } : {}) });
    },
  };
}
