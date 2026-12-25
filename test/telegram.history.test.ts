import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HandlerContext } from "../src/host/host.socket.ts";
import type { PairedOwner, TelegramPairing, TelegramStore } from "../src/telegram/telegram.contracts.ts";
import { openTelegramDb } from "../src/telegram/telegram.db.ts";
import { dropFiles, MEDIA_KEEP_MS, pruneMedia } from "../src/telegram/telegram.history.media.ts";
import {
  createHistory, HISTORY_KEEP_MS, HISTORY_MAX_ROWS, HISTORY_MIGRATIONS, HISTORY_TEXT_MAX, historyVerbs, likePattern, REPLY_QUOTE_MAX, type TelegramHistory,
} from "../src/telegram/telegram.history.ts";
import { SEND_TEXT_MAX } from "../src/telegram/telegram.send.ts";
import type { OutItem, OutRow, TgMessage } from "../src/telegram/telegram.types.ts";
import { removeTempDir } from "./test.home.ts";

const NOW = 1_800_000_000_000;
const SECRET = "sk-test-secret-value"; // test-only
const KEY = "dashboard-key-for-tests"; // test-only
const OWNER: PairedOwner = { userId: 42, chatId: 42, name: "Owner", username: null, pairedAt: 1 }; // test-only
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const CTX = {} as HandlerContext;

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) removeTempDir(d);
  dirs = [];
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "tg-hist-"));
  dirs.push(dir);
  let clock = NOW;
  const lines: string[] = [];
  const db = openTelegramDb(join(dir, "history.db"), HISTORY_MIGRATIONS);
  const mediaDir = join(dir, "media");
  const h = createHistory({ db, mediaDir, redact: (t) => t.split(SECRET).join("***"), now: () => clock, log: (l) => void lines.push(l) });
  const owner = (text: string, id: number, p: Partial<TgMessage> = {}): TgMessage => ({ message_id: id, from: { id: 42, is_bot: false, first_name: "O" }, chat: { id: 42, type: "private" }, date: clock / 1000, text, ...p });
  const bot = (text: string, ids: number[], p: Partial<OutItem> = {}) => h.sent({ kind: "done", text, urgent: false, ...p }, ids);
  return { h, db, dir, mediaDir, lines, owner, bot, tick: (ms: number) => void (clock += ms), now: () => clock };
}

const texts = (h: TelegramHistory, a = {}) => h.list(a).messages.map((m) => m.text);

