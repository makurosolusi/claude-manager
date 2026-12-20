import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HandlerContext } from "../src/host/host.socket.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import type { OutboxItem } from "../src/nodes/nodes.types.ts";
import { createTgApi } from "../src/telegram/telegram.api.ts";
import { createCallbacks } from "../src/telegram/telegram.callbacks.ts";
import { TELEGRAM_DEFAULTS } from "../src/telegram/telegram.config.ts";
import type { PairedOwner } from "../src/telegram/telegram.contracts.ts";
import { openTelegramDb, telegramDir } from "../src/telegram/telegram.db.ts";
import type { TgHistoryItem, TgHistoryMedia } from "../src/telegram/telegram.verbs.types.ts";
import { startTelegram, type ServiceWiring, type TelegramHost, type TelegramServices } from "../src/telegram/telegram.host.ts";
import { openHistory } from "../src/telegram/telegram.history.ts";
import { AFK_NOTE, AFK_PHOTO_HINT, TELEGRAM_LABEL } from "../src/telegram/telegram.inbound.ts";
import { createOutbox } from "../src/telegram/telegram.outbox.ts";
import { createPoller } from "../src/telegram/telegram.poller.ts";
import { createStore } from "../src/telegram/telegram.store.ts";
import type { TelegramSettings } from "../src/telegram/telegram.types.ts";
import { startFakeTelegram, type FakeTelegram } from "./telegram.fake.ts";
import { removeTempDir, useTempHome } from "./test.home.ts";

// Part C wiring, end to end against the fake Bot API: the host's real store, callbacks, outbox and poller on telegram.db.
// A screenshot asked about, then Send or Discard tapped; the AFK note on owner messages; node reports relayed once.

const OWNER: PairedOwner = { userId: 42, chatId: 42, name: "Owner", username: null, pairedAt: 1 }; // test-only
const MAIN = { id: "m-1", sessionId: "s-1", name: "Main", cwd: "/p/app", mode: "chat", status: "waiting", createdAt: "2026-12-01T00:00:00.000Z", lastEventAt: null } as ManagerRecord; // test-only
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]); // test-only
const KEY = "dashboard-key-for-tests"; // test-only
const MS_PER_POLL_SECOND = 20;
const CTX = {} as HandlerContext;

useTempHome();
let fake: FakeTelegram, host: TelegramHost, shots: string, settings: TelegramSettings, delivered: string[];
beforeEach(() => {
  fake = startFakeTelegram({ msPerSecond: MS_PER_POLL_SECOND });
  shots = realpathSync(mkdtempSync(join(tmpdir(), "cm-tg-shots-")));
  settings = { ...TELEGRAM_DEFAULTS, screenshots: "ask", screenshotDirs: [shots] };
  delivered = [];
  const services = (w: ServiceWiring): TelegramServices => {
    const db = openTelegramDb();
    const store = createStore({ db, now: w.now });
    return {
      store,
      pairing: { open: () => { throw new Error("not used"); }, offer: () => null, claim: () => null, candidate: () => null, confirm: () => OWNER, owner: () => OWNER, unpair: () => null,
        isOwner: (f, chat) => f?.id === OWNER.userId && chat.id === OWNER.chatId },
      callbacks: createCallbacks({ db, now: w.now }),
      token: { state: () => "ok", read: async () => fake.token, set: async () => { throw new Error("not used"); }, remove: async () => false, markDead: () => undefined },
      outbox: createOutbox({ store, ...w.outbox }, { log: w.log, quiet: () => false }),
      poller: createPoller({ store, ...w.poller }, { log: w.log }),
      history: openHistory({ redact: w.outbox.redact, now: w.now, log: w.log }),
    };
  };
  host = startTelegram({
    reg: { list: () => [MAIN], send: async (_id, text) => void delivered.push(text) }, handlers: () => ({}), watching: () => false, log: () => undefined, osNotify: () => undefined,
    settings: () => settings, services, apiFor: (t) => createTgApi(t, fake.url), secrets: async () => [], dashboardKey: KEY,
  });
});
afterEach(async () => {
  await host.dispose();
  await fake.stop();
  removeTempDir(shots);
});

async function until(cond: () => boolean, what: string, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(10);
  }
}

const verb = (v: string, args: Record<string, unknown>) => ((host.handlers as Record<string, unknown>)[v] as (a: unknown, c: HandlerContext) => Promise<any>)(args, CTX);
const texts = () => fake.callsTo("sendMessage").map((c) => String(c.params.text));

/** Asks to send a screenshot, waits for the Send/Discard message, and returns the nonce of `button` and its message id. */
async function ask(button: "Send" | "Discard"): Promise<{ nonce: string; messageId: number }> {
  const path = join(shots, "page.png");
  writeFileSync(path, PNG);
  expect(await verb("telegram.photo", { managerId: "m-1", path, caption: "the login page" })).toMatchObject({ status: "asked" });
  await until(() => fake.callsTo("sendMessage").some((c) => c.params.reply_markup), "the Send/Discard message");
  const call = fake.callsTo("sendMessage").find((c) => c.params.reply_markup)!;
  expect(String(call.params.text)).toContain("Main wants to send you a screenshot: page.png");
  const row = (call.params.reply_markup as { inline_keyboard: { text: string; callback_data: string }[][] }).inline_keyboard[0]!;
  const nonce = row.find((b) => b.text === button)!.callback_data;
  const db = openTelegramDb();
  try {
    await until(() => db.query<{ m: number | null }, [string]>("SELECT message_id AS m FROM tg_callbacks WHERE nonce = ?").get(nonce)?.m != null, "the buttons bound to their message");
    return { nonce, messageId: db.query<{ m: number }, [string]>("SELECT message_id AS m FROM tg_callbacks WHERE nonce = ?").get(nonce)!.m };
  } finally {
    db.close();
  }
}

