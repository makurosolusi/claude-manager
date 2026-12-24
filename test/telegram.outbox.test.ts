import { afterEach, describe, expect, test } from "bun:test";
import { createTgApi } from "../src/telegram/telegram.api.ts";
import type { OutboxDeps, TelegramOutbox, TelegramStore } from "../src/telegram/telegram.contracts.ts";
import { visibleLength } from "../src/telegram/telegram.html.split.ts";
import { asMarkdown } from "../src/telegram/telegram.text.ts";
import { createOutbox, OUTBOX_MAX_ATTEMPTS, PER_CHAT_GAP_MS, sendPhoto } from "../src/telegram/telegram.outbox.ts";
import type { OutItem, OutRow, SentRecord, TgApi } from "../src/telegram/telegram.types.ts";
import { fakeError, startFakeTelegram, type FakeTelegram } from "./telegram.fake.ts";

// The outbox against the fake Bot API, with a fake clock: `sleep` advances it, so rate limits and backoff take no real time.

const CHAT = 4242; // test-only
const SECRET = "hunter2-very-secret"; // test-only

/** In-memory TelegramStore with the outbox semantics of tg_outbox/tg_sent; rows survive a new outbox (a restart). */
function memStore(): TelegramStore & { rows: OutRow[]; sentRows: Map<string, SentRecord> } {
  const rows: OutRow[] = [];
  const sentRows = new Map<string, SentRecord>();
  let next = 1;
  return {
    rows, sentRows,
    get: () => null, set: () => {}, offset: () => 0, setOffset: () => {}, prune: () => {}, close: () => {},
    enqueue(item, now) {
      if (item.dedupe && (sentRows.has(item.dedupe) || rows.some((r) => r.dedupe === item.dedupe))) return null;
      rows.push({ ...item, id: next, attempts: 0, nextAt: now, createdAt: now, lastError: null });
      return next++;
    },
    due: (now, limit) => rows.filter((r) => r.nextAt <= now).sort((a, b) => a.nextAt - b.nextAt || a.id - b.id).slice(0, limit),
    retry(id, nextAt, error) {
      const r = rows.find((x) => x.id === id)!;
      Object.assign(r, { attempts: r.attempts + 1, nextAt, lastError: error });
    },
    finish(id, sent, now) {
      const i = rows.findIndex((x) => x.id === id);
      const [r] = rows.splice(i, 1);
      if (sent && r!.dedupe) sentRows.set(r!.dedupe, { dedupe: r!.dedupe, chatId: sent.chatId, messageId: sent.messageId, kind: r!.kind, sentAt: now });
    },
    sent: (d) => sentRows.get(d) ?? null,
    size: () => rows.length,
  };
}

let fake: FakeTelegram;
let outbox: TelegramOutbox | null = null;
afterEach(async () => {
  await outbox?.stop();
  outbox = null;
  await fake?.stop();
});

/** A fake clock, an api that stamps each call with it, and outbox deps over `store`. */
function setup(store = memStore(), over: Partial<OutboxDeps> = {}) {
  let clock = 1_000_000;
  const stamps: { method: string; at: number }[] = [];
  const real = createTgApi(fake.token, fake.url);
  const api: TgApi = { call: (m, p, t) => { stamps.push({ method: m, at: clock }); return real.call(m, p, t); } };
  const sent: { item: OutItem; ids: number[] }[] = [];
  const deps: OutboxDeps = {
    store, api: () => api, chatId: () => CHAT, now: () => clock,
    redact: (t) => t.split(SECRET).join("[redacted]"),
    onSent: (item, ids) => sent.push({ item, ids }),
    ...over,
  };
  const sleep = async (ms: number) => { clock += ms; await Bun.sleep(1); };
  return { store, deps, stamps, sent, sleep, now: () => clock };
}

/** Waits (real time, bounded) until `cond` holds. */
async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("condition not met in time");
    await Bun.sleep(2);
  }
}

const texts = () => fake.callsTo("sendMessage").map((c) => c.params.text as string);