describe("telegram history: recording", () => {
  test("both directions are kept masked, with kind, buttons, state and the dashboard mark; text is cut", () => {
    const s = setup();
    s.h.received(s.owner(`my key is ${SECRET}`, 10));
    s.h.received(s.owner("/status", 11));
    s.h.received(s.owner("/status", 12, { forward_origin: { type: "user" } }));
    s.bot(`saw ${SECRET}`, [13, 14], { kind: "approvals", buttons: [[{ text: "Allow", callback_data: "n1" }, { text: "Deny", callback_data: "n2" }]] });
    s.bot("note", [15], { kind: "other", dedupe: "note:abc" });
    s.h.dropped({ id: 9, kind: "failed", text: "never left", urgent: true, attempts: 5, nextAt: 0, createdAt: 0, lastError: "403 secret detail" } satisfies OutRow);
    s.bot("x".repeat(HISTORY_TEXT_MAX + 10), [16]);
    const m = s.h.list({}).messages;
    expect(m.map((x) => [x.from, x.kind, x.text.slice(0, 20), x.status, x.forwarded, x.viaDashboard])).toEqual([
      ["owner", "message", "my key is ***", "received", false, false],
      ["owner", "command", "/status", "received", false, false],
      ["owner", "message", "/status", "received", true, false],
      ["bot", "approvals", "saw ***", "sent", false, false],
      ["bot", "other", "note", "sent", false, true],
      ["bot", "failed", "never left", "dropped", false, false],
      ["bot", "done", "x".repeat(20), "sent", false, false],
    ]);
    expect(m[3]!.buttons).toEqual(["Allow", "Deny"]);
    expect(m[6]!.text).toHaveLength(HISTORY_TEXT_MAX);
    expect(m[0]!.at).toBe(new Date(NOW).toISOString());
    expect(JSON.stringify(m)).not.toContain(SECRET);
    expect(JSON.stringify(m)).not.toContain("secret detail");
  });

  test("a received photo or file is noted (type, name, size) without a copy", () => {
    const s = setup();
    s.h.received(s.owner("", 1, { text: undefined, caption: "look", photo: [{ file_size: 5 }, { file_size: 900 }] }));
    s.h.received(s.owner("", 2, { text: undefined, document: { file_name: "report.pdf", file_size: 2048 } }));
    expect(s.h.list({}).messages.map((x) => [x.text, x.media])).toEqual([
      ["look", { type: "photo", name: "photo", bytes: 900, file: null }],
      ["", { type: "document", name: "report.pdf", bytes: 2048, file: null }],
    ]);
  });

  test("a sent file is copied (0600) only for the allowed types; others are noted without a copy", async () => {
    const s = setup();
    await s.h.media({ messageId: 5, as: "photo", name: "page.png", bytes: PNG.length, mime: "image/png", data: PNG, caption: `cap ${SECRET}` });
    await s.h.media({ messageId: 6, as: "document", name: "big.tiff", bytes: 3, mime: "image/tiff", data: new Uint8Array([1, 2, 3]), caption: "" });
    const [png, tiff] = s.h.list({}).messages;
    expect([png!.text, png!.media]).toEqual(["cap ***", { type: "photo", name: "page.png", bytes: PNG.length, file: `${png!.id}.png` }]);
    expect(new Uint8Array(await Bun.file(join(s.mediaDir, png!.media!.file!)).arrayBuffer())).toEqual(PNG);
    expect(statSync(join(s.mediaDir, png!.media!.file!)).mode & 0o777).toBe(0o600);
    expect(statSync(s.mediaDir).mode & 0o777).toBe(0o700);
    expect(tiff!.media).toEqual({ type: "document", name: "big.tiff", bytes: 3, file: null });
  });

  test("a store failure is logged without the message text and never thrown", () => {
    const s = setup();
    s.db.close();
    expect(() => s.h.received(s.owner(`private words ${SECRET}`, 1))).not.toThrow();
    expect(s.lines.join("\n")).toMatch(/a received message was not kept in the history/);
    expect(s.lines.join("\n")).not.toContain("private words");
  });
});

describe("telegram history: reading", () => {
  test("pages: newest first page, `before` for older, `after` for newer, ascending ids; limit is capped", () => {
    const s = setup();
    for (let i = 1; i <= 7; i++) s.bot(`m${i}`, [i]);
    const last = s.h.list({ limit: 3 });
    expect([last.messages.map((m) => m.text), last.more]).toEqual([["m5", "m6", "m7"], true]);
    const older = s.h.list({ limit: 3, before: last.messages[0]!.id });
    expect([older.messages.map((m) => m.text), older.more]).toEqual([["m2", "m3", "m4"], true]);
    const oldest = s.h.list({ limit: 3, before: older.messages[0]!.id });
    expect([oldest.messages.map((m) => m.text), oldest.more]).toEqual([["m1"], false]);
    const newer = s.h.list({ after: 5 });
    expect([newer.messages.map((m) => m.text), newer.more]).toEqual([["m6", "m7"], false]);
    expect(s.h.list({ after: 2, limit: 2 })).toMatchObject({ more: true });
    expect(s.h.list({ limit: 1000 }).messages).toHaveLength(7); // capped at 100, not refused
    expect(() => s.h.list({ before: -1 })).toThrow(/before must be a whole number/);
    expect(() => s.h.list({ q: "x".repeat(101) })).toThrow(/at most 100/);
  });

  test("`q` matches text and the media name; % and _ match only themselves", async () => {
    const s = setup();
    s.bot("100% done", [1]);
    s.bot("1000 done", [2]);
    s.bot("snake_case", [3]);
    s.bot("snakeXcase", [4]);
    await s.h.media({ messageId: 5, as: "photo", name: "Login.png", bytes: 1, mime: "image/png", data: PNG, caption: "" });
    expect(texts(s.h, { q: "100%" })).toEqual(["100% done"]);
    expect(texts(s.h, { q: "e_c" })).toEqual(["snake_case"]);
    expect(s.h.list({ q: "login" }).messages.map((m) => m.media?.name)).toEqual(["Login.png"]);
    expect(likePattern("a\\b%_")).toBe("%a\\\\b\\%\\_%");
  });

  test("a reply links to the message whose id range holds it, its text cut to 120", () => {
    const s = setup();
    s.bot("y".repeat(200), [20, 21, 22]);
    s.h.received(s.owner("about the middle part", 23, { reply_to_message: { message_id: 21 } }));
    s.h.received(s.owner("about something gone", 24, { reply_to_message: { message_id: 3 } }));
    const [b, r, gone] = s.h.list({}).messages;
    expect(r!.replyTo).toEqual({ id: b!.id, from: "bot", text: "y".repeat(REPLY_QUOTE_MAX) });
    expect(gone!.replyTo).toBeNull();
  });
});