const press = (b: { nonce: string; messageId: number }) =>
  fake.pushUpdate({ callback_query: { id: "q1", from: { id: OWNER.userId, is_bot: false, first_name: "Owner" }, message: { message_id: b.messageId, chat: { id: OWNER.chatId, type: "private" } }, data: b.nonce } });

describe("screenshots through the running host", () => {
  test("ask, then Send: the photo goes to the owner with its caption", async () => {
    await host.ready;
    press(await ask("Send"));
    await until(() => fake.callsTo("sendPhoto").length === 1, "sendPhoto");
    const p = fake.callsTo("sendPhoto")[0]!;
    expect([(p.params.photo as File).name, p.params.caption, p.params.chat_id]).toEqual(["page.png", "the login page", String(OWNER.chatId)]);
    await until(() => texts().includes("Sent."), "the Sent. answer");
  });

  test("the history keeps the question with its buttons, the photo with its copy, the owner's text and a dashboard note", async () => {
    await host.ready;
    press(await ask("Send"));
    await until(() => texts().includes("Sent."), "the Sent. answer");
    fake.pushText({ id: OWNER.userId, first_name: "Owner" }, "thanks");
    await until(() => delivered.length === 1, "the owner's text delivered");
    expect(await verb("telegram.note", { key: KEY, text: "from the desk" })).toEqual({ status: "queued" });
    await until(() => texts().includes("from the desk"), "the note sent");
    // The fake sees the call before the host sees the reply; the history row is written only after that reply (outbox onSent).
    for (const end = Date.now() + 5_000; (await verb("telegram.history", { key: KEY })).messages.length < 5; await Bun.sleep(10)) if (Date.now() > end) throw new Error("timed out waiting for the history to keep all five messages");
    const page = await verb("telegram.history", { key: KEY });
    const rows = page.messages.map((m: TgHistoryItem) => [m.from, m.text, m.buttons, m.media?.type ?? null, m.viaDashboard]);
    expect(rows).toEqual([
      ["bot", "Main wants to send you a screenshot: page.png (1 KB).\nCaption: the login page", ["Send", "Discard"], null, false],
      ["bot", "the login page", [], "photo", false],
      ["bot", "Sent.", [], null, false],
      ["owner", "thanks", [], null, false],
      ["bot", "from the desk", [], null, true],
    ]);
    const photo = page.messages[1].media as TgHistoryMedia;
    expect(photo).toMatchObject({ name: "page.png", bytes: PNG.length, file: `${page.messages[1].id}.png` });
    expect(new Uint8Array(await Bun.file(join(telegramDir(), "media", photo.file!)).arrayBuffer())).toEqual(PNG);
    expect([page.linked, page.queued, page.more]).toEqual([true, [], false]);
    for (const v of ["telegram.history", "telegram.note"]) await expect(Promise.resolve().then(() => verb(v, { text: "x" }))).rejects.toMatchObject({ exitCode: 403 });
  });

  test("ask, then Discard: nothing is sent", async () => {
    await host.ready;
    press(await ask("Discard"));
    await until(() => texts().includes("Discarded; nothing was sent."), "the Discarded answer");
    expect(fake.callsTo("sendPhoto").length + fake.callsTo("sendDocument").length).toBe(0);
  });
});

describe("the AFK note", () => {
  const owner = { id: OWNER.userId, first_name: "Owner" };
  test("while AFK an owner message carries the note and the screenshot hint; without AFK it carries neither", async () => {
    await host.ready;
    await verb("telegram.afk", { on: true, key: KEY });
    fake.pushText(owner, "how is it going?");
    await until(() => delivered.length === 1, "the first delivery");
    expect(delivered[0]).toBe(`${TELEGRAM_LABEL}\n${AFK_NOTE}${AFK_PHOTO_HINT}\nhow is it going?`);
    settings = { ...settings, screenshots: "off" };
    fake.pushText(owner, "and now?");
    await until(() => delivered.length === 2, "the second delivery");
    expect(delivered[1]).toBe(`${TELEGRAM_LABEL}\n${AFK_NOTE}\nand now?`);
    await verb("telegram.afk", { on: false, key: KEY });
    fake.pushText(owner, "back");
    await until(() => delivered.length === 3, "the third delivery");
    expect(delivered[2]).toBe(`${TELEGRAM_LABEL}\nback`);
  });
});

describe("node reports", () => {
  const item = (id: string, o: Partial<OutboxItem> = {}): OutboxItem => ({ id, v: 1, kind: "blocker", title: `stuck ${id}`, body: "needs a key", project: "shop", refs: [], createdAt: 1, rowid: 1, ...o });

  test("a report is relayed once, labelled unverified; progress and ones the node already sent are skipped", async () => {
    await host.ready;
    host.onNodeReports("box", [item("r1"), item("p1", { kind: "progress" }), item("t1", { tgSentAt: 5 })]);
    host.onNodeReports("box", [item("r1")]); // the same report again (a re-ingest)
    await until(() => texts().some((t) => t.includes("stuck r1")), "the relayed report");
    host.onNodeReports("box", [item("d1", { kind: "done" })]);
    await until(() => texts().some((t) => t.includes("stuck d1")), "a later report");
    const nodeTexts = texts().filter((t) => t.startsWith("[box"));
    expect(nodeTexts).toEqual(["[box · shop, unverified] node box\nblocker: stuck r1\nneeds a key", "[box · shop, unverified] node box\ndone: stuck d1\nneeds a key"]);
  });
});
