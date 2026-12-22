import type { Database } from "bun:sqlite";
import { afterEach, beforeAll, beforeEach } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deviceIdOf, generateKeys, importBoxKey, importSignKey } from "../src/peers/peers.crypto.ts";
import type { Envelope, Identity } from "../src/peers/peers.types.ts";
import { makeHello, sealContent, type PeerKeys } from "../src/people/people.crypto.ts";
import { offerKeys, openPeopleDb, peopleDir, saveHello, takePeerKeys, type HelloResult } from "../src/people/people.db.ts";
import { contentToSeal, outQueue, outSealed } from "../src/people/people.out.ts";
import { addOutgoing, chatPage, receiveContent, type Received } from "../src/people/people.store.ts";
import type { Content } from "../src/people/people.types.ts";
import { removeTempDir } from "./test.home.ts";

// Two linked devices for the people chat tests, each with its own temp folder and database, no relay: `a` writes, `b` receives.

export const DAY = 86_400_000, HOUR = 3_600_000, T = 1_800_000_000_000;
export const plenty = () => 100 * 1024 ** 3;

export interface Side { me: Identity; pub: PeerKeys; dir: string; db: Database }
/** Filled anew before each test. */
export const a = {} as Side, b = {} as Side;
/** The id of a third device. */
export const THIRD = "C".repeat(16);
export const id = (s: Side): string => s.pub.deviceId;

const dirs: string[] = [];
export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cm-people-"));
  dirs.push(dir);
  return dir;
}

export async function newParty(): Promise<Pick<Side, "me" | "pub">> {
  const k = await generateKeys();
  const deviceId = await deviceIdOf(k.signPub);
  const me: Identity = { deviceId, name: "x", signPub: k.signPub, boxPub: k.boxPub, hiddenProjects: [], signKey: await importSignKey(k.signPriv), boxKey: await importBoxKey(k.boxPriv) };
  return { me, pub: { deviceId, signPub: k.signPub, boxPub: k.boxPub } };
}

/** Call once per test file. */
export function useTwoDevices(): void {
  beforeAll(async () => { for (const s of [a, b]) Object.assign(s, await newParty()); });
  beforeEach(() => {
    for (const s of [a, b]) {
      s.dir = tempDir();
      s.db = openPeopleDb(s.dir);
    }
  });
  afterEach(() => {
    for (const s of [a, b]) s.db.close();
    dirs.splice(0).forEach(removeTempDir);
  });
}

/** `from` gives its keys to `to`. */
export async function hello(from: Side, to: Side, now = T, receivedAt = now): Promise<HelloResult> {
  return saveHello(to.db, id(from), await makeHello(from.me, to.pub, await offerKeys(from.db, id(to), now)), receivedAt);
}

export const msg = (text: string, over: Partial<Content> = {}): Content => ({ t: "msg", at: T, n: 1, text, ...over });
/** What the sender loop does with one message of `a`: take keys, seal, keep the envelope. */
export async function sealOne(msgId: string, now = T): Promise<Envelope> {
  const keys = takePeerKeys(a.db, id(b), now)!;
  const env = await sealContent(a.me, b.pub, msgId, contentToSeal(a.db, id(b), msgId)!, keys);
  const out = outQueue(a.db, id(b)).find((o) => o.id === msgId);
  if (out) outSealed(a.db, out.seq, env, keys.opk === null);
  return env;
}
export const get = (env: Envelope, now = T): Promise<Received> => receiveContent(b.db, b.me, a.pub, env, now, { dir: b.dir, free: plenty });
export const write = (text: string, over: object = {}): string => addOutgoing(a.db, id(b), { text, ...over }, T);
export const texts = (s: Side, other: Side): string[] => chatPage(s.db, id(other)).messages.map((m) => m.text);

/** Every byte in the chat's folder except the files: what was deleted must be in none of it. */
export const onDisk = (s: Side): string =>
  readdirSync(peopleDir(s.dir)).filter((f) => f !== "files").map((f) => readFileSync(join(peopleDir(s.dir), f)).toString("latin1")).join("\n");

/** The code (or message) of what `fn` throws, else "ok". */
export function codeOf(fn: () => unknown): string {
  try {
    fn();
    return "ok";
  } catch (err) {
    return (err as { code?: string }).code ?? (err as Error).message;
  }
}
