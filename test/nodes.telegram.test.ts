import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { NODES_SCHEMA_VERSION, nodesDir, openNodesDb } from "../src/nodes/nodes.db.ts";
import { appendReport, readSince, recordSeen } from "../src/nodes/nodes.outbox.ts";
import { checkNodeLink, telegramEscalateTick, TG_ROWS_PER_TICK } from "../src/nodes/nodes.telegram.ts";
import { createTgApi } from "../src/telegram/telegram.api.ts";
import type { NodeTgLink } from "../src/telegram/telegram.types.ts";
import { startFakeTelegram, fakeError, type FakeTelegram } from "./telegram.fake.ts";
import { writeRole } from "./nodes.test.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const MIN = 60_000;
const T0 = 10_000_000;
const CHAT = 4242; // test-only
let fake: FakeTelegram;
let db: Database;
let clock: number;
let logs: string[];
let link: NodeTgLink | null;

beforeEach(() => {
  fake = startFakeTelegram();
  db = openNodesDb();
  clock = T0;
  logs = [];
  writeRole("box");
  link = { v: 1, token: fake.token, chatId: CHAT, ownerUserId: 77, botId: fake.bot.id, botUsername: fake.bot.username, laptop: "lap", linkedAt: 1 };
});
afterEach(async () => {
  db.close();
  await fake.stop();
});

const add = (kind: string, title: string, at = T0) => appendReport(db, { kind, title }, at);
const tick = (o: { min?: number | null; secrets?: string[] } = {}) => telegramEscalateTick({
  db, settings: { escalateAfterMin: o.min === undefined ? 30 : o.min }, nodeName: "box", now: () => clock, log: (l) => logs.push(l),
  readLink: async () => link, apiFor: (t) => createTgApi(t, fake.url), secrets: async () => o.secrets ?? [],
});
const sent = () => fake.callsTo("sendMessage");
const marked = () => db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM outbox WHERE tgSentAt IS NOT NULL").get()!.n;

describe("the node's send-only Telegram step", () => {
  test("silent while the laptop is seen", async () => {
    add("blocker", "stuck");
    clock += 60 * MIN;
    recordSeen(db, "p1", 0, clock - 5 * MIN);
    await tick();
    expect(fake.calls).toHaveLength(0);
    expect(marked()).toBe(0);
  });

  test("laptop unseen: one sendMessage to the owner's chat, then nothing more", async () => {
    add("blocker", "first", T0);
    add("approval", "second", T0 + 1);
    add("progress", "not this kind", T0 + 2);
    clock += 31 * MIN;
    await tick();
    expect(sent()).toHaveLength(1);
    const p = sent()[0]!.params;
    expect(p.chat_id).toBe(CHAT);
    expect(p.text).toContain("[node box, unverified]");
    expect(p.text).toContain("• [blocker] first");
    expect(p.text).toContain("• [approval] second");
    expect(p.text).not.toContain("not this kind");
    expect(marked()).toBe(2);
    await tick();
    expect(sent()).toHaveLength(1);
  });

  test("only sendMessage is called: no getUpdates, nothing inbound", async () => {
    add("alert", "disk full");
    clock += 31 * MIN;
    await tick();
    expect(fake.calls.map((c) => c.method)).toEqual(["sendMessage"]);
  });

  test("waits until the report is older than escalateAfterMin, and is off when that is null", async () => {
    add("blocker", "stuck");
    clock += 29 * MIN;
    await tick();
    clock += 999 * MIN;
    await tick({ min: null });
    expect(fake.calls).toHaveLength(0);
  });

  test("acked reports are skipped; no link means no call", async () => {
    add("blocker", "acked");
    recordSeen(db, "p1", 1, T0 - 100 * MIN, false);
    clock += 31 * MIN;
    await tick();
    expect(fake.calls).toHaveLength(0);
    add("blocker", "fresh", T0);
    link = null;
    await tick();
    expect(fake.calls).toHaveLength(0);
    expect(marked()).toBe(0);
  });

  test("dedupe survives a restart: the reopened db still has tgSentAt", async () => {
    add("blocker", "stuck");
    clock += 31 * MIN;
    await tick();
    db.close();
    db = openNodesDb();
    await tick();
    expect(sent()).toHaveLength(1);
    expect(readSince(db, { since: 0, limit: 10 }).items[0]!.tgSentAt).toBe(clock);
  });

  test("at most TG_ROWS_PER_TICK reports per message; the rest go on the next tick", async () => {
    for (let i = 0; i < TG_ROWS_PER_TICK + 3; i++) add("alert", `a${i}`, T0 + i);
    clock += 31 * MIN;
    await tick();
    expect(marked()).toBe(TG_ROWS_PER_TICK);
    await tick();
    expect(sent()).toHaveLength(2);
    expect(marked()).toBe(TG_ROWS_PER_TICK + 3);
  });

  test("401 marks the link dead: no more calls until a newer link", async () => {
    add("blocker", "stuck");
    clock += 31 * MIN;
    fake.revoke();
    await tick();
    await tick();
    expect(sent()).toHaveLength(1);
    expect(marked()).toBe(0);
    expect(logs.join("\n")).toContain("refused the link (401)");
    link = { ...link!, linkedAt: 2 };
    await tick();
    expect(sent()).toHaveLength(2);
  });

  test("429 and network errors wait for the next tick without marking", async () => {
    add("blocker", "stuck");
    clock += 31 * MIN;
    fake.script("sendMessage", fakeError.tooMany(5));
    await tick();
    expect(marked()).toBe(0);
    await tick();
    expect(marked()).toBe(1);
    expect(sent()).toHaveLength(2);
  });

  test("vault values and bot tokens are masked; the token never reaches logs", async () => {
    add("blocker", `leaked hunter2secret and ${fake.token}`);
    clock += 31 * MIN;
    fake.script("sendMessage", fakeError.server());
    await tick({ secrets: ["hunter2secret"] });
    await tick({ secrets: ["hunter2secret"] });
    const text = String(sent()[1]!.params.text);
    expect(text).not.toContain("hunter2secret");
    expect(text).not.toContain(fake.token);
    expect(logs.join("\n")).not.toContain(fake.token);
  });
});