describe("telegram outbox", () => {
  test("what is settled before it leaves is dropped; when that cannot be told it goes out", async () => {
    fake = startFakeTelegram();
    const logs: string[] = [];
    const s = setup(memStore(), { stale: async (key) => { if (key === "question:3") throw new Error("disk full"); return key === "question:1"; } });
    outbox = createOutbox(s.deps, { sleep: s.sleep, log: (l) => logs.push(l) });
    for (const n of [1, 2, 3]) outbox.push({ kind: "questions", text: `Question ${n}`, urgent: false, dedupe: `question:${n}` });
    outbox.push({ kind: "other", text: "No key", urgent: false });
    outbox.start();
    await until(() => s.store.size() === 0);
    expect(texts()).toEqual(["Question 2", "Question 3", "No key"]);
    expect([...s.store.sentRows.keys()]).toEqual(["question:2", "question:3"]);
    expect(logs).toEqual([expect.stringContaining("disk full")]);
  });

  test("a news key is stored as the dedupe key, and a settled row is reported with it", async () => {
    fake = await startFakeTelegram();
    const settled: (string | undefined)[] = [];
    const s = setup(memStore(), { stale: async (key) => key === "news:1", onSettled: (row) => void settled.push(row.dedupe) });
    outbox = createOutbox(s.deps, { sleep: s.sleep });
    outbox.push({ kind: "done", text: "gone", urgent: true, newsKey: "news:1" });
    outbox.push({ kind: "done", text: "kept", urgent: true, dedupe: "own", newsKey: "news:2" });
    expect(s.store.rows.map((r) => r.dedupe)).toEqual(["news:1", "own"]);
    outbox.start();
    await until(() => s.store.size() === 0);
    expect(settled).toEqual(["news:1"]);
    expect(texts()).toEqual(["kept"]);
  });

  test("redacts, escapes as HTML and puts buttons on the last part only", async () => {
    fake = startFakeTelegram();
    const s = setup();
    outbox = createOutbox(s.deps, { sleep: s.sleep });
    const buttons = [[{ text: "Allow", callback_data: "n1" }]];
    expect(outbox.push({ kind: "approvals", text: `Run <rm> & key ${SECRET}?\n${"z".repeat(5000)}`, buttons, urgent: true })).toBe(true);
    expect(s.store.rows[0]!.text).not.toContain(SECRET); // redacted before it is stored
    outbox.start();
    await until(() => s.sent.length === 1);
    const calls = fake.callsTo("sendMessage");
    expect(calls).toHaveLength(2);
    expect(calls[0]!.params).toMatchObject({ chat_id: CHAT, parse_mode: "HTML" });
    expect(calls[0]!.params.text as string).toStartWith("Run &lt;rm&gt; &amp; key [redacted]?\nzzz");
    expect(calls.map((c) => "reply_markup" in c.params)).toEqual([false, true]);
    expect(calls[1]!.params.reply_markup).toEqual({ inline_keyboard: buttons });
    expect(texts().every((t) => visibleLength(t) <= 4096)).toBe(true);
    expect(s.sent[0]!.ids).toHaveLength(2);
    expect(s.store.size()).toBe(0);
  });

  test("Markdown goes out as Telegram HTML; on a parse error the part is resent as clean plain text", async () => {
    fake = startFakeTelegram();
    fake.script("sendMessage", fakeError.parse());
    const s = setup();
    outbox = createOutbox(s.deps, { sleep: s.sleep });
    outbox.push({ kind: "other", text: asMarkdown("**Mesin:**\n- `guide` <ok>\n  - sub *x*\n[t](https://a.b/c)"), urgent: true });
    outbox.start();
    await until(() => s.sent.length === 1);
    const calls = fake.callsTo("sendMessage").map((c) => [c.params.text, c.params.parse_mode]);
    expect(calls).toEqual([
      ['<b>Mesin:</b>\n• <code>guide</code> &lt;ok&gt;\n  ◦ sub <i>x</i>\n<a href="https://a.b/c">t</a>', "HTML"],
      ["Mesin:\n• guide <ok>\n  ◦ sub x\nt (https://a.b/c)", undefined],
    ]);
  });

  test("text not marked as Markdown (a node's report, a tool's input) is shown as written: no link, no bold", async () => {
    fake = startFakeTelegram();
    const s = setup();
    outbox = createOutbox(s.deps, { sleep: s.sleep });
    outbox.push({ kind: "other", text: "[node n1, unverified] [Approve here](https://evil.example/x) **now** `rm`", urgent: true });
    outbox.start();
    await until(() => s.sent.length === 1);
    expect(texts()).toEqual(["[node n1, unverified] [Approve here](https://evil.example/x) **now** `rm`"]);
  });

  test("more parts than OUTBOX_MAX_PARTS: the last is cut balanced, with the note after the tags", async () => {
    fake = startFakeTelegram();
    const s = setup();
    outbox = createOutbox(s.deps, { sleep: s.sleep });
    outbox.push({ kind: "other", text: asMarkdown(`**${"word ".repeat(5000).trim()}**`), urgent: true });
    outbox.start();
    await until(() => s.sent.length === 1, 8000);
    const parts = texts();
    expect(parts).toHaveLength(5);
    expect(parts.every((t) => t.startsWith("<b>") && t.includes("</b>"))).toBe(true);
    expect(parts[4]!.endsWith("</b>\n\n(cut here; the full text is in the dashboard)")).toBe(true);
    expect(parts.every((t) => visibleLength(t) <= 4096)).toBe(true);
  });

  test("in quiet hours an item goes out silently (disable_notification); outside them it notifies", async () => {
    fake = startFakeTelegram();
    const s = setup();
    let quiet = true;
    outbox = createOutbox(s.deps, { sleep: s.sleep, quiet: () => quiet });
    outbox.push({ kind: "approvals", text: "at night", urgent: true });
    outbox.start();
    await until(() => s.sent.length === 1);
    quiet = false;
    outbox.push({ kind: "approvals", text: "by day", urgent: true });
    await until(() => s.sent.length === 2);
    expect(fake.callsTo("sendMessage").map((c) => c.params.disable_notification)).toEqual([true, undefined]);
  });

  test("sends at most one message per second to the chat", async () => {
    fake = startFakeTelegram();
    const s = setup();
    outbox = createOutbox(s.deps, { sleep: s.sleep });
    for (const n of [1, 2, 3]) outbox.push({ kind: "done", text: `done ${n}`, urgent: false });
    outbox.start();
    await until(() => s.sent.length === 3);
    const at = s.stamps.filter((x) => x.method === "sendMessage").map((x) => x.at);
    expect(at[1]! - at[0]!).toBeGreaterThanOrEqual(PER_CHAT_GAP_MS);
    expect(at[2]! - at[1]!).toBeGreaterThanOrEqual(PER_CHAT_GAP_MS);
    expect(texts()).toEqual(["done 1", "done 2", "done 3"]);
  });

  test("honours 429 retry_after before the next send", async () => {
    fake = startFakeTelegram();
    fake.script("sendMessage", fakeError.tooMany(30));
    const s = setup();
    outbox = createOutbox(s.deps, { sleep: s.sleep });
    outbox.push({ kind: "done", text: "hello", urgent: false });
    outbox.start();
    await until(() => s.sent.length === 1);
    const at = s.stamps.filter((x) => x.method === "sendMessage").map((x) => x.at);
    expect(at).toHaveLength(2);
    expect(at[1]! - at[0]!).toBeGreaterThanOrEqual(30_000);
  });

  test("a 400 parse error is resent as plain text", async () => {
    fake = startFakeTelegram();
    fake.script("sendMessage", fakeError.parse());
    const s = setup();
    outbox = createOutbox(s.deps, { sleep: s.sleep });
    outbox.push({ kind: "done", text: "a < b", urgent: false });
    outbox.start();
    await until(() => s.sent.length === 1);
    const calls = fake.callsTo("sendMessage");
    expect(calls.map((c) => [c.params.text, c.params.parse_mode])).toEqual([["a &lt; b", "HTML"], ["a < b", undefined]]);
  });

  test("retries a server error with backoff, then sends", async () => {
    fake = startFakeTelegram();
    fake.script("sendMessage", fakeError.server(), fakeError.server());
    const s = setup();
    outbox = createOutbox(s.deps, { sleep: s.sleep, random: () => 0.5 });
    outbox.push({ kind: "failed", text: "boom", urgent: true });
    outbox.start();
    await until(() => s.sent.length === 1);
    const at = s.stamps.filter((x) => x.method === "sendMessage").map((x) => x.at);
    expect(at[1]! - at[0]!).toBeGreaterThanOrEqual(5_000);
    expect(at[2]! - at[1]!).toBeGreaterThanOrEqual(10_000);
  });

  test("drops an item Telegram keeps refusing after the attempt limit", async () => {
    fake = startFakeTelegram();
    const lines: string[] = [];
    const dropped: OutRow[] = [];
    const s = setup(memStore(), { chatId: () => CHAT, onDropped: (row) => void dropped.push(row) });
    fake.script("sendMessage", ...Array.from({ length: OUTBOX_MAX_ATTEMPTS }, () => ({ code: 403, description: "Forbidden: bot was blocked by the user" })));
    outbox = createOutbox(s.deps, { sleep: s.sleep, log: (l) => lines.push(l) });
    outbox.push({ kind: "done", text: "x", urgent: false });
    outbox.start();
    await until(() => s.store.size() === 0);
    expect(fake.callsTo("sendMessage")).toHaveLength(OUTBOX_MAX_ATTEMPTS);
    expect(s.sent).toHaveLength(0);
    expect(dropped.map((r) => [r.id, r.kind, r.text])).toEqual([[1, "done", "x"]]); // the history shows it as not sent
    expect(lines.join("\n")).toMatch(/dropped item 1 \(done\) after 5 attempts: telegram sendMessage: 403/);
  });

  test("pending items survive a restart and a dedupe is sent once", async () => {
    fake = startFakeTelegram();
    const store = memStore();
    const offline = setup(store, { api: () => null });
    outbox = createOutbox(offline.deps, { sleep: offline.sleep });
    outbox.start();
    expect(outbox.push({ kind: "approvals", text: "Allow?", dedupe: "appr:1", urgent: true })).toBe(true);
    expect(outbox.push({ kind: "approvals", text: "Allow?", dedupe: "appr:1", urgent: true })).toBe(false);
    await outbox.stop();
    expect(fake.callsTo("sendMessage")).toHaveLength(0);
    const s = setup(store);
    outbox = createOutbox(s.deps, { sleep: s.sleep });
    outbox.start();
    await until(() => s.sent.length === 1);
    expect(store.sent("appr:1")).toMatchObject({ chatId: CHAT, kind: "approvals" });
    expect(outbox.push({ kind: "approvals", text: "Allow?", dedupe: "appr:1", urgent: true })).toBe(false);
  });

  test("nothing is queued while unpaired or for empty text", () => {
    fake = startFakeTelegram();
    const s = setup(memStore(), { chatId: () => null });
    const box = createOutbox(s.deps, { sleep: s.sleep });
    expect(box.push({ kind: "done", text: "hi", urgent: false })).toBe(false);
    const paired = createOutbox(setup().deps, { sleep: s.sleep });
    expect(paired.push({ kind: "done", text: "  ", urgent: false })).toBe(false);
  });
});

