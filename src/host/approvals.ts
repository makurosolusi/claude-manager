import { CliError } from "../cli.error.ts";
import { APPROVAL_LONG_WAIT_MIN } from "../config/config.managers.limits.ts";
import { type CardWait, lateRefusal, UNCHECKED } from "./approvals.wait.ts";
import { realOr } from "./host.sleep.ts";
import { isUnattended } from "../nodes/nodes.role.ts";
import { SLEEP_UNATTENDED_DENY } from "../policy/policy.sleep.constants.ts";
import { asleepAt, clockOf } from "../policy/policy.sleep.ts";
import type { PolicySnapshot } from "../policy/policy.types.ts";
import type { PermissionUpdate } from "./chat.permission.ts";
import { appendApprovalAudit, type ApprovalAuditLine, type AuditDecision } from "./approvals.audit.ts";

// Approval model (PLAN/10 §6.2): create, first answer wins, timeout, away. Transport (stdio can_use_tool) is the chat layer's.

/** `terminal` = a prompt waiting in a terminal manager's TUI ("Waiting in terminal"): no timeout, answered only there. */
export type ApprovalKind = "tool" | "question" | "plan" | "terminal";
/** `terminal` = answered at the TUI (by "terminal"); audited with decision "terminal" (the TUI's outcome is unknown). */
export type Resolution = "allow" | "deny" | "timeout" | "away" | "terminal";
/** `by` of an approval the TUI answered (`resolveTerminal`, or input/stop/exit clearing a terminal one). */
/** What an "Always" answer remembers, for the audit: the update type plus the tool names or mode (never rule contents). */
export const rememberedKinds = (updates: readonly PermissionUpdate[]): string[] =>
  updates.map((u) => {
    const rules = Array.isArray(u.rules) ? [...new Set((u.rules as { toolName?: unknown }[]).map((r) => String(r?.toolName ?? "")))].join("+") : "";
    return `${u.type}:${rules || (typeof u.mode === "string" ? u.mode : "")}`.replace(/:$/, "");
  });

export const BY_TERMINAL = "terminal";

export interface Approval {
  id: string;
  managerId: string;
  /** The stdio control request id (or MCP tool_use_id) the answer goes back to. */
  requestId: string;
  tool: string;
  kind: ApprovalKind;
  agentId?: string;
  /** Memory only: never audited, never logged. */
  input: Record<string, unknown>;
  createdAt: string;
  /** null = no timeout. */
  expiresAt: string | null;
  status: "pending" | "allowed" | "denied";
  resolution?: Resolution;
  by?: string;
  message?: string;
  answeredAt?: string;
  /** Question answers, kept for `toCliResult`. */
  answers?: Record<string, string>;
  /** The CLI's permission suggestions: what "Always allow in this project" would remember. Absent or empty = no such button. */
  suggestions?: PermissionUpdate[];
  /** The owner chose "Always allow": the suggestions go back as `updatedPermissions`. */
  always?: boolean;
  /** Set on a card that waits `APPROVAL_LONG_WAIT_MIN`: a late allow is checked against it. */
  wait?: CardWait;
  /** An allow that was turned into a deny: the project changed, or the card had already expired. */
  voided?: true;
}

export interface ApprovalDecision {
  decision: "allow" | "deny";
  message?: string;
  /** Who answered: "loopback", a device id, "timeout" or "away". */
  by: string;
  answers?: Record<string, string>;
  always?: boolean;
}

export interface AnswerPayload { message?: string; answers?: Record<string, string>; always?: boolean }

export type CliResult =
  | { behavior: "allow"; updatedInput: Record<string, unknown>; updatedPermissions?: PermissionUpdate[] }
  | { behavior: "deny"; message: string };

export interface ApprovalDeps {
  /** approvalTimeoutMin; 0 = never. */
  timeoutMin: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  audit?: (line: ApprovalAuditLine) => string | null;
  /** The clock an answer or a timeout is judged on; default real time. */
  now?: () => Date;
}

const MINUTE_MS = 60_000;
/** Answered approvals kept so a late answer gets "already answered by <by>". */
const RESOLVED_KEEP = 100;
const DEFAULT_DENY = "The owner denied this request.";

/** Spec §6.2 timeout text. */
export const timeoutMessage = (min: number) =>
  `The owner did not answer within ${min} minutes. Don't retry; continue with what you can and list this in your report.`;

