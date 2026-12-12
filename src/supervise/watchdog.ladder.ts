import type { EpisodeLine } from "./episodes.log.ts";
import type { Finding, WatchKind } from "./watchdog.detect.ts";
import { ACT_WINDOW_MS, AUTO_ACT, DRAIN_GRACE_MS } from "./watchdog.rules.ts";

// The escalation ladder, one episode per (session, kind): a one-line alert to the manager (queue, plus a note when it
// is idle) → on clear cases the host acts (a drain deny first; a hard stop for a hang, a dead wait, or a worker still
// going DRAIN_GRACE_MS after its drain; never on an unsafe worker) → the owner, once, when the manager has not acted
// within ACT_WINDOW_MS. A manager session's own episodes go straight to the owner, except polling and pseudo-work: those
// alert the manager itself and reach the owner only if still open after ACT_WINDOW_MS. Every step is logged.

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
/** Kinds where a drain is useless (the session makes no tool call to deny): the host stops it instead. */
const HARD_STOP = new Set<WatchKind>(["hang", "wait-dead"]);
/** A manager's own kinds that are soft (it edits nothing, so repeats are common): its own alert first, the owner only after ACT_WINDOW_MS. */
const MANAGER_SOFT = new Set<WatchKind>(["polling", "pseudo-work"]);

/** The session a ladder step is about. `manager` = the manager's own session (no alert, no act, owner at once). */
export interface WatchTarget {
  managerId: string;
  agentId: string;
  taskId: string;
  role: string;
  rid: string;
  unsafe: boolean;
  tokens: number;
  manager?: boolean;
  /** The watch line for a finding (`watchText`) and the owner's title (`watchTitle`). */
  line: (f: Finding) => string;
  title: (f: Finding) => string;
}

export interface LadderDeps {
  /** Queues the line for the manager (`appendAlert`), returns the alert id. */
  alert(managerId: string, agentId: string, text: string): string;
  idle(managerId: string): boolean;
  note(managerId: string, text: string): Promise<unknown>;
  /** `kind` is a WatchKind, or `loop:1`/`loop:2` for the one-shot re-plan deny. */
  drain(managerId: string, agentId: string, kind: WatchKind | `loop:${1 | 2}`): void;
  undrain(managerId: string, agentId: string): void;
  stopTask(managerId: string, taskId: string): Promise<unknown>;
  notifyOwner(managerId: string, title: string): Promise<unknown>;
  /** Where the manager's transcript ends now, and whether its own replies or tool calls after `from` cite any of `tokens`. */
  mark(managerId: string): number;
  acted(managerId: string, from: number, tokens: string[]): boolean;
  episode(line: EpisodeLine): void;
  log(line: string): void;
  autoAct?: boolean;
}

interface Ep {
  id: string; kind: WatchKind; role: string; text: string; alertAt: number; mark: number; clear: boolean;
  drainAt?: number; stoppedAt?: number; ownerAt?: number; acted?: "manager" | "host";
}

export class WatchLadder {
  private readonly eps = new Map<string, Map<WatchKind, Ep>>(); // by `${managerId}/${agentId}`
  /** Sessions given a one-shot re-plan deny: their drain entry is removed when they end. */
  private readonly replanned = new Set<string>();

  constructor(private readonly d: LadderDeps) {}

  /** The newest open alert of a session for the dashboard, and whether any of its episodes reached the owner. */
  alertOf(managerId: string, agentId: string): { alert: string; escalated: boolean } | undefined {
    const eps = [...(this.eps.get(`${managerId}/${agentId}`)?.values() ?? [])];
    const ep = eps.sort((a, b) => b.alertAt - a.alertAt)[0];
    return ep && { alert: ep.text, escalated: eps.some((e) => e.ownerAt !== undefined) };
  }

