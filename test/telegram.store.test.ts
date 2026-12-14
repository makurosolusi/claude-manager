import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TelegramStore } from "../src/telegram/telegram.contracts.ts";
import { openTelegramDb } from "../src/telegram/telegram.db.ts";
import { createStore, SENT_KEEP_MS } from "../src/telegram/telegram.store.ts";
import { removeTempDir } from "./test.home.ts";

const T0 = 1_800_000_000_000; // test-only clock start

let dir: string;
let db: Database;
let store: TelegramStore;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tg-store-"));
  db = openTelegramDb(join(dir, "telegram.db"));
  store = createStore({ db, now: () => T0 });
});
afterEach(() => {
  db.close();
  removeTempDir(dir);
});

describe("telegram store", () => {
  test("state keys set, read and delete; the offset starts at 0 and refuses junk", () => {
    store.set("botUsername", "my_bot");
    expect(store.get("botUsername")).toBe("my_bot");
    store.set("botUsername", null);
    expect(store.get("botUsername")).toBeNull();
    expect(store.offset()).toBe(0);
    store.setOffset(42);
    expect(store.offset()).toBe(42);
    expect(() => store.setOffset(-1)).toThrow("bad offset");
  });

  test("the outbox: enqueue, due oldest first, retry, finish records the dedupe once", () => {
    const a = store.enqueue({ kind: "approvals", text: "a", urgent: true, dedupe: "ap-1", buttons: [[{ text: "Allow", callback_data: "n1" }]] }, T0)!;
    const b = store.enqueue({ kind: "done", text: "b", urgent: false }, T0)!;
    expect(store.enqueue({ kind: "approvals", text: "again", urgent: true, dedupe: "ap-1" }, T0)).toBeNull();
    expect(store.due(T0, 10).map((r) => [r.id, r.text, r.urgent, r.buttons?.[0]?.[0]?.text ?? null])).toEqual([[a, "a", true, "Allow"], [b, "b", false, null]]);
    store.retry(b, T0 + 5000, "429");
    expect(store.due(T0, 10).map((r) => r.id)).toEqual([a]);
    expect(store.due(T0 + 5000, 10).find((r) => r.id === b)).toMatchObject({ attempts: 1, lastError: "429" });
    store.finish(a, { chatId: 7, messageId: 99 }, T0);
    expect(store.sent("ap-1")).toEqual({ dedupe: "ap-1", chatId: 7, messageId: 99, kind: "approvals", sentAt: T0 });
    expect(store.enqueue({ kind: "approvals", text: "after send", urgent: true, dedupe: "ap-1" }, T0)).toBeNull();
    expect(store.size()).toBe(1);
  });

  test("prune drops sent rows older than 7 days", () => {
    const id = store.enqueue({ kind: "done", text: "x", urgent: false, dedupe: "d" }, T0)!;
    store.finish(id, { chatId: 7, messageId: 1 }, T0);
    store.prune(T0 + SENT_KEEP_MS + 1);
    expect(store.sent("d")).toBeNull();
  });
});