/**
 * Away while asleep or on an unattended node: deny at once with the sleep wording (never waits for an answer that won't come). Protection on or off:
 * a prompt left pending would only time out into the same deny. `cwd` is realpath'd, as the stored sleep project is.
 */
export function awayDecision(_approval: Approval, snapshot: PolicySnapshot | null, cwd: string, now: Date, log?: (line: string) => void): ApprovalDecision | null {
  if (isUnattended()) return { decision: "deny", by: "away", message: SLEEP_UNATTENDED_DENY }; // a node has nobody to ask, with or without sleep mode
  if (!snapshot?.sleep || !asleepAt(snapshot, now, [realOr(cwd, log)])) return null;
  return {
    decision: "deny", by: "away",
    message: `The owner is asleep until ${clockOf(snapshot.sleep.until)}. Don't wait for an answer: decide yourself or add this under "Queued for the owner" in your sleep report, then continue.`,
  };
}

/**
 * The stdio `can_use_tool` response body. Questions carry `{ questions, answers }` in `updatedInput`; "always" adds the
 * suggestions as `updatedPermissions`. A Protection matrix deny never gets here: its PreToolUse hook denies before the CLI
 * asks, and a remembered allow rule does not override a hook (the hook runs on every call), so a deny always wins.
 */
export function toCliResult(a: Approval): CliResult {
  if (a.status === "pending") throw new CliError(`approval ${a.id} is still pending`, 1, "conflict");
  if (a.status === "denied") return { behavior: "deny", message: a.message || DEFAULT_DENY };
  const updatedInput = a.kind === "question" ? { questions: a.input.questions, answers: a.answers ?? {} } : a.input;
  return { behavior: "allow", updatedInput, ...(a.always && a.suggestions?.length ? { updatedPermissions: a.suggestions } : {}) };
}

/** In-memory approvals of one host. Single-threaded, so `answer` is a compare-and-set by construction. */
export class Approvals {
  private items = new Map<string, Approval>();
  private waiters = new Map<string, ((a: Approval) => void)[]>();
  private timers = new Map<string, unknown>();
  private timeoutMin: number;
  private setTimer: NonNullable<ApprovalDeps["setTimer"]>;
  private clearTimer: NonNullable<ApprovalDeps["clearTimer"]>;
  private audit: NonNullable<ApprovalDeps["audit"]>;
  private now: NonNullable<ApprovalDeps["now"]>;
  /** Called after each audit failure; the host logs it. */
  onAuditError: (msg: string) => void = () => undefined;

  constructor(deps: ApprovalDeps) {
    this.timeoutMin = deps.timeoutMin;
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
    this.audit = deps.audit ?? ((line) => appendApprovalAudit(line));
    this.now = deps.now ?? (() => new Date());
  }

  /**
   * A new pending approval; arms the timeout when `approvalTimeoutMin` > 0. `id` is only for an approval restored after a
   * host handoff: it keeps the id its Telegram and dashboard buttons carry. A taken id is a programming error (throws).
   * `createdAt` (restored too) keeps the clock running across the handoff; `wait` makes it a long-waiting card.
   */
  createApproval(
    a: { managerId: string; requestId: string; tool: string; input: Record<string, unknown>; agentId?: string; kind: ApprovalKind; suggestions?: PermissionUpdate[]; id?: string; createdAt?: string; wait?: CardWait },
    now: Date,
  ): Approval {
    if (a.id !== undefined && this.items.has(a.id)) throw new Error(`approval ${a.id} already exists (manager ${a.managerId}, request ${a.requestId})`);
    const wait = this.timeoutMin > 0 ? a.wait : undefined;
    const min = a.kind === "terminal" ? 0 : wait ? Math.max(this.timeoutMin, APPROVAL_LONG_WAIT_MIN) : this.timeoutMin;
    const created = a.createdAt ? new Date(a.createdAt) : now;
    const end = created.getTime() + min * MINUTE_MS;
    const approval: Approval = {
      id: a.id ?? crypto.randomUUID(), managerId: a.managerId, requestId: a.requestId, tool: a.tool, kind: a.kind, input: a.input,
      createdAt: created.toISOString(), expiresAt: min > 0 ? new Date(end).toISOString() : null, status: "pending",
      ...(a.agentId ? { agentId: a.agentId } : {}),
      ...(a.suggestions?.length ? { suggestions: a.suggestions } : {}),
      ...(wait ? { wait } : {}),
    };
    this.items.set(approval.id, approval);
    if (min > 0) this.arm(approval.id, min, end - now.getTime());
    return approval;
  }

