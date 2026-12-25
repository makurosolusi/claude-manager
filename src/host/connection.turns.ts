import type { ConnEntry, ConnErrorClass } from "../claude/connections.types.ts";
import type { UiEvent } from "./chat.events.ts";
import type { ConnectionsPort } from "./connections.port.ts";
import type { FailoverRegistry, TurnError, TurnErrorClass } from "./connection.types.ts";
import { reportUnknownTurn } from "./crash.cut.ts";
import type { ResumeTimers } from "./crash.resume.ts";
import type { ManagerRecord } from "./host.types.ts";
import { recentFailure } from "../gateway/gateway.failures.ts";
import { routed } from "../gateway/gateway.server.ts";
import { GOES_ON, NO_UUID_REASON, RETRY_PENDING_REASON, sideEffectTools, TRANSIENT, turnErrorOf, type TurnFailureInput } from "./turn.error.classify.ts";

// How each chat turn ended, for the honest status: `lastTurnOk` / `lastError` on the manager record, and the latest real
// call result of the connection it ran on (the Connections card's "connected"). Used by connection.failover.ts.
// A failed turn is classified from its result and stream (turn.error.classify.ts); a transient failure (overloaded, 5xx,
// timeout, network reset, garbled stream) is sent again once through the failover's resend path (`resendTurn`), never
// after tools with side effects ran in it, never a turn without its own message uuid, never the resend itself (matched by
// its exact uuid), and at most one pending per manager.

type Outcome = { ok: true } | { ok: false; errorClass: ConnErrorClass };
type TurnEnd = Extract<UiEvent, { type: "turn_end" }>;

/** The pause before the one automatic resend: Claude Code already retried the API call itself. */
export const TURN_RETRY_DELAY_MS = 15_000;
/** How long the resend's own result may take before the pending retry is closed as "unknown". */
export const RETRY_RESULT_MAX_MS = 10 * 60_000;
/** Stream events kept per running turn for the classifier (newest win). */
export const TURN_EVENTS_MAX = 200;
/** How far back a gateway failure still explains a failed turn whose start is unknown (a turn counts from its first event). */
export const GATEWAY_FACT_MS = 2 * 60_000;

/** A resend pending or in flight: the turn uuid it writes (null while it waits), when, and the failure it retries. */
interface Retry { uuid: string | null; at: string; error: TurnError; cause: string }

/** A turn a brief rate limit refused: sent again on the same connection after `delayMs`; `giveUp` when it can't be. */
export interface Again {
  delayMs: number;
  /** The first one since the manager's last good turn: a turn with work done gets the go-on note only then. */
  first: boolean;
  cause: string;
  /** `worked`: side-effect tools ran in the turn, so it is never sent again. */
  giveUp: (worked: boolean) => void;
}

export interface TurnResultsDeps {
  registry: Pick<FailoverRegistry, "noteTurn" | "resendTurn" | "lastTurnUuid" | "list" | "childStderr">;
  port: ConnectionsPort;
  now: () => number;
  log: (line: string) => void;
  timers: ResumeTimers;
  retryDelayMs?: number;
  /** The failover takes a due resend over (a pause left no connection to start the chat on): true when it did. */
  hold?: (id: string) => boolean;
  /** For an unknown failure (`reportUnknownTurn`): nobody at the machine, and the node report. */
  unattended?: (rec: ManagerRecord) => boolean;
  report?: (title: string, body: string, managerId: string) => boolean;
  /** A transient failure (5xx, network) not retried on the same connection any more: the failover moves the chat. `resendable`: the turn may run once more there. */
  onTransient?: (id: string, cls: TurnErrorClass, resendable: boolean) => void;
}

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

export class TurnResults {
  /** The worst connection failure seen during each manager's running turn, for `lastError` at its end. */
  private readonly fails = new Map<string, Omit<TurnError, "at">>();
  /** `id|fp` of entries whose last recorded result is ok (this host run): later good turns write nothing. */
  private readonly okRecorded = new Set<string>();
  /** The running turn's events the classifier reads, per manager. */
  private readonly events = new Map<string, UiEvent[]>();
  /** Side-effect tools the running turn ran, kept whole: the event window above may have dropped early calls. */
  private readonly effects = new Map<string, Set<string>>();
  /** When the running turn's first event arrived (ms), per manager: gateway failures before it belong to an earlier turn. */
  private readonly started = new Map<string, number>();
  private readonly retries = new Map<string, Retry>();
  private readonly timers = new Map<string, unknown>();
  private readonly limited = new Map<string, Again>();