describe("telegram history: retention", () => {
  test("text rows go after 90 days, together with their media copy", async () => {
    const s = setup();
    await s.h.media({ messageId: 1, as: "photo", name: "a.png", bytes: PNG.length, mime: "image/png", data: PNG, caption: "old" });
    const file = join(s.mediaDir, s.h.list({}).messages[0]!.media!.file!);
    s.tick(HISTORY_KEEP_MS + 1);
    s.bot("new", [2]);
    s.h.prune(s.now());
    expect(texts(s.h)).toEqual(["new"]);
    expect(existsSync(file)).toBe(false);
  });

  test(`at most ${HISTORY_MAX_ROWS} rows, oldest dropped first`, () => {
    const s = setup();
    const add = s.db.query("INSERT INTO tg_messages (at, dir, kind, text) VALUES (?, 'out', 'done', ?)");
    s.db.transaction(() => { for (let i = 1; i <= HISTORY_MAX_ROWS + 5; i++) add.run(NOW, `m${i}`); })();
    s.h.prune(s.now());
    const n = s.db.query<{ n: number; first: string }, []>("SELECT count(*) AS n, (SELECT text FROM tg_messages ORDER BY id LIMIT 1) AS first FROM tg_messages").get()!;
    expect(n).toEqual({ n: HISTORY_MAX_ROWS, first: "m6" });
  });

  test("media copies go after 30 days or past the size cap, oldest first; the message stays as not kept", async () => {
    const s = setup();
    const send = (n: number) => s.h.media({ messageId: n, as: "photo", name: `${n}.png`, bytes: PNG.length, mime: "image/png", data: PNG, caption: `p${n}` });
    await send(1);
    s.tick(MEDIA_KEEP_MS + 1);
    await send(2);
    await send(3);
    await send(4);
    s.h.prune(s.now());
    expect(s.h.list({}).messages.map((m) => [m.text, m.media!.file !== null])).toEqual([["p1", false], ["p2", true], ["p3", true], ["p4", true]]);
    pruneMedia(s.db, s.mediaDir, s.now(), PNG.length * 2); // a cap of two files keeps the newest two
    expect(s.h.list({}).messages.map((m) => m.media!.file !== null)).toEqual([false, false, true, true]);
    expect(existsSync(join(s.mediaDir, `${s.h.list({}).messages[1]!.id}.png`))).toBe(false);
  });

  test("dropFiles only unlinks copy names; stray copies with no row are swept at open, other files stay", async () => {
    const s = setup();
    await s.h.media({ messageId: 1, as: "photo", name: "a.png", bytes: PNG.length, mime: "image/png", data: PNG, caption: "c" });
    writeFileSync(join(s.mediaDir, "999.png"), PNG);
    writeFileSync(join(s.mediaDir, "notes.txt"), "keep");
    dropFiles(s.mediaDir, ["notes.txt", "../escape.png"]);
    expect(existsSync(join(s.mediaDir, "notes.txt"))).toBe(true);
    createHistory({ db: s.db, mediaDir: s.mediaDir, redact: (t) => t, now: s.now, log: () => undefined });
    expect(readdirSync(s.mediaDir).sort()).toEqual(["1.png", "notes.txt"]);
  });
});

