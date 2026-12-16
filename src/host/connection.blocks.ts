import type { ConnEntry } from "../claude/connections.types.ts";
import { AUTH_OK_BEFORE_MARK } from "./connection.failure.ts";
import type { ConnectionsPort } from "./connections.port.ts";

// A chat refused (401/403) on an entry whose own check still goes through has no access to that chat's model there: the
// check pings the default model. That is no mark on the entry (other chats and models still work on it, and a recheck
// ping would clear a mark at once, so the chat would loop); it is a block of this chat on this entry, token and model.
// It holds until the token changes, the owner's Test of the entry goes through, or a turn of this chat goes through on it.

const key = (port: ConnectionsPort, entry: ConnEntry, model: string | undefined) => `${entry.id}|${port.fp(entry) ?? ""}|${model ?? ""}`;

export class ModelBlocks {
  /** Refusals with an ok check per `chat|key`, until the block. */
  private readonly counts = new Map<string, number>();
  /** Blocked keys per chat. */
  private readonly blocks = new Map<string, Set<string>>();

  constructor(private readonly port: ConnectionsPort) {}

  /** One more refusal of chat `id` on `entry` with an ok check: true once the chat is blocked there (AUTH_OK_BEFORE_MARK). */
  refused(id: string, entry: ConnEntry, model: string | undefined): boolean {
    const k = key(this.port, entry, model);
    if (this.blocks.get(id)?.has(k)) return true;
    const n = (this.counts.get(`${id}|${k}`) ?? 0) + 1;
    if (n < AUTH_OK_BEFORE_MARK) return (this.counts.set(`${id}|${k}`, n), false);
    this.counts.delete(`${id}|${k}`);
    this.blocks.set(id, new Set([...(this.blocks.get(id) ?? []), k]));
    return true;
  }

  /** Entry ids chat `id` may not use now; a block for a replaced token or another model no longer counts. */
  avoid(id: string, model: string | undefined): string[] {
    const keys = this.blocks.get(id);
    return keys ? this.port.list().entries.filter((e) => keys.has(key(this.port, e, model))).map((e) => e.id) : [];
  }

  /** A turn of chat `id` went through on `entry`: its count and block there go. */
  ok(id: string, entry: ConnEntry, model: string | undefined): void {
    const k = key(this.port, entry, model);
    this.counts.delete(`${id}|${k}`);
    this.blocks.get(id)?.delete(k);
  }

  /** The owner's Test of `entryId` went through: every chat's block there goes. */
  cleared(entryId: string): void {
    for (const keys of this.blocks.values()) for (const k of keys) if (k.startsWith(`${entryId}|`)) keys.delete(k);
  }
}