  constructor(private readonly d: TurnResultsDeps) {}

  /** A connection failure in `id`'s running turn (it wins over what the result says). */
  seen(id: string, f: Omit<TurnError, "at">): void {
    this.fails.set(id, f);
  }

  /** `id`'s running turn hit a brief rate limit: when it fails, it is sent again. */
  again(id: string, a: Again): void {
    this.limited.set(id, a);
  }

  /**
   * One event of `id`'s running turn: the ones that explain a failure (API retries, errors, tool calls) are kept. A good
   * tool result is kept without its text, so the classifier knows which call the turn really ended on.
   */
  note(id: string, ev: UiEvent): void {
    if (!this.started.has(id)) this.started.set(id, this.d.now());
    const keep = ev.type === "retry" || (ev.type === "message" && (ev.error || ev.toolUses.length)) || ev.type === "tool_result" || (ev.type === "worker" && ev.toolUses?.length);
    if (!keep) return;
    const tools = sideEffectTools([ev]);
    if (tools.length) this.effects.set(id, new Set([...(this.effects.get(id) ?? []), ...tools]));
    const list = this.events.get(id) ?? [];
    list.push(ev.type === "message" ? { ...ev, text: ev.text.slice(0, 300), toolUses: ev.toolUses.map(({ id: tid, name }) => ({ id: tid, name, input: null })) }
      : ev.type === "tool_result" && !ev.isError ? { type: "tool_result", toolUseId: ev.toolUseId, isError: false, preview: "" } : ev);
    if (list.length > TURN_EVENTS_MAX) list.shift();
    this.events.set(id, list);
  }

  /** The turn ended: the record and the entry's result, unless the failover reports this turn itself (`own`). True when good. */
  end(id: string, ev: TurnEnd, entry: ConnEntry | undefined, own: boolean): boolean {
    const fail = this.fails.get(id);
    const events = this.events.get(id) ?? [];
    const tools = [...(this.effects.get(id) ?? [])];
    const since = this.started.get(id);
    this.started.delete(id);
    this.fails.delete(id);
    this.events.delete(id);
    this.effects.delete(id);
    const held = this.limited.get(id);
    this.limited.delete(id);
    const pending = this.retries.get(id);
    const mine = !!pending?.uuid && ev.userMessageUuid === pending.uuid; // only the resend's own result, by its exact uuid
    if (pending?.uuid && !mine) this.unknown(id, "another turn ended first"); // an older Claude Code echoes no uuid: never stuck
    if (mine) this.closeRetry(id);
    if (own) return false;
    if (!ev.isError) {
      if (entry) this.result(entry, { ok: true });
      this.d.registry.noteTurn(id, mine ? { ok: true, error: { ...pending!.error, retry: { at: pending!.at, outcome: "ok" } } } : { ok: true });
      if (mine) this.d.log(`manager ${id}: the automatic retry of the failed turn went through`);
      return true;
    }
    if (held) {
      this.holdOn(id, ev.userMessageUuid, held, tools);
      this.fails.delete(id); // `giveUp` stores this turn's failure again: the next turn is judged on its own
      return false;
    }
    if (fail) return (this.error(id, fail), false);
    const noResend = !ev.userMessageUuid ? NO_UUID_REASON : this.retries.has(id) ? RETRY_PENDING_REASON : undefined;
    const input = { result: { subtype: ev.subtype, text: ev.error?.text ?? "", errors: ev.error?.errors ?? [], terminalReason: ev.terminalReason }, events, exit: null, stderr: this.stderr(id), garbled: ev.garbled ?? 0, retried: mine, tools, noResend, ...(ev.cut ? { cut: ev.cut } : {}), ...this.gatewayOf(id, entry, since) };
    const { error, retry, cause } = turnErrorOf(input, this.iso());
    Object.assign(error, this.connOf(id)); // now: a later write about this failure may find the chat on another connection
    if (entry && (error.class === "server" || error.class === "overloaded")) this.result(entry, { ok: false, errorClass: "server" });
    if (mine) error.retry = { at: pending!.at, outcome: "failed" };
    const rec = error.class === "unknown" ? this.d.registry.list().find((m) => m.id === id) : undefined;
    if (rec) reportUnknownTurn(rec, error, this.d); // before the record changes: it reads whether this spell already alerted
    this.error(id, error);
    this.d.log(`manager ${id}: turn failed (${error.class}); next: ${retry ? "one automatic retry" : error.next}`);
    if (retry && ev.userMessageUuid) this.schedule(id, ev.userMessageUuid, error, cause);
    // A transient failure not retried here moves the chat to another connection: after this turn's one resend failed
    // (`mine`: it may run once more there), or when it may not be resent at all (side-effect tools ran in it, or no
    // uuid to match a resend by): then the failover resumes with its note, never this turn again, so nothing runs twice
    // and the chat is not left stuck on a failing connection. A retry already pending for another turn decides first.
    else if (TRANSIENT.has(error.class) && noResend !== RETRY_PENDING_REASON) this.d.onTransient?.(id, error.class, mine);
    return false;
  }

