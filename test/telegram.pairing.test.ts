import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { openTelegramDb } from "../src/telegram/telegram.db.ts";
import { createCallbacks } from "../src/telegram/telegram.callbacks.ts";
import { createStore } from "../src/telegram/telegram.store.ts";
import { createPairing, PAIR_MAX_TRIES, PAIR_TTL_MS, type PairingService } from "../src/telegram/telegram.pairing.ts";
import type { TgMessage, TgUser } from "../src/telegram/telegram.types.ts";
import { removeTempDir } from "./test.home.ts";

// Pairing (H3): a one-time code only makes a candidate; the owner's dashboard confirmation binds it.

const T0 = 1_800_000_000_000; // test-only clock start
const ALICE: TgUser = { id: 1001, is_bot: false, first_name: "Alice", last_name: "Doe", username: "alice" };
const MALLORY: TgUser = { id: 666, is_bot: false, first_name: "Mallory" };

let dir: string;
let db: Database;
let clock: number;
let pairing: PairingService;
let chats: [number, string][];
let os: string[];

const msg = (from: TgUser, text: string, chat: TgMessage["chat"] = { id: from.id, type: "private" }): TgMessage => ({ message_id: 1, from, chat, date: 0, text });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tg-pair-"));
  db = openTelegramDb(join(dir, "telegram.db"));
  clock = T0;
  chats = [];
  os = [];
  pairing = createPairing({ db, now: () => clock, notify: { chat: async (id, text) => void chats.push([id, text]), os: (t, b) => void os.push(`${t}: ${b}`) } });
});
afterEach(() => {
  db.close();
  removeTempDir(dir);
});

describe("codes", () => {
  test("a 24-char base64url code, valid 15 minutes, with a t.me deep link", () => {
    const offer = pairing.open("my_bot");
    expect(offer.code).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(offer.link).toBe(`https://t.me/my_bot?start=${offer.code}`);
    expect(offer.expiresAt).toBe(T0 + PAIR_TTL_MS);
    expect(pairing.offer()).toEqual(offer);
    expect(pairing.open("my_bot").code).not.toBe(offer.code); // a new offer replaces the old one
  });

  test("the right code makes a pending candidate, never a binding", () => {
    const { code } = pairing.open("my_bot");
    const c = pairing.claim(msg(ALICE, `/start ${code}`));
    expect(c).toEqual({ userId: ALICE.id, chatId: ALICE.id, name: "Alice Doe", username: "alice", at: T0 });
    expect(pairing.candidate()).toEqual(c);
    expect(pairing.owner()).toBeNull();
    expect(pairing.isOwner(ALICE, { id: ALICE.id, type: "private" })).toBe(false);
    expect(chats).toEqual([]); // nothing is said in Telegram before the owner confirms
  });

  test("/pair <code> works too; the code is single use", () => {
    const { code } = pairing.open("my_bot");
    expect(pairing.claim(msg(ALICE, `/pair ${code}`))?.userId).toBe(ALICE.id);
    expect(pairing.claim(msg(MALLORY, `/start ${code}`))).toBeNull();
    expect(pairing.candidate()?.userId).toBe(ALICE.id);
  });

  test("group chats, bots, forwarded-from-elsewhere chats and a bare /start are ignored", () => {
    const { code } = pairing.open("my_bot");
    expect(pairing.claim(msg(ALICE, `/start ${code}`, { id: -5, type: "group" }))).toBeNull();
    expect(pairing.claim(msg({ ...ALICE, is_bot: true }, `/start ${code}`))).toBeNull();
    expect(pairing.claim(msg(ALICE, `/start ${code}`, { id: 42, type: "private" }))).toBeNull();
    expect(pairing.claim(msg(ALICE, "/start"))).toBeNull();
    expect(pairing.claim(msg(ALICE, code))).toBeNull();
    expect(pairing.candidate()).toBeNull();
  });

  test(`after ${PAIR_MAX_TRIES} wrong codes a sender is ignored until the offer expires; others are not`, () => {
    const { code } = pairing.open("my_bot");
    for (let i = 0; i < PAIR_MAX_TRIES; i++) expect(pairing.claim(msg(MALLORY, `/start wrong${i}`))).toBeNull();
    expect(pairing.claim(msg(MALLORY, `/start ${code}`))).toBeNull(); // even the right code now
    expect(pairing.claim(msg(ALICE, `/start ${code}`))?.userId).toBe(ALICE.id);
  });

  test("an expired code claims nothing and the offer is gone", () => {
    const { code } = pairing.open("my_bot");
    clock = T0 + PAIR_TTL_MS;
    expect(pairing.claim(msg(ALICE, `/start ${code}`))).toBeNull();
    expect(pairing.offer()).toBeNull();
  });

  test("a new offer clears the tries", () => {
    pairing.open("my_bot");
    for (let i = 0; i < PAIR_MAX_TRIES; i++) pairing.claim(msg(MALLORY, `/start wrong${i}`));
    const { code } = pairing.open("my_bot");
    expect(pairing.claim(msg(MALLORY, `/start ${code}`))?.userId).toBe(MALLORY.id);
  });
});

