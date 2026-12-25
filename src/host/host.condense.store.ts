import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assertTestWriteSafe } from "../app.paths.ts";
import type { TurnTail } from "../managers/turn.parts.ts";
import { ensureHostDir, hostDir } from "./host.paths.ts";

// What the host remembers about condensing each chat, in one file (host/condense.json), so a restart in the middle changes nothing: the
// messages that were refused as too long, whole and one by one, how far their repair is, and how often the chat was condensed today.
// A message stays here from its refusal until a turn with it ended, so it can be neither lost, cut nor joined with another.

/** One turn the host sends (again) by itself. */
export interface KeptTurn {
  /** The uuid it was first written under: its stored images are looked up by it. */
  uuid: string;
  /** Every uuid it, or the turns it stands for, was written under: how the page and Telegram know it again. */
  of: string[];
  text: string;
  app: boolean;
  tail?: TurnTail;
  /** How many of its images (the first ones) it carried from messages before it. */
  earlier?: number;
  /** It was written to the child under this uuid and its turn has not ended; unset = it waits here. */
  sent?: string;
  /** The child read it: when that child is gone, crash recovery looks after it like any turn. */
  read?: true;
  /** A turn with it was refused as too long: it stands in the chat already. */
  refused?: true;
}

export interface KeptChat {
  turns: KeptTurn[];
  /** Failed rounds since the last good turn, and the earliest next one (ms). */
  failed: number;
  at: number;
  /** Condensed since the last good turn: "spent" once a message was refused again after it. */
  condensed?: "fresh" | "spent";
  /** Its refused messages came along from the chat before: it holds little but them. */
  moved?: true;
  /** The refusal was not about size. "wait": they go again as they are at `at`; "gone": a connection switch or a resend has them. */
  away?: "wait" | "gone";
  /** Since when the refused message `of` waits for background shells alone: a switch stops them QUIET_MS later. */
  shells?: { of: string; since: number };
  /** A chat that looked small was condensed as its last try: refused once more, or not condensed, the host gives up. */
  lastTry?: true;
  /** The host gave up; the messages go with the next turn. */
  gaveUp?: true;
  /** When it was last condensed, by whomever, until its carry-over was checked. */
  compactAt?: number;
  /** Tokens the chat held after its last turn: a child started again does not know it before its first answer. */
  tokens?: number;
  /** Condensings on `day` (yyyy-mm-dd). */
  day?: string;
  count?: number;
}

export const condensePath = (): string => join(hostDir(), "condense.json");
const empty = (): KeptChat => ({ turns: [], failed: 0, at: 0 });
const idle = (k: KeptChat): boolean => !k.turns.length && !k.failed && !k.condensed && !k.moved && !k.compactAt && !k.count && k.tokens === undefined;

export class CondenseStore {
  private readonly chats: Map<string, KeptChat>;

  constructor(private readonly log: (line: string) => void) {
    this.chats = new Map(Object.entries(this.read()));
  }

  private read(): Record<string, KeptChat> {
    const path = condensePath();
    if (!existsSync(path)) return {};
    try {
      return JSON.parse(readFileSync(path, "utf8")) as Record<string, KeptChat>;
    } catch (err) {
      renameSync(path, `${path}.bad`); // kept aside, never overwritten: it may hold his words
      this.log(`condensing: ${path} is unreadable, set aside as ${path}.bad: ${err instanceof Error ? err.message : String(err)}`);
      return {};
    }
  }

  ids(): string[] {
    return [...this.chats.keys()];
  }
  get(id: string): Readonly<KeptChat> | undefined {
    return this.chats.get(id);
  }
  /** The messages of `id` that wait here. */
  waiting(id: string): KeptTurn[] {
    return (this.chats.get(id)?.turns ?? []).filter((t) => !t.sent);
  }
  bySent(id: string, uuid: string): KeptTurn | undefined {
    return this.chats.get(id)?.turns.find((t) => t.sent === uuid);
  }

  /** Changes the entry of `id` and saves; one left with nothing to say goes. */
  edit(id: string, change: (k: KeptChat) => void): void {
    const k = this.chats.get(id) ?? empty();
    change(k);
    if (idle(k)) {
      if (!this.chats.delete(id)) return;
    } else this.chats.set(id, k);
    this.save();
  }

  /** The waiting messages of `from` belong to `to` from now on, in one write. */
  move(from: string, to: string): void {
    const turns = this.waiting(from);
    const source = this.chats.get(from);
    if (!source || !turns.length) return;
    source.turns = source.turns.filter((t) => t.sent);
    this.edit(to, (k) => {
      k.turns.push(...turns);
      k.moved = true;
    });
  }

  drop(id: string): void {
    if (this.chats.delete(id)) this.save();
  }

  /** A failed write is logged: the memory of this host stays right, only a restart would miss the change. */
  private save(): void {
    const path = condensePath();
    try {
      assertTestWriteSafe(path);
      ensureHostDir();
      writeFileSync(`${path}.tmp`, JSON.stringify(Object.fromEntries(this.chats)), { mode: 0o600 });
      renameSync(`${path}.tmp`, path);
    } catch (err) {
      this.log(`condensing: saving ${path} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