  private arm(id: string, min: number, ms: number): void {
    this.timers.set(id, this.setTimer(() => {
      this.settle(id, { decision: "deny", by: "timeout", message: timeoutMessage(min) }, this.now());
    }, Math.max(0, ms)));
  }

  /** The mirror of `shorten`: a pending, unexpired card whose long wait was checked after it was made. False when it stays as it is. */
  lengthen(id: string, wait: CardWait, now: Date): boolean {
    const a = this.items.get(id);
    if (!a || a.wait || a.status !== "pending" || !a.expiresAt || now.getTime() >= Date.parse(a.expiresAt)) return false;
    a.wait = wait;
    const min = Math.max(this.timeoutMin, APPROVAL_LONG_WAIT_MIN);
    const end = Date.parse(a.createdAt) + min * MINUTE_MS;
    a.expiresAt = new Date(end).toISOString();
    const t = this.timers.get(id);
    if (t !== undefined) this.clearTimer(t);
    this.arm(id, min, end - now.getTime());
    return true;
  }

  /** A long-waiting card falls back to the normal timeout, counted from its creation; past that it is denied now. */
  shorten(id: string, now: Date): void {
    const a = this.items.get(id);
    if (!a?.wait || a.status !== "pending") return;
    delete a.wait;
    const end = Date.parse(a.createdAt) + this.timeoutMin * MINUTE_MS;
    a.expiresAt = new Date(end).toISOString();
    const t = this.timers.get(id);
    if (t !== undefined) this.clearTimer(t);
    if (now.getTime() >= end) this.settle(id, { decision: "deny", by: "timeout", message: timeoutMessage(this.timeoutMin) }, now);
    else this.arm(id, this.timeoutMin, end - now.getTime());
  }

  /** Why a manager may no longer allow this card: a long wait is the owner's alone past the normal timeout. */
  managerTooLate(id: string, now: Date): string | null {
    const a = this.items.get(id);
    if (!a?.wait || now.getTime() - Date.parse(a.createdAt) <= this.timeoutMin * MINUTE_MS) return null;
    return `After ${this.timeoutMin} minutes only the owner can allow this, not a manager. It is still waiting for them.`;
  }

  get(id: string): Approval | undefined {
    return this.items.get(id);
  }

  pending(): Approval[] {
    return [...this.items.values()].filter((a) => a.status === "pending");
  }

  /** The answered approvals still kept (at most 100), newest answer first. */
  history(): Approval[] {
    // reversed first, so the stable sort keeps the later-created one first on an equal answer time
    const done = [...this.items.values()].filter((a) => a.status !== "pending").reverse();
    return done.sort((a, b) => b.answeredAt!.localeCompare(a.answeredAt!));
  }

  /** Past the normal timeout on a long-waiting card: an allow then counts only if project and file are as they were. */
  private isLate(a: Approval, now: Date): boolean {
    return !!a.wait && now.getTime() - Date.parse(a.createdAt) > this.timeoutMin * MINUTE_MS;
  }

  /** `answer` with the check a late allow needs, made before anything is delivered. Others are answered at once. */
  async answerChecked(id: string, by: string, decision: "allow" | "deny", payload: AnswerPayload = {}, now = this.now()): Promise<Approval> {
    const a = this.items.get(id);
    const late = decision === "allow" && a?.status === "pending" && this.isLate(a, now)
      ? await lateRefusal({ tool: a.tool, input: a.input, wait: a.wait! })
      : undefined;
    return this.answer(id, by, decision, payload, now, late);
  }