describe("checkNodeLink", () => {
  test("accepts a link and refuses a token of another bot, without quoting the token", () => {
    expect(checkNodeLink(link)).toEqual(link!);
    const other = checkNodeLink({ ...link, botId: 99 });
    expect(other).toBe("the token does not belong to botId");
    expect(checkNodeLink({ ...link, token: "nope" })).toBe("the token is not a bot token");
    expect(checkNodeLink({ ...link, chatId: 1.5 })).toBe("chatId is not an integer");
  });
});

describe("outbox.tgSentAt column", () => {
  const cols = (d: Database) => d.query<{ name: string }, []>("PRAGMA table_info(outbox)").all().map((c) => c.name);

  test("added to an old db without the column, keeping rows and user_version", () => {
    db.close();
    const dir = join(nodesDir(), "old");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "nodes.db");
    const old = new Database(file, { create: true });
    old.run("CREATE TABLE outbox (rowid INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, v INTEGER NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', refs TEXT NOT NULL DEFAULT '[]', managerId TEXT, project TEXT, createdAt INTEGER NOT NULL, escalatedAt INTEGER)");
    old.run("INSERT INTO outbox (id, v, kind, title, createdAt) VALUES ('a', 1, 'blocker', 'kept', 1)");
    old.run(`PRAGMA user_version = ${NODES_SCHEMA_VERSION}`);
    old.close();
    db = openNodesDb(file);
    expect(cols(db)).toContain("tgSentAt");
    expect(db.query<{ title: string; tgSentAt: number | null }, []>("SELECT title, tgSentAt FROM outbox").get()).toEqual({ title: "kept", tgSentAt: null });
    expect(db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version).toBe(NODES_SCHEMA_VERSION);
  });

  test("left alone on a new db: reopening adds nothing and an unsent item has no tgSentAt", () => {
    const before = cols(db);
    db.close();
    db = openNodesDb();
    expect(cols(db)).toEqual(before);
    expect(before.filter((c) => c === "tgSentAt")).toHaveLength(1);
    expect(add("done", "x").tgSentAt).toBeUndefined();
  });
});