describe("confirm, change and unpair", () => {
  const pairAs = (u: TgUser) => {
    const { code } = pairing.open("my_bot");
    pairing.claim(msg(u, `/start ${code}`));
    return pairing.confirm();
  };

  test("confirm with no candidate is a not_found CliError", () => {
    pairing.open("my_bot");
    expect(() => pairing.confirm()).toThrow(CliError);
    try {
      pairing.confirm();
    } catch (err) {
      expect((err as CliError).reason).toBe("not_found");
    }
  });

  test("confirm binds the candidate, closes the offer, greets the chat and raises an OS notice", () => {
    const owner = pairAs(ALICE);
    expect(owner).toEqual({ userId: ALICE.id, chatId: ALICE.id, name: "Alice Doe", username: "alice", pairedAt: T0 });
    expect(pairing.owner()).toEqual(owner);
    expect(pairing.offer()).toBeNull();
    expect(pairing.isOwner(ALICE, { id: ALICE.id, type: "private" })).toBe(true);
    expect(pairing.isOwner(ALICE, { id: -5, type: "group" })).toBe(false);
    expect(pairing.isOwner(MALLORY, { id: ALICE.id, type: "private" })).toBe(false);
    expect(pairing.isOwner(undefined, { id: ALICE.id, type: "private" })).toBe(false);
    expect(chats.map(([id]) => id)).toEqual([ALICE.id]);
    expect(os.join("\n")).toContain("Alice Doe (@alice)");
  });

  test("the owner's own /start does not open a new candidate", () => {
    pairAs(ALICE);
    const { code } = pairing.open("my_bot");
    expect(pairing.claim(msg(ALICE, `/start ${code}`))).toBeNull();
  });

  test("pairing someone else tells the previously paired chat", async () => {
    pairAs(ALICE);
    chats = [];
    pairAs(MALLORY);
    await Bun.sleep(0);
    expect(chats.find(([id]) => id === ALICE.id)?.[1]).toContain("no longer paired");
    expect(pairing.owner()?.userId).toBe(MALLORY.id);
  });

  test("unpair clears the owner, tells the old chat and raises an OS notice", async () => {
    pairAs(ALICE);
    chats = [];
    os = [];
    expect(pairing.unpair()?.userId).toBe(ALICE.id);
    expect(pairing.owner()).toBeNull();
    expect(chats).toEqual([[ALICE.id, expect.stringContaining("unpaired")]]);
    expect(os[0]).toContain("unpaired");
    expect(pairing.unpair()).toBeNull();
  });

  test("unpair, reset and pairing someone else drop the old owner's queued messages and open buttons", () => {
    const store = createStore({ db, now: () => clock });
    const cb = createCallbacks({ db, now: () => clock });
    const queue = () => {
      store.enqueue({ kind: "done", text: "reply meant for the old owner", urgent: false }, clock);
      cb.issue("approval.allow", "ap-1", 60_000);
    };
    const left = () => [store.size(), (db.query("SELECT count(*) AS n FROM tg_callbacks").get() as { n: number }).n];
    pairAs(ALICE);
    queue();
    pairing.open("my_bot"); // a new code alone keeps them
    expect(left()).toEqual([1, 1]);
    pairAs(MALLORY);
    expect(left()).toEqual([0, 0]);
    queue();
    pairing.unpair();
    expect(left()).toEqual([0, 0]);
    pairAs(ALICE);
    queue();
    pairing.reset();
    expect(left()).toEqual([0, 0]);
  });

  test("a failed notice to the old chat becomes an OS notification, never a silent loss", async () => {
    const failing = createPairing({ db, now: () => clock, notify: { chat: async () => { throw new Error("chat not found"); }, os: (t, b) => void os.push(`${t}: ${b}`) } });
    const { code } = failing.open("my_bot");
    failing.claim(msg(ALICE, `/start ${code}`));
    failing.confirm();
    os = [];
    failing.unpair();
    await Bun.sleep(0);
    expect(os.some((l) => l.includes("Could not tell") && l.includes("chat not found"))).toBe(true);
  });
});