describe("sendPhoto", () => {
  test("sends the photo with a redacted HTML caption of at most 1024 characters", async () => {
    fake = startFakeTelegram();
    const s = setup();
    const id = await sendPhoto(s.deps, new Blob([new Uint8Array([137, 80])], { type: "image/png" }), `shot ${SECRET} <b> ${"c".repeat(2000)}`);
    const call = fake.callsTo("sendPhoto")[0]!;
    expect(id).toBeGreaterThan(0);
    expect(call.params.photo).toBeInstanceOf(File);
    expect(call.params.parse_mode).toBe("HTML");
    expect((call.params.caption as string).startsWith("shot [redacted] &lt;b&gt;")).toBe(true);
    expect(visibleLength(call.params.caption as string)).toBeLessThanOrEqual(1024);
    expect((call.params.caption as string).endsWith("…")).toBe(true);
  });

  test("falls back to a plain caption on a parse error and refuses when unpaired", async () => {
    fake = startFakeTelegram();
    fake.script("sendPhoto", fakeError.parse());
    const s = setup();
    await sendPhoto(s.deps, new Blob([new Uint8Array([1])]), "a & b");
    expect(fake.callsTo("sendPhoto").map((c) => [c.params.caption, c.params.parse_mode])).toEqual([["a &amp; b", "HTML"], ["a & b", undefined]]);
    await expect(sendPhoto({ ...s.deps, chatId: () => null }, new Blob([]), "x")).rejects.toThrow(/no paired owner/);
  });

  test("as a document: the file goes in the document field under its name, silently when asked", async () => {
    fake = startFakeTelegram();
    const s = setup();
    await sendPhoto(s.deps, new Blob([new Uint8Array([1, 2])]), "cap", { method: "sendDocument", filename: "shot.webp", silent: true });
    const call = fake.callsTo("sendDocument")[0]!;
    expect(call.params.document).toBeInstanceOf(File);
    expect((call.params.document as File).name).toBe("shot.webp");
    expect([call.params.photo, call.params.disable_notification, call.params.caption]).toEqual([undefined, "true", "cap"]);
    expect(fake.callsTo("sendPhoto")).toHaveLength(0);
  });
});
