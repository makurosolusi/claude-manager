import { CliError } from "../cli.error.ts";
import { imageBlocks } from "./chat.attachments.ts";
import type { ManagerRecord } from "./host.types.ts";
import type { QueuedTurn } from "./host.verbs.types.ts";
import { RegistryDelivery } from "./manager.delivery.ts";
import { checkMessage } from "./manager.spawn.ts";

/** Most owner messages held per manager; the dashboard shows each one, so a runaway client stops here with a 409. */
export const QUEUE_MAX = 20;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Owner messages sent while a chat turn runs. Claude Code would queue them itself, but a message already in its stdin
 * cannot be edited or cancelled, so the host keeps them in `rec.queue` and writes each one when the turn ends.
 */
export abstract class RegistryQueue extends RegistryDelivery {
  /** Flushes run one after another, so a message sent meanwhile never overtakes a held one. */
  private flushing: Promise<void> = Promise.resolve();

  /** True while a chat turn is open: an owner message would wait. */
  holdsTurn(id: string): boolean {
    return this.get(id).mode === "chat" && !!this.live.get(id)?.turnOpen;
  }

  /**
   * An owner message: held while a turn runs (`now` also interrupts it, and the message goes first), otherwise
   * delivered after whatever is already held. Workers are never touched.
   */
  async sendOwner(id: string, text: string, uuid: string, by: string, imageIds: readonly string[] = [], now = false): Promise<"sent" | "queued"> {
    const rec = this.get(id);
    checkMessage(text, `message ${uuid}`);
    if (!this.holdsTurn(id)) {
      await this.flush(id);
      await this.write(id, text, uuid, imageIds);
      return "sent";
    }
    const held = rec.queue ?? [];
    if (held.length >= QUEUE_MAX) throw new CliError(`${held.length} messages already wait for manager ${id}; cancel one or wait for the turn to end`, 1, "conflict");
    const item: QueuedTurn = { uuid, text, by, at: this.now().toISOString(), ...(imageIds.length ? { imageIds: [...imageIds] } : {}) };
    this.setQueue(rec, now ? [item, ...held] : [...held, item]);
    if (now) {
      await this.live.get(id)?.child.interrupt();
      if (!this.holdsTurn(id)) await this.flush(id); // the turn had already ended: no turn_end is coming
    }
    return "queued";
  }

  /** Replaces the text of a held message (`text`), or drops it (`text` null). 409 when it is no longer held. */
  changeQueued(id: string, uuid: string, text: string | null): QueuedTurn[] {
    const rec = this.get(id);
    const held = rec.queue ?? [];
    if (!held.some((q) => q.uuid === uuid)) throw new CliError(`message ${uuid} is not queued for manager ${id}; it may already be delivered`, 1, "conflict");
    if (text !== null) checkMessage(text, `message ${uuid}`);
    this.setQueue(rec, text === null ? held.filter((q) => q.uuid !== uuid) : held.map((q) => (q.uuid === uuid ? { ...q, text } : q)));
    return rec.queue ?? [];
  }

  protected override onTurnEnd(rec: ManagerRecord): void {
    if (rec.queue?.length) void this.flush(rec.id).catch((err: unknown) => this.log(`manager ${rec.id}: sending the queued messages failed: ${msg(err)}`));
  }

  private flush(id: string): Promise<void> {
    return (this.flushing = this.flushing.catch(() => undefined).then(() => this.flushNow(id)));
  }

  /** One owner turn to the child (restoring and resuming it first); a terminal manager never holds a turn, so it takes none here. */
  private async write(id: string, text: string, uuid: string, imageIds: readonly string[]): Promise<void> {
    if (imageIds.length && this.get(id).mode === "terminal") throw new CliError(`manager ${id} runs in a terminal; images need a chat manager`, 1, "invalid");
    await this.deliver(id, uuid, text, "owner", imageIds.length ? await imageBlocks(imageIds) : undefined);
  }

  /** Writes the held messages in order; one that fails to send goes back to the front and the error surfaces. */
  private async flushNow(id: string): Promise<void> {
    const rec = this.get(id);
    while (rec.queue?.length) {
      const [item, ...rest] = rec.queue;
      this.setQueue(rec, rest);
      try {
        this.d.recordOrder?.(rec, item!.text, item!.by);
        await this.write(id, item!.text, item!.uuid, item!.imageIds ?? []);
      } catch (err) {
        this.setQueue(rec, [item!, ...(rec.queue ?? [])]);
        throw new Error(`queued message ${item!.uuid} for manager ${id} not delivered: ${msg(err)}`, { cause: err });
      }
    }
  }

  /** Stores the queue (unset when empty), saves it and sends the record so every client sees it. */
  private setQueue(rec: ManagerRecord, queue: QueuedTurn[]): void {
    if (queue.length) rec.queue = queue;
    else delete rec.queue;
    this.persist();
    this.setStatus(rec, rec.status, true);
  }
}
