import { CliError } from "../cli.error.ts";
import { MANAGERS_BUSY } from "../managers/manager.live.ts";
import { closingChats } from "../server/workspace.chats.closing.ts";
import type { ManagerRecord } from "./host.types.ts";

// The line for a free place: when no more managers may run at once, the owner's message waits here and starts its chat by
// itself. It lives on the records (`rec.line`), so it survives a host restart and goes with a forgotten chat.

export type Waiting = NonNullable<ManagerRecord["line"]>[number];

export interface LineDeps {
  managers: () => ManagerRecord[];
  /** Delivers the chat's first waiting message and takes it out of the line; throws the busy 409 when there is still no place. */
  start: (id: string) => Promise<void>;
  /** A waiting message that can never start: kept where the owner sees it as not sent. */
  failed: (rec: ManagerRecord, turn: Waiting, err: unknown) => void;
  /** The record changed: save it and push it to the pages. */
  changed: (rec: ManagerRecord) => void;
  closing: () => boolean;
}

export const busyError = (max: number) =>
  new CliError(`manager cap reached (${max}) and every manager is busy. Wait for one to finish, or stop one`, 1, "conflict", MANAGERS_BUSY);

export const isBusy = (err: unknown): boolean => err instanceof CliError && err.code === MANAGERS_BUSY;

export class StartLine {
  private running = false;
  private again = false;

  constructor(private readonly d: LineDeps) {}

  /** The chats that want to start, first come first. A chat being archived stands aside while its Undo lasts. */
  waiting(): ManagerRecord[] {
    const closing = new Set(closingChats().map((c) => c.id));
    return this.d.managers().filter((m) => m.line?.length && !closing.has(m.id)).sort((a, b) => a.line![0]!.seq - b.line![0]!.seq);
  }

  join(rec: ManagerRecord, turn: Omit<Waiting, "seq">): void {
    if (rec.line?.some((t) => t.uuid === turn.uuid)) return;
    const seq = 1 + Math.max(0, ...this.d.managers().flatMap((m) => m.line?.map((t) => t.seq) ?? []));
    (rec.line ??= []).push({ ...turn, seq });
    this.d.changed(rec);
    this.renumber();
    this.pump();
  }

  /** Takes `uuid` (all of the chat's messages without one) out of the line; false when it was not there. */
  leave(rec: ManagerRecord, uuid?: string): boolean {
    const kept = uuid ? (rec.line?.filter((t) => t.uuid !== uuid) ?? []) : [];
    if (!rec.line || kept.length === rec.line.length) return false;
    if (kept.length) rec.line = kept;
    else {
      delete rec.line;
      delete rec.waitsBefore;
    }
    this.d.changed(rec);
    this.renumber();
    return true;
  }

  /** Tells each waiting chat how many are before it. */
  renumber(): void {
    this.waiting().forEach((rec, before) => {
      if (rec.waitsBefore === before) return;
      rec.waitsBefore = before;
      this.d.changed(rec);
    });
  }

  /** A place may be free: start the first ones, after whatever is happening now is done. */
  pump(): void {
    if (this.running) {
      this.again = true;
      return;
    }
    if (this.d.closing() || !this.d.managers().some((m) => m.line?.length)) return;
    this.running = true;
    setTimeout(() => void this.run(), 0);
  }

  private async run(): Promise<void> {
    try {
      do {
        this.again = false;
        for (let head = this.waiting()[0]; head && !this.d.closing(); head = this.waiting()[0]) {
          const turn = head.line![0]!;
          try {
            await this.d.start(head.id);
          } catch (err) {
            if (isBusy(err) || this.d.closing()) break;
            this.leave(head, turn.uuid);
            this.d.failed(head, turn, err);
          }
        }
        this.renumber();
      } while (this.again);
    } finally {
      this.running = false;
    }
  }
}
