import { oneshot, OneshotError, type OneshotInput } from "../claude/claude.oneshot.ts";
import { localDate, triageAutoEligible, type TriageMode } from "../config/config.smart.ts";
import { auditFlag, eligible, parseVerdict, TRIAGE_SCHEMA, TRIAGE_SYSTEM, triageKey, triagePrompt, type TriageVerdict } from "../policy/policy.triage.ts";
import type { PolicyEnv, PolicyFs, PolicySnapshot } from "../policy/policy.types.ts";
import { TIER_ALIAS_MAP } from "../roles/model.ids.ts";
import { appendApprovalAudit, type ApprovalAuditLine } from "./approvals.audit.ts";
import { BY_TERMINAL, type Approval, type Approvals } from "./approvals.ts";
import type { HostEvent } from "./host.types.ts";

// Approval triage, the runtime half (PLAN/15 §5.1): one haiku call per eligible approval, queued, cached and capped.
// `shadow` only records the verdict; `auto` answers eligible + allow + no flags; anything else stays with the owner.

/** Who answered, in `Approval.by` and the audit. */
export const BY_TRIAGE = "triage";
/** The basic tier. */
export const TRIAGE_MODEL = TIER_ALIAS_MAP.basic;
export const TRIAGE_BUDGET_USD = 0.01;
export const TRIAGE_TIMEOUT_MS = 15_000;
export const TRIAGE_CONCURRENCY = 2;
export const TRIAGE_CACHE_MS = 10 * 60_000;
/** Answers that are not the owner's, so they say nothing about agreement. */
const NOT_OWNER = new Set([BY_TRIAGE, "timeout", "away", BY_TERMINAL]);

export type OneshotCall = (inp: OneshotInput) => Promise<{ value: unknown; costUsd: number; model: string }>;

export interface TriageDeps {
  approvals: Approvals;
  /** Read at every step, so `off` (the kill switch) and a new cap apply at once. */
  settings: () => { mode: TriageMode; dailyCap: number };
  loadSnapshot: () => PolicySnapshot | null;
  onEvent: (e: HostEvent) => void;
  claudeBin: string;
  /** Defaults to `oneshot`; tests pass a fake. */
  call?: OneshotCall;
  /** Every call's cost, failed ones too. */
  onSpend?: (usd: number, model: string) => void;
  audit?: (line: ApprovalAuditLine) => string | null;
  log?: (line: string) => void;
  now?: () => Date;
  policyEnv?: PolicyEnv;
  fs?: PolicyFs;
  /** The shadow record auto must still earn; defaults to this process's `triageStats` (tests pass their own). */
  stats?: () => { decisions: number; agreement: number };
}

// ponytail: process-wide and in memory, so agreement restarts with the host; persist it if the offer must survive restarts.
const agreement = { decisions: 0, agreed: 0, since: null as string | null };

/** Shadow verdicts the owner answered afterwards, and the share where the owner's answer matched (allow ↔ allow, ask ↔ deny). */
export function triageStats(): { decisions: number; agreement: number; since: string | null } {
  return { decisions: agreement.decisions, agreement: agreement.decisions ? agreement.agreed / agreement.decisions : 0, since: agreement.since };
}

/** Triage for one host. The constructor hooks `approvals.onPending`, so every approval that waits for the owner gets triaged. */
export class ApprovalTriager {
  private running = 0;
  private queue: (() => void)[] = [];
  private cache = new Map<string, { v: TriageVerdict; at: number }>();
  private day = "";
  private warnedDay = "";
  private calls = 0;
  private spentUsd = 0;
  private now: () => Date;
  private call: OneshotCall;
  private audit: NonNullable<TriageDeps["audit"]>;
  private log: NonNullable<TriageDeps["log"]>;

  constructor(private d: TriageDeps) {
    this.now = d.now ?? (() => new Date());
    this.call = d.call ?? oneshot;
    this.audit = d.audit ?? ((line) => appendApprovalAudit(line));
    this.log = d.log ?? (() => undefined);
    d.approvals.onPending = (a, cwd) => {
      this.run(a, cwd).catch((err) => this.log(`triage of approval ${a.id} failed: ${(err as Error).message}`));
    };
  }

  /** Today's model calls and their cost (local day). */
  today(): { calls: number; spentUsd: number } {
    this.rollDay();
    return { calls: this.calls, spentUsd: this.spentUsd };
  }

  /** Triages one pending approval. Never throws for a model failure: the approval just stays with the owner. */
  async run(a: Approval, cwd: string): Promise<void> {
    if (this.d.settings().mode === "off" || a.kind === "terminal") return;
    const e = eligible(a, this.d.loadSnapshot(), this.env(cwd));
    if (!e.ok) return this.write(a, `triage:ineligible:${e.why}`);
    // Per project too: the same command can be fine in one repo and not in another.
    const key = `${cwd}\n${triageKey(a.tool, a.input)}`;
    let v = this.cached(key);
    if (!v) {
      await this.slot();
      let failure: string | null = null;
      try {
        if (!this.live(a)) return; // answered, or switched off, while queued
        if (!this.takeCall()) return this.write(a, "triage:cap");
        const r = await this.ask(a);
        if ("failure" in r) failure = r.failure;
        else v = r.v;
      } finally {
        this.release();
      }
      if (!v) return this.write(a, `triage:${failure ?? "error"}`);
      this.cache.set(key, { v, at: this.now().getTime() });
    }
    if (!this.live(a)) return; // kill switch: a verdict that arrives after `off` is not applied
    this.apply(a, cwd, v);
  }