  /** A refused turn stays on its connection: sent again, or with work already done, the go-on note instead. */
  private holdOn(id: string, uuid: string | null, a: Again, tools: string[]): void {
    const error: TurnError = { class: "rate_limit", message: a.cause, next: "retried", retry: null, at: this.iso(), ...this.connOf(id) };
    if (tools.length) return a.first ? this.error(id, { ...error, message: `${a.cause}. ${GOES_ON}`, next: "ignore" }) : a.giveUp(true);
    if (!uuid || this.retries.has(id)) return a.giveUp(false);
    this.error(id, { ...error, message: `${a.cause}; the host sends the turn again in ${Math.round(a.delayMs / 1000)} s`, retrying: true });
    this.schedule(id, uuid, error, a.cause, a.delayMs);
  }

  /**
   * The latest real call result of an entry (state file); a run of good turns on one token writes once, unless the entry
   * got marked meanwhile (a recheck or another process): then the good turn is written again and clears that mark.
   */
  result(entry: ConnEntry, outcome: Outcome): void {
    const key = `${entry.id}|${this.d.port.fp(entry) ?? ""}`;
    if (outcome.ok && this.okRecorded.has(key) && this.d.port.health(entry, new Date(this.d.now())).status === "ok") return;
    try {
      this.d.port.result(entry, outcome, new Date(this.d.now()));
    } catch (err) {
      return this.d.log(`connection ${entry.id}: recording the call result failed: ${msg(err)}`);
    }
    if (outcome.ok) this.okRecorded.add(key);
    else this.okRecorded.delete(key);
  }

  /** `lastTurnOk: false` with `e` on the manager record now. */
  error(id: string, e: Omit<TurnError, "at"> & { at?: string }): void {
    try {
      this.d.registry.noteTurn(id, { ok: false, error: { ...this.connOf(id), ...e, at: e.at ?? this.iso() } });
    } catch (err) {
      this.d.log(`manager ${id}: recording the turn error failed: ${msg(err)}`);
    }
  }

  /** The connection `id`'s child runs on, as a turn error names it; nothing when it has no name. */
  private connOf(id: string): Pick<TurnError, "conn"> {
    const name = this.d.registry.list().find((m) => m.id === id)?.conn?.name;
    return name ? { conn: name } : {};
  }

  /** Clears the pending resends (host shutdown). */
  dispose(): void {
    for (const h of this.timers.values()) this.d.timers.clear(h);
    this.timers.clear();
  }

  /**
   * The gateway's own facts for a routed entry's failed turn: its newest recent failure, or `gone` when the chat's stamped
   * gateway URL is not the current one (the host restarted, so that port is dead). Nothing for an entry not routed.
   */
  private gatewayOf(id: string, entry: ConnEntry | undefined, since?: number): { gateway?: NonNullable<TurnFailureInput["gateway"]> } {
    if (!entry || !routed(entry)) return {};
    const now = this.d.now();
    const gw = this.d.registry.list().find((m) => m.id === id)?.conn?.gw;
    try {
      if (gw && gw !== this.d.port.env({}, entry).ANTHROPIC_BASE_URL) return { gateway: { kind: "gone", status: null, type: "gateway_gone", at: new Date(now).toISOString() } };
    } catch (err) {
      this.d.log(`manager ${id}: reading the gateway address failed: ${msg(err)}`);
    }
    const f = recentFailure(entry.id, since === undefined ? GATEWAY_FACT_MS : Math.max(0, now - since), now);
    return f ? { gateway: { kind: f.kind, status: f.status, type: f.type, at: new Date(f.at).toISOString() } } : {};
  }

