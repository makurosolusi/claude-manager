import type { Database } from "bun:sqlite";
import { afterEach } from "bun:test";
import { listContacts } from "../src/peers/peers.contacts.ts";
import { ensureIdentity } from "../src/peers/peers.identity.ts";
import { pollOnce } from "../src/peers/peers.inbox.ts";
import { createInvite, joinLink } from "../src/peers/peers.invite.ts";
import { openPeopleDb } from "../src/people/people.db.ts";
import { createPeople, type People, type PeopleChange } from "../src/people/people.host.ts";
import { addOutgoing, chatPage, chatSummary, type ChatContact } from "../src/people/people.store.ts";
import type { MessageView } from "../src/people/people.types.ts";
import { cleanDirs, makeDevice, startRelay, type Device, type Relay } from "./peers.link.helpers.ts";

// Two devices with their own temp app dirs, linked over the repo's own relay on a free local port. Rounds and inbox reads are called
// by the test, and the chat's clock can be set ahead (`skew`); the relay always sees the real time.

export interface Person extends Device {
  id: string;
  people: People;
  /** The chat database, for looking and for what the dashboard server does. */
  chat: Database;
  log: string[];
  changes: PeopleChange[];
  skew: number;
  /** Set to change what the relay answers. */
  fetch: typeof fetch;
  /** A new host process: nothing of the old one's memory is left. */
  restart(): void;
  now(): number;
}

const dirs: string[] = [], closers: (() => void)[] = [];
/** Call once per test file. */
export function useRelay(): void {
  afterEach(() => {
    for (const c of closers.splice(0)) c();
    cleanDirs(dirs);
  });
}
export function relay(): Relay {
  const r = startRelay();
  closers.push(r.close);
  return r;
}

export async function person(name: string, url: string): Promise<Person> {
  const log: string[] = [];
  const d = await makeDevice(name, url, dirs, (l) => log.push(l));
  const p = { ...d, id: (await ensureIdentity(d.dir)).deviceId, log, changes: [], skew: 0, fetch, chat: openPeopleDb(d.dir), now: () => Date.now() + p.skew } as unknown as Person;
  p.restart = () => {
    p.people = createPeople({ ...d.ctx, now: p.now, onChange: (c) => p.changes.push(c), free: () => 100 * 1024 ** 3, fetch: ((...a: Parameters<typeof fetch>) => p.fetch(...a)) as typeof fetch });
  };
  p.restart();
  closers.push(() => { p.chat.close(); d.db.close(); });
  return p;
}

/** `a` invites, `b` joins; `accept` false leaves `b` pending at `a`, as versions up to 3.31.1 did. */
export async function linkedPair(r: Relay, accept = true): Promise<[Person, Person]> {
  const [a, b] = [await person("alpha", r.url), await person("beta", r.url)];
  const { link } = await createInvite(a.ctx, a.db);
  await joinLink(b.ctx, b.db, link);
  await pollOnce(a.ctx, a.db);
  if (!accept) a.db.query("UPDATE contacts SET state = 'pending' WHERE device_id = ?").run(b.id);
  return [a, b];
}

/** Reads everything the relay holds for `p`; returns how many envelopes came. `people` null: a claude-manager without this chat. */
export async function read(p: Person, people: People | null = p.people): Promise<number> {
  let n = 0;
  for (;;) {
    const { received } = await pollOnce({ ...p.ctx, ...(people ? { people } : {}) }, p.db);
    if (received === 0) return people?.polled(), n;
    n += received;
  }
}

/** Lets both send and read until nothing is on its way any more. */
export async function talk(a: Person, b: Person, times = 60): Promise<void> {
  for (let i = 0; i < times; i++) {
    await a.people.round();
    await b.people.round();
    if ((await read(a)) + (await read(b)) === 0) return;
  }
  throw new Error("the two devices never got quiet");
}
export async function chatting(r: Relay): Promise<[Person, Person]> {
  const pair = await linkedPair(r);
  await talk(...pair);
  return pair;
}

export const say = (from: Person, to: Person, text: string, file?: string): string => addOutgoing(from.chat, to.id, { text, ...(file ? { file } : {}) }, from.now());
export const messages = (at: Person, other: Person): MessageView[] => chatPage(at.chat, other.id).messages;
export const texts = (at: Person, other: Person): string[] => messages(at, other).map((m) => m.text);
export const stateOf = (at: Person, other: Person, id: string) => messages(at, other).find((m) => m.id === id)?.state;
export const chatContactOf = (at: Person, other: Person): ChatContact => {
  const c = listContacts(at.db).find((x) => x.deviceId === other.id)!;
  return { device: c.deviceId, name: c.name, link: "linked", online: true, lastSeen: c.lastSeen };
};
export const ready = (at: Person, other: Person) => chatSummary(at.chat, chatContactOf(at, other)).ready;
/** The contact was seen by the relay just now (the host reads that every 10 minutes). */
export const seen = (at: Person, other: Person): void => void at.db.query("UPDATE contacts SET last_seen = ? WHERE device_id = ?").run(at.now(), other.id);
/** Rows the managers' side keeps: nothing of this chat may ever add one. The hosts' own question and answer about their managers (peers.directory.sync.ts) are not counted. */
export const managerRows = (p: Person): number =>
  ["messages WHERE json_extract(body, '$.k') NOT IN ('dir', 'dir?')", "work WHERE kind != 'dir'", "threads", "review", "audit"].reduce((n, t) => n + (p.db.query(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n, 0);