  private apply(a: Approval, cwd: string, v: TriageVerdict): void {
    a.triage = { verdict: v.verdict, reason: v.reason, at: this.now().toISOString(), ...(v.flags.length ? { flags: v.flags } : {}) };
    this.write(a, `triage:${v.verdict}`, v);
    this.d.onEvent({ type: "approval", managerId: a.managerId, approval: a });
    // Auto: eligible again right now (the owner may have changed a cell or gone to sleep during the call), allow, no flags.
    const auto = this.autoAllowed() && v.verdict === "allow" && v.flags.length === 0;
    if (auto && eligible(a, this.d.loadSnapshot(), this.env(cwd)).ok) {
      this.d.approvals.resolve(a.id, { decision: "allow", by: BY_TRIAGE }, this.now());
      return;
    }
    void this.d.approvals.wait(a.id).then((done) => this.agree(v, done));
  }

  /**
   * Auto is set and this host's own shadow record still earns it (`triageAutoEligible`), so a config edit alone can't
   * switch auto on. Otherwise it acts as shadow, with one warning per local day.
   */
  private autoAllowed(): boolean {
    if (this.d.settings().mode !== "auto") return false;
    const s = (this.d.stats ?? triageStats)();
    if (triageAutoEligible(s.decisions, s.agreement)) return true;
    const day = localDate(this.now());
    if (this.warnedDay !== day) {
      this.warnedDay = day;
      this.log("warn: triage auto is set but not eligible; acting as shadow");
    }
    return false;
  }

  private agree(v: TriageVerdict, done: Approval): void {
    if (NOT_OWNER.has(done.by ?? "") || (done.resolution !== "allow" && done.resolution !== "deny")) return;
    agreement.decisions++;
    if ((v.verdict === "allow") === (done.status === "allowed")) agreement.agreed++;
    agreement.since ??= this.now().toISOString();
  }

  private async ask(a: Approval): Promise<{ v: TriageVerdict } | { failure: string }> {
    try {
      const r = await this.call({
        prompt: triagePrompt(a.tool, a.input), systemPrompt: TRIAGE_SYSTEM, schema: TRIAGE_SCHEMA, model: TRIAGE_MODEL,
        budgetUsd: TRIAGE_BUDGET_USD, timeoutMs: TRIAGE_TIMEOUT_MS, claudeBin: this.d.claudeBin,
      });
      this.spend(r.costUsd);
      const v = parseVerdict(r.value);
      if (v) return { v };
      this.log(`triage of approval ${a.id}: the model reply is not a verdict`);
      return { failure: "bad-reply" };
    } catch (err) {
      // The approval stays with the owner either way; the cause is logged by kind only (its text may quote the input).
      const timeout = err instanceof OneshotError && err.cause.startsWith("timed out");
      if (err instanceof OneshotError) this.spend(err.costUsd);
      this.log(`triage of approval ${a.id} failed: ${timeout ? "timeout" : (err as Error).name}`);
      return { failure: timeout ? "timeout" : "error" };
    }
  }

  private env(cwd: string) {
    return { cwd, now: this.now(), ...(this.d.fs ? { fs: this.d.fs } : {}), ...(this.d.policyEnv ? { policyEnv: this.d.policyEnv } : {}) };
  }

  private live(a: Approval): boolean {
    return this.d.approvals.get(a.id)?.status === "pending" && this.d.settings().mode !== "off";
  }

  private cached(key: string): TriageVerdict | null {
    const t = this.now().getTime();
    for (const [k, c] of this.cache) if (t - c.at >= TRIAGE_CACHE_MS) this.cache.delete(k);
    return this.cache.get(key)?.v ?? null;
  }

  private rollDay(): void {
    const day = localDate(this.now());
    if (day === this.day) return;
    this.day = day;
    this.calls = 0;
    this.spentUsd = 0;
  }

  private takeCall(): boolean {
    this.rollDay();
    if (this.calls >= this.d.settings().dailyCap) return false;
    this.calls++;
    return true;
  }

  private spend(usd: number): void {
    if (!(usd > 0)) return;
    this.spentUsd += usd;
    this.d.onSpend?.(usd, TRIAGE_MODEL);
  }

  private slot(): Promise<void> {
    if (this.running < TRIAGE_CONCURRENCY) {
      this.running++;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.queue.push(resolve)); // the releasing call hands its slot over
  }

  private release(): void {
    const next = this.queue.shift();
    if (next) next();
    else this.running--;
  }

  private write(a: Approval, rule: string, v?: TriageVerdict): void {
    if (a.kind === "terminal") return;
    const now = this.now();
    const failure = this.audit({
      ts: now.toISOString(), approval_id: a.id, manager_id: a.managerId, tool: a.tool, kind: a.kind, decision: "triage", by: BY_TRIAGE,
      latency_ms: Math.max(0, now.getTime() - Date.parse(a.createdAt)), rule,
      ...(v ? { verdict: v.verdict, flags: v.flags.map(auditFlag), model: TRIAGE_MODEL } : {}),
    });
    if (failure) this.log(failure);
  }
}