  /** Runs one tick of the ladder for a running session and its current findings. */
  async step(t: WatchTarget, findings: Finding[], now: number): Promise<void> {
    const key = `${t.managerId}/${t.agentId}`;
    const eps = this.eps.get(key) ?? new Map<WatchKind, Ep>();
    this.eps.set(key, eps);
    findings = this.replan(t, findings, now);
    const live = new Set(findings.map((f) => f.kind));
    for (const [kind, ep] of eps) {
      if (live.has(kind) || ep.drainAt !== undefined) continue; // a drain holds until the session ends
      this.log(t, ep, "alert", now, { endedAt: new Date(now).toISOString(), acted: ep.acted ?? "cleared" });
      eps.delete(kind);
    }
    for (const f of findings) {
      const ep = eps.get(f.kind) ?? (await this.open(t, f, now));
      if (!ep) continue;
      eps.set(f.kind, ep);
      ep.clear ||= f.clear;
    }
    for (const ep of eps.values()) {
      if (!t.manager) await this.escalate(t, ep, now); // a drained one too, though its finding cleared
      else if (ep.ownerAt === undefined && now - ep.alertAt >= ACT_WINDOW_MS) {
        ep.ownerAt = now;
        await this.owner(t, ep.kind, t.title({ kind: ep.kind } as Finding));
        this.log(t, ep, "owner", now, { acted: "none" });
      }
    }
    if (!eps.size) this.eps.delete(key);
  }

  /** The session ended (or vanished): its episodes close and its drain entry goes. */
  close(managerId: string, agentId: string, now: number): void {
    const key = `${managerId}/${agentId}`;
    if (this.replanned.delete(key)) this.guard(`undrain ${agentId} of manager ${managerId}`, () => this.d.undrain(managerId, agentId));
    const eps = this.eps.get(key);
    if (!eps) return;
    this.eps.delete(key);
    for (const ep of eps.values()) {
      const acted = ep.acted ?? (ep.drainAt !== undefined || ep.stoppedAt !== undefined ? "host" : "cleared");
      this.write({ at: new Date(now).toISOString(), key: managerId, agentId, role: ep.role, kind: ep.kind, step: "alert", tokens: 0, id: ep.id, endedAt: new Date(now).toISOString(), acted });
      if (ep.drainAt !== undefined) this.guard(`undrain ${agentId} of manager ${managerId}`, () => this.d.undrain(managerId, agentId));
    }
  }

  /**
   * Loop 1 and 2 (`replan`): a one-shot deny (`loop:N`) the hook gives once. It never sets `drainAt`, so the hard stop of a
   * drain never follows it; loop 2 also goes on as an ordinary alert. Never on an unsafe worker or with auto-act off.
   */
  private replan(t: WatchTarget, findings: Finding[], now: number): Finding[] {
    const out: Finding[] = [];
    for (const f of findings) {
      if (!f.replan) {
        out.push(f);
        continue;
      }
      const level = f.replan;
      if ((this.d.autoAct ?? AUTO_ACT) && !t.unsafe) {
        const key = `${t.managerId}/${t.agentId}`;
        if (this.guard(`replan deny ${t.rid} of manager ${t.managerId}`, () => (this.d.drain(t.managerId, t.agentId, `loop:${level}`), true))) this.replanned.add(key);
        this.write({ at: new Date(now).toISOString(), key: t.managerId, agentId: t.agentId, role: t.role, kind: "loop", step: "auto-stop", tokens: t.tokens, id: `loop-${t.rid}-${level}`, acted: "host" });
      }
      if (level >= 2) out.push(f);
    }
    return out;
  }

