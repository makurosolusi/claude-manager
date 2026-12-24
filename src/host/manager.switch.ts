import { CliError } from "../cli.error.ts";
import { DEFAULT_DIVISION_ID, DIVISION_MANAGER_SUFFIX } from "../config/config.divisions.ts";
import type { Config } from "../config/config.store.ts";
import { defaultRoster } from "../divisions/divisions.service.ts";
import { allRoles } from "../roles/roles.registry.ts";
import { chatArgv } from "./chat.argv.ts";
import type { UiEvent } from "./chat.events.ts";
import type { ManagerRecord, ManagerStatus } from "./host.types.ts";
import { DEFAULT_AGENT, resolveStartAgent } from "./manager.spawn.ts";
import { RegistryWorkers } from "./manager.workers.ts";

// Switch division on the fly (PLAN/spike.switch.md): the same session resumed under another `<division>-manager` agent.

/** The division a switch goes to: its id, the agent it runs as, its display name and roster. */
export interface SwitchTarget {
  division: string;
  agent: string;
  label: string;
  roster: string[];
}

/** Roster names shown in the switch note before "…". */
const NOTE_NAMES = 6;

/**
 * Resolves what the owner typed ("backend", "backend-manager", "Backend"; "default" or "manager" = Default) to a
 * division. 404 naming every known id when nothing matches.
 */
export function switchTarget(config: Config, name: string): SwitchTarget {
  const typed = name.trim().toLowerCase();
  const bare = typed.endsWith(DIVISION_MANAGER_SUFFIX) ? typed.slice(0, -DIVISION_MANAGER_SUFFIX.length) : typed;
  const list = config.divisions?.list ?? [];
  const hit = list.find((d) => d.id === bare || d.name.toLowerCase() === typed);
  if (!hit && bare !== DEFAULT_DIVISION_ID && typed !== DEFAULT_AGENT) {
    throw new CliError(`unknown division "${name.trim()}". Divisions: ${[DEFAULT_DIVISION_ID, ...list.map((d) => d.id)].join(", ")}`, 1, "not_found");
  }
  const division = hit?.id ?? DEFAULT_DIVISION_ID;
  const agent = resolveStartAgent(config, { division, cwd: "/" }) ?? DEFAULT_AGENT;
  // Default's team is its stored roster; a disabled role keeps its place there but does not run.
  const disabled = new Set(allRoles(config).filter((r) => r.disabled).map((r) => r.name));
  const roster = hit?.roster ?? defaultRoster(config).filter((n) => !disabled.has(n));
  return { division, agent, label: hit?.name ?? "Default", roster };
}

/** "Switched to Backend (5 agents): architect, coder, …". */
export function switchNote(t: SwitchTarget): string {
  const names = t.roster.slice(0, NOTE_NAMES).join(", ") + (t.roster.length > NOTE_NAMES ? ", …" : "");
  return `Switched to ${t.label} (${t.roster.length} agent${t.roster.length === 1 ? "" : "s"})${names ? `: ${names}` : ""}`;
}

/** `switchAgent` outcome: done now, waiting for the turn to end, or already that agent. */
export type SwitchOutcome = "switched" | "scheduled" | "unchanged";

interface PendingSwitch {
  agent: string;
  note: string;
  by: string;
}

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * The registry layer for switching a manager's main agent. Never mid-turn: while a turn, approval, tool call or busy
 * worker runs, the switch waits; the first status change that finds the child quiet (or gone) applies it.
 */
export abstract class RegistrySwitch extends RegistryWorkers {
  private readonly pendingSwitch = new Map<string, PendingSwitch>();

  /**
   * Restarts the manager as `agent` on the same session (`--resume <id> --agent <agent>`) once its child is quiet,
   * updates the record and leaves `note` in the chat. A suspended manager only changes its record. 400 bad agent, 404.
   */
  async switchAgent(id: string, agent: string, note: string, by: string): Promise<{ manager: ManagerRecord; outcome: SwitchOutcome }> {
    this.get(id);
    chatArgv({ id, mode: "resume", agent }); // 400 on a bad agent name before anything changes
    return this.locks.withWriter(id, async () => {
      const r = this.get(id);
      if (r.agent === agent) {
        this.pendingSwitch.delete(id);
        return { manager: { ...r }, outcome: "unchanged" as const };
      }
      this.pendingSwitch.set(id, { agent, note, by });
      if (this.hasChild(id) && !this.quietChild(id)) {
        this.log(`manager ${id}: switch to ${agent} after this turn (by ${by})`);
        return { manager: { ...r }, outcome: "scheduled" as const };
      }
      await this.applySwitch(r);
      return { manager: { ...r }, outcome: "switched" as const };
    });
  }

  /** Every status change (turn end, approval answered, child exit) re-checks a pending switch. */
  protected override setStatus(rec: ManagerRecord, status: ManagerStatus, force = false): void {
    super.setStatus(rec, status, force);
    if (this.pendingSwitch.has(rec.id) && (!this.hasChild(rec.id) || this.quietChild(rec.id))) this.runPending(rec.id);
  }

  private hasChild(id: string): boolean {
    return this.live.has(id) || this.terms.has(id);
  }

  /** Applies a pending switch under the lock if the child is still quiet (a send that got the lock first keeps it pending). */
  private runPending(id: string): void {
    void this.locks.withWriter(id, async () => {
      if (!this.pendingSwitch.has(id) || !this.state.managers.some((m) => m.id === id)) return;
      if (this.hasChild(id) && !this.quietChild(id)) return;
      await this.applySwitch(this.get(id));
    }).catch((err: unknown) => this.log(`manager ${id}: switching agent failed: ${msg(err)}`));
  }

  /** Call under the writer lock with the child quiet: stop, change the agent, start again on the same session. */
  private async applySwitch(r: ManagerRecord): Promise<void> {
    const p = this.pendingSwitch.get(r.id);
    if (!p) return;
    this.pendingSwitch.delete(r.id);
    const wasLive = this.hasChild(r.id);
    await this.stopLocked(r.id, "restart");
    r.agent = p.agent;
    this.persist();
    this.log(`manager ${r.id}: agent ${p.agent} (by ${p.by})`);
    // Stamped like a CLI event: the page tells the ring's copy from a new note by it.
    const ev: UiEvent = Object.assign({ type: "system" as const, kind: "switched" as const, text: p.note }, { at: this.now().getTime() });
    if (!wasLive) {
      this.setStatus(r, r.status, true); // pushes the record with its new agent
      this.d.onEvent({ type: "ev", managerId: r.id, ev });
      return;
    }
    const release = await this.reserve();
    try {
      const [launch, mod] = [this.hasTranscript(r) ? "resume" : "new", await this.modFor(r.id)] as const;
      if (r.mode === "terminal") this.spawnTerminal(r, launch, mod);
      else this.spawn(r, launch, mod).child.ring.push(ev); // late subscribers see it until the next turn starts
    } finally {
      release();
    }
    this.d.onEvent({ type: "ev", managerId: r.id, ev });
  }
}