describe("telegram history: verbs", () => {
  function verbs(o: { linked?: boolean; push?: boolean } = {}) {
    const s = setup();
    const pushed: OutItem[] = [];
    const state: Record<string, string> = { botId: "7", botName: "Helper", botUsername: "helper_bot" };
    const queuedRow: OutRow = { id: 3, kind: "done", text: "waiting", urgent: false, attempts: 2, nextAt: NOW, createdAt: NOW, lastError: "500 inner detail" };
    const store = { get: (k: string) => state[k] ?? null, due: () => [queuedRow] } as unknown as TelegramStore;
    const pairing = { owner: () => (o.linked === false ? null : OWNER) } as unknown as TelegramPairing;
    const handlers = historyVerbs({ svc: { store, pairing, history: s.h }, dashKey: KEY, push: (i) => (pushed.push(i), o.push ?? true) });
    const call = (v: string, a: unknown) => Promise.resolve().then(() => (handlers as Record<string, (a: unknown, c: HandlerContext) => unknown>)[v]!(a, CTX)) as Promise<any>;
    return { s, pushed, call };
  }

  test("both need the dashboard key", async () => {
    const v = verbs();
    for (const [verb, a] of [["telegram.history", {}], ["telegram.note", { text: "hi" }], ["telegram.history", { key: "wrong" }]] as const) {
      await expect(v.call(verb, a)).rejects.toMatchObject({ exitCode: 403 });
    }
    expect(v.pushed).toEqual([]);
  });

  test("history: the page, the queue without last_error (only on the newest page), the bot and the link", async () => {
    const v = verbs();
    v.s.bot("hello", [1]);
    const page = await v.call("telegram.history", { key: KEY });
    expect(page).toEqual({
      messages: [expect.objectContaining({ text: "hello", from: "bot" })], more: false, linked: true, bot: { name: "Helper", username: "helper_bot" },
      queued: [{ id: "q3", at: new Date(NOW).toISOString(), kind: "done", text: "waiting", attempts: 2 }],
    });
    expect(JSON.stringify(page)).not.toContain("inner detail");
    expect((await v.call("telegram.history", { key: KEY, before: 5 })).queued).toEqual([]);
    expect((await v.call("telegram.history", { key: KEY, q: "hello" })).queued).toEqual([]);
  });

  test("note: queued as an urgent `other` item with a note: dedupe; empty, too long and not linked are answered", async () => {
    const v = verbs();
    expect(await v.call("telegram.note", { key: KEY, text: "call me" })).toEqual({ status: "queued" });
    expect(v.pushed).toEqual([{ kind: "other", urgent: true, text: "call me", dedupe: expect.stringMatching(/^note:[0-9a-f-]{36}$/), why: "order" }]);
    await expect(v.call("telegram.note", { key: KEY, text: "  " })).rejects.toThrow(/empty/);
    await expect(v.call("telegram.note", { key: KEY, text: "x".repeat(SEND_TEXT_MAX + 1) })).rejects.toThrow(/limit is 3500/);
    expect(await verbs({ linked: false }).call("telegram.note", { key: KEY, text: "hi" })).toEqual({ status: "not-linked" });
    await expect(verbs({ push: false }).call("telegram.note", { key: KEY, text: "hi" })).rejects.toThrow(/queue has no room/);
  });
});