  private iso(): string {
    return new Date(this.d.now()).toISOString();
  }

  private stderr(id: string): string {
    try {
      return this.d.registry.childStderr(id);
    } catch (err) {
      this.d.log(`manager ${id}: reading the child's stderr failed: ${msg(err)}`);
      return "";
    }
  }

  /** The one resend after `delayMs`, unless another turn was sent meanwhile (`uuid` is the failed one). One per manager. */
  private schedule(id: string, uuid: string, error: TurnError, cause: string, delayMs = this.d.retryDelayMs ?? TURN_RETRY_DELAY_MS): void {
    if (this.retries.has(id)) return this.d.log(`manager ${id}: a retry is already pending; not scheduling another`);
    this.retries.set(id, { uuid: null, at: this.iso(), error, cause });
    this.timers.set(id, this.d.timers.set(() => void this.resend(id, uuid), delayMs));
  }

  private async resend(id: string, failed: string): Promise<void> {
    this.timers.delete(id);
    const r = this.retries.get(id);
    if (!r) return;
    if (this.d.registry.lastTurnUuid(id) !== failed) {
      this.retries.delete(id);
      this.error(id, { ...r.error, message: `${r.cause}. Not resent: a newer message was sent meanwhile`, next: "ignore" });
      return this.d.log(`manager ${id}: automatic retry dropped, a new message was sent meanwhile`);
    }
    const rec = this.d.registry.list().find((m) => m.id === id);
    if (rec?.pid === null && rec.exit?.reason === "owner") {
      this.retries.delete(id);
      this.error(id, { ...r.error, message: `${r.cause}. Not resent: you stopped this chat`, next: "ignore" });
      return this.d.log(`manager ${id}: automatic retry dropped, the owner stopped the chat`);
    }
    if (this.d.hold?.(id)) {
      this.retries.delete(id);
      return this.error(id, { ...r.error, message: `${r.cause}. No Claude connection is usable; the turn is sent when one is`, retrying: true });
    }
    r.at = this.iso();
    r.uuid = crypto.randomUUID(); // known before the write, so the resend's own result is matched exactly
    const failedRetry = (why: string) => {
      this.retries.delete(id);
      this.error(id, { ...r.error, message: `${r.cause}. The automatic retry ${why}; send it again`, next: "owner", retry: { at: r.at, outcome: "failed" } });
    };
    this.error(id, { ...r.error, retry: { at: r.at, outcome: "running" } });
    try {
      if (!(await this.d.registry.resendTurn(id, r.uuid))) return failedRetry("found no turn to send");
      this.d.log(`manager ${id}: sent the failed turn again once (${r.error.class})`);
      const uuid = r.uuid;
      this.timers.set(id, this.d.timers.set(() => this.retries.get(id)?.uuid === uuid && this.unknown(id, `no result came within ${RETRY_RESULT_MAX_MS / 60_000} min`), RETRY_RESULT_MAX_MS));
    } catch (err) {
      this.d.log(`manager ${id}: the automatic retry failed: ${msg(err)}`);
      failedRetry("could not be sent");
    }
  }

  /** Drops the pending retry and its result timer. */
  private closeRetry(id: string): void {
    this.retries.delete(id);
    const h = this.timers.get(id);
    if (h !== undefined) this.d.timers.clear(h);
    this.timers.delete(id);
  }

  /** The resend's own result never came back: closed as "unknown", so the line stops saying it runs and later failures may retry. */
  private unknown(id: string, why: string): void {
    const r = this.retries.get(id);
    this.closeRetry(id);
    if (!r) return;
    this.d.log(`manager ${id}: the automatic retry's result is unknown: ${why}`);
    this.error(id, { ...r.error, message: `${r.cause}. The automatic retry's result is unknown (${why}); check the chat`, next: "owner", retry: { at: r.at, outcome: "unknown" } });
  }

}
