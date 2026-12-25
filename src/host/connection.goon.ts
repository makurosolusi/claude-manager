import type { FailoverRegistry } from "./connection.types.ts";
import type { ResumeTimers } from "./crash.resume.ts";
import type { ManagerRecord, TurnError } from "./host.types.ts";
import { GOES_ON, WENT_ON_ONCE } from "./turn.error.classify.ts";

// A turn that broke off after a tool already ran is never sent again (double work). The manager gets one app note instead
// and checks its own work. The note waits in the record, so whatever sends next takes it along exactly once: the failover's
// resume, the owner's next message, or the send below after a short wait. It also survives a host restart there.

/** The note for the manager; hidden on the chat page (chat.system.ts `isForManager`). */
export const BROKE_OFF = "[claude-manager] Your last turn broke off after some work was done (app reminder, not an owner order). Check what is already done, do not do it twice, and go on; answer the owner's last message if it has no answer yet.";

/** The owner's Stop: a note still waiting is taken out, so it never goes along with a later message. */
export function dropBrokeOff(rec: Pick<ManagerRecord, "note">): void {
  if (!rec.note?.includes(BROKE_OFF)) return;
  const rest = rec.note.split("\n\n").filter((part) => part !== BROKE_OFF).join("\n\n");
  if (rest) rec.note = rest;
  else delete rec.note;
}

export interface GoOnDeps {
  registry: Pick<FailoverRegistry, "list" | "noteTurn" | "recordExit" | "sendNote">;
  timers: ResumeTimers;
  delayMs: number;
  /** The failover is moving or parking this chat: its resume sends the note. */
  moving: (id: string) => boolean;
  /** The failover takes the note over (a pause left no connection to start the chat on): true when it did. */
  hold: (id: string) => boolean;
  log: (line: string) => void;
}

type Turn = Parameters<FailoverRegistry["noteTurn"]>[1];

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const saidBefore = (e: TurnError | undefined) => !!e && (e.message.includes(GOES_ON) || e.message.includes(WENT_ON_ONCE));
/** A chat the owner stopped or a budget cut is left alone; one a host restart or a pause put to sleep is not. */
const reachable = (rec: ManagerRecord) => rec.mode === "chat" && (rec.pid !== null || rec.exit?.reason === "host-stop" || rec.exit?.reason === "host-restart" || rec.exit?.reason === "reaped");

export class GoOn {
  /** Chats that got their note and had no good turn since. */
  private readonly noted = new Set<string>();
  private readonly waits = new Map<string, unknown>();

  constructor(private readonly d: GoOnDeps) {}

  /** `registry.noteTurn`, plus the note for a turn the classifier says the app goes on from. */
  noteTurn(id: string, r: Turn): void {
    if (r.ok) {
      this.noted.delete(id);
      return this.d.registry.noteTurn(id, r);
    }
    if (!r.error.message.includes(GOES_ON)) return this.d.registry.noteTurn(id, r);
    const rec = this.d.registry.list().find((m) => m.id === id);
    if (this.noted.has(id) || (rec?.lastTurnOk === false && saidBefore(rec.lastError))) {
      return this.d.registry.noteTurn(id, { ok: false, error: { ...r.error, message: r.error.message.replace(GOES_ON, WENT_ON_ONCE), next: "owner" } });
    }
    this.d.registry.noteTurn(id, r);
    if (!rec || rec.mode !== "chat") return;
    this.noted.add(id);
    this.d.registry.recordExit(id, { exit: rec.exit, note: BROKE_OFF });
    this.schedule(id);
  }

  /** Host start: a note a previous run did not get to send. */
  boot(): void {
    for (const m of this.d.registry.list()) if (m.note?.includes(BROKE_OFF)) this.schedule(m.id);
  }

  dispose(): void {
    for (const h of this.waits.values()) this.d.timers.clear(h);
    this.waits.clear();
  }

  private schedule(id: string): void {
    if (this.waits.has(id)) return;
    this.waits.set(id, this.d.timers.set(() => void this.send(id), this.d.delayMs));
  }

  private async send(id: string): Promise<void> {
    this.waits.delete(id);
    try {
      const rec = this.d.registry.list().find((m) => m.id === id);
      if (!rec?.note?.includes(BROKE_OFF) || this.d.moving(id) || !reachable(rec) || this.d.hold(id)) return;
      await this.d.registry.sendNote(id, crypto.randomUUID());
      this.d.log(`manager ${id}: told it to check its work and go on after a broken turn`);
    } catch (err) {
      this.d.log(`manager ${id}: sending the note after a broken turn failed: ${msg(err)}`);
    }
  }
}