  private async open(t: WatchTarget, f: Finding, now: number): Promise<Ep | null> {
    const text = t.line(f);
    if (t.manager && !MANAGER_SOFT.has(f.kind)) {
      const ep: Ep = { id: `mg-${now.toString(36)}`, kind: f.kind, role: t.role, text, alertAt: now, mark: 0, clear: false, ownerAt: now };
      await this.owner(t, f.kind, t.title(f));
      this.log(t, ep, "owner", now);
      return ep;
    }
    let id: string;
    try {
      id = this.d.alert(t.managerId, t.agentId, text);
    } catch (err) {
      this.d.log(`watchdog: alert for ${t.rid} of manager ${t.managerId} failed (retrying next tick): ${msg(err)}`);
      return null;
    }
    const ep: Ep = { id, kind: f.kind, role: t.role, text, alertAt: now, mark: this.guard(`mark manager ${t.managerId}`, () => this.d.mark(t.managerId)) ?? 0, clear: false };
    this.log(t, ep, "alert", now);
    if (!t.manager && this.d.idle(t.managerId)) await this.d.note(t.managerId, text).catch((err: unknown) => this.d.log(`watchdog: note to manager ${t.managerId} failed: ${msg(err)}`));
    return ep;
  }

  private async escalate(t: WatchTarget, ep: Ep, now: number): Promise<void> {
    if (!ep.acted && this.guard(`read manager ${t.managerId}`, () => this.d.acted(t.managerId, ep.mark, [ep.id, t.rid, t.agentId, t.taskId]))) ep.acted = "manager";
    const act = (this.d.autoAct ?? AUTO_ACT) && !t.unsafe && ep.stoppedAt === undefined;
    if (act && ep.clear && ep.drainAt === undefined && HARD_STOP.has(ep.kind)) await this.stop(t, ep, now);
    else if (act && ep.clear && ep.drainAt === undefined) {
      if (this.guard(`drain ${t.rid} of manager ${t.managerId}`, () => (this.d.drain(t.managerId, t.agentId, ep.kind), true))) {
        ep.drainAt = now;
        this.log(t, ep, "auto-stop", now, { action: "drain" });
      }
    } else if (act && ep.drainAt !== undefined && now - ep.drainAt >= DRAIN_GRACE_MS) await this.stop(t, ep, now);
    if (!ep.acted && ep.ownerAt === undefined && ep.stoppedAt === undefined && now - ep.alertAt >= ACT_WINDOW_MS) {
      ep.ownerAt = now;
      await this.owner(t, ep.kind, `${t.title({ kind: ep.kind } as Finding)} · manager did not act`);
      this.log(t, ep, "owner", now, { acted: "none" });
    }
  }

  private async stop(t: WatchTarget, ep: Ep, now: number): Promise<void> {
    try {
      await this.d.stopTask(t.managerId, t.taskId);
      ep.stoppedAt = now;
      this.log(t, ep, "auto-stop", now, { action: "stop" });
    } catch (err) {
      this.d.log(`watchdog: stop of ${t.rid} (task ${t.taskId}) of manager ${t.managerId} failed (retrying next tick): ${msg(err)}`);
    }
  }

  private async owner(t: WatchTarget, kind: WatchKind, title: string): Promise<void> {
    await this.d.notifyOwner(t.managerId, title).catch((err: unknown) => this.d.log(`watchdog: owner notice (${kind}) for manager ${t.managerId} failed: ${msg(err)}`));
  }

  private log(t: WatchTarget, ep: Ep, step: EpisodeLine["step"], now: number, extra: Partial<EpisodeLine> = {}): void {
    this.write({ at: new Date(now).toISOString(), key: t.managerId, agentId: t.agentId, role: t.role, kind: ep.kind, step, tokens: t.tokens, id: ep.id, ...extra });
  }

  private write(line: EpisodeLine): void {
    this.guard(`log episode ${line.id}`, () => this.d.episode(line));
  }

  /** Runs `fn`; a throw is logged with `what` and gives undefined, so one failing step never stops the tick. */
  private guard<T>(what: string, fn: () => T): T | undefined {
    try {
      return fn();
    } catch (err) {
      this.d.log(`watchdog: ${what} failed: ${msg(err)}`);
      return undefined;
    }
  }
}