  /**
   * First answer wins; a later one throws 409 "already answered by <by>". Unknown id: 404. A `terminal` one: 409.
   * `late` is what `lateRefusal` said; without it a late allow of a long-waiting card is a deny.
   */
  answer(id: string, by: string, decision: "allow" | "deny", payload: AnswerPayload = {}, now = this.now(), late?: string | null): Approval {
    const a = this.items.get(id);
    if (!a) throw new CliError(`approval ${id} not found`, 1, "not_found"); // before any 400 about the payload, so an unknown id is always a 404
    if (a.kind === "terminal") throw new CliError("this prompt is waiting in the terminal; answer it there", 1, "conflict");
    if (payload.always && (decision !== "allow" || !a.suggestions?.length)) {
      throw new CliError(`approval ${id}: "always" needs an allow on a request that carries permission suggestions`, 1, "invalid");
    }
    const tooLate = decision === "allow" && by.startsWith("manager:") ? this.managerTooLate(id, now) : null;
    if (tooLate) throw new CliError(tooLate, 1, "conflict");
    return this.resolve(id, { decision, by, ...payload }, now, late);
  }

  /** Applies an `awayDecision` (or any host-made decision, a `terminal` approval's too) through the same CAS. */
  resolve(id: string, d: ApprovalDecision, now = this.now(), late?: string | null): Approval {
    const a = this.items.get(id);
    if (!a) throw new CliError(`approval ${id} not found`, 1, "not_found");
    if (a.status !== "pending") throw new CliError(`already answered by ${a.by}`, 1, "conflict");
    return this.settle(id, { decision: d.decision, by: d.by, ...(d.message ? { message: d.message } : {}), ...(d.answers ? { answers: d.answers } : {}), ...(d.always ? { always: true } : {}) }, now, late);
  }

  /** Resolves once the approval is answered (immediately if it already is). */
  wait(id: string): Promise<Approval> {
    const a = this.items.get(id);
    if (!a) return Promise.reject(new CliError(`approval ${id} not found`, 1, "not_found"));
    if (a.status !== "pending") return Promise.resolve(a);
    return new Promise((resolve) => this.waiters.set(id, [...(this.waiters.get(id) ?? []), resolve]));
  }

  /** Clears every timer (host shutdown). Pending approvals stay pending. */
  dispose(): void {
    for (const h of this.timers.values()) this.clearTimer(h);
    this.timers.clear();
  }

  private settle(id: string, d: ApprovalDecision, now: Date, late?: string | null): Approval {
    const a = this.items.get(id)!;
    if (a.status !== "pending") return a; // a timer firing after an answer
    const t = this.timers.get(id);
    if (t !== undefined) this.clearTimer(t);
    this.timers.delete(id);
    if (d.decision === "allow") {
      // Timers run late after the computer slept, so the expiry holds here too.
      if (a.expiresAt && now.getTime() >= Date.parse(a.expiresAt)) {
        d = { decision: "deny", by: "timeout", message: timeoutMessage(Math.round((Date.parse(a.expiresAt) - Date.parse(a.createdAt)) / MINUTE_MS)) };
        a.voided = true;
      } else if (this.isLate(a, now) && late !== null) {
        d = { decision: "deny", by: d.by, message: late ?? UNCHECKED };
        a.voided = true;
      }
    }
    const resolution: Resolution = d.by === "timeout" ? "timeout" : d.by === "away" ? "away" : d.by === BY_TERMINAL ? "terminal" : d.decision;
    Object.assign(a, {
      status: d.decision === "allow" ? "allowed" : "denied", resolution, by: d.by, answeredAt: now.toISOString(),
      ...(d.message ? { message: d.message } : {}), ...(d.answers ? { answers: d.answers } : {}),
      ...(d.always ? { always: true } : {}),
    });
    // A `terminal`-kind prompt is never audited (no decision the host saw); a relayed approval answered at the TUI is, as "terminal".
    const kind = a.kind;
    if (kind !== "terminal") {
      const failure = this.audit({
        ts: a.answeredAt!, approval_id: a.id, manager_id: a.managerId, tool: a.tool, kind,
        decision: resolution satisfies AuditDecision, by: d.by, latency_ms: Math.max(0, now.getTime() - Date.parse(a.createdAt)),
        ...(d.always ? { always: true as const, caps: rememberedKinds(a.suggestions ?? []) } : {}),
      });
      if (failure) this.onAuditError(failure);
    }
    for (const w of this.waiters.get(id) ?? []) w(a);
    this.waiters.delete(id);
    this.prune();
    return a;
  }

  private prune(): void {
    const done = [...this.items.values()].filter((a) => a.status !== "pending");
    for (const a of done.slice(0, Math.max(0, done.length - RESOLVED_KEEP))) this.items.delete(a.id);
  }
}
